'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useRouter } from 'next/navigation';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import {
  getBrowserSupabaseClient,
  syncSessionToServer,
  clearServerSession,
  backupRefreshToken,
  getBackupRefreshTokenWithDiagnostics,
  clearBackupRefreshToken,
  authLog,
} from '@/lib/supabase/client';
import type { BootstrapContext } from '@/lib/types/tenant';
import {
  PROJECT_STORAGE_KEY,
  TOUR_STORAGE_KEY,
  WORKSPACE_STORAGE_KEY,
  clearAppContextStorage,
  clearPendingInviteScope,
  isPendingInviteScopeFresh,
  readPendingInviteScope,
  writePendingInviteToken,
} from '@/lib/app-context-storage';
import { buildLoginRedirectHref, readInviteTokenFromSearch } from '@/lib/invites/login-redirect';
import { resolveActiveContextSelection } from '@/lib/ui/context-bootstrap';
import { AuthConnectionProblem, isAuthConnectionError } from '@/lib/auth/connection-errors';
import {
  logBootstrapStart,
  logSessionFromStorage,
  logBackupTokenStatus,
  logSilentRecoveryAttempt,
  logSilentRecoveryResult,
  logContextFetchStart,
  logContextFetchResult,
  logServerSessionSync,
  logLoginRedirect,
  logAuthStateChange,
  logSessionError,
  logAppVisibility,
} from '@/lib/debug/session-recovery';

type AppContextValue = BootstrapContext & {
  isLoading: boolean;
  /**
   * True when TourBook couldn't reach the sign-in service or load your info
   * (e.g. a short outage). Screens show a "can't connect" message with Try
   * again instead of a blank page. You stay signed in.
   */
  connectionProblem: boolean;
  refreshContext: (options?: { silent?: boolean }) => Promise<void>;
  resetContext: () => void;
  setActiveWorkspaceId: (workspaceId: string | null) => void;
  setActiveProjectId: (projectId: string | null) => void;
  setActiveTourId: (tourId: string | null) => void;
};

const AppContext = createContext<AppContextValue | null>(null);

const EMPTY_CONTEXT: BootstrapContext = {
  user: null,
  memberships: [],
  workspaces: [],
  projects: [],
  tours: [],
  activeWorkspaceId: null,
  activeProjectId: null,
  activeTourId: null,
};

function readStoredValue(key: string) {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(key);
}

function writeStoredValue(key: string, value: string | null) {
  if (typeof window === 'undefined') return;

  if (value) {
    window.localStorage.setItem(key, value);
  } else {
    window.localStorage.removeItem(key);
  }
}

function resetBootstrapState(setBootstrap: Dispatch<SetStateAction<BootstrapContext>>) {
  clearAppContextStorage();
  setBootstrap(EMPTY_CONTEXT);
}

// Routes that exchange a token from the URL (a hash fragment the server
// never sees) for a session themselves, on mount. Redirecting to /login from
// here before that exchange finishes would always win the race against it --
// this synchronous localStorage check is faster than their async setSession()
// call -- so those routes manage their own auth bootstrap instead.
function isSelfBootstrappingAuthRoute(pathname: string) {
  return pathname === '/reset-password' || pathname.startsWith('/invite/');
}

function routeToLogin(router: ReturnType<typeof useRouter>, isRedirectingRef: { current: boolean }) {
  const nextHref = typeof window === 'undefined' ? '/login' : buildLoginRedirectHref(window.location.search);
  const inviteToken = typeof window === 'undefined' ? '' : readInviteTokenFromSearch(window.location.search);
  if (inviteToken) {
    writePendingInviteToken(inviteToken);
  }
  if (!isRedirectingRef.current) {
    isRedirectingRef.current = true;
    router.replace(nextHref);
    router.refresh();
  }
}

async function getOrRecoverBrowserSession(supabase: SupabaseClient): Promise<Session | null> {
  authLog('refreshContext: calling supabase.auth.getSession()…');
  logSessionFromStorage(null); // Will update after call
  
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();

  authLog(
    session
      ? `refreshContext: getSession() → session found ✓ (user: ${session.user?.email ?? session.user?.id}, expires: ${new Date((session.expires_at ?? 0) * 1000).toISOString()})`
      : 'refreshContext: getSession() → null — localStorage is empty or session expired',
  );

  if (session) {
    logSessionFromStorage(session.user?.id);
    return session;
  }

  logSessionFromStorage(null);

  // The saved sign-in needed renewing but the sign-in service couldn't be
  // reached (outage, offline). That's not a sign-out: Supabase keeps the
  // saved sign-in in this case, so don't try the backup (it would just fail
  // the same way after another long wait) and don't send them to /login.
  if (isAuthConnectionError(sessionError)) {
    authLog('refreshContext: could not reach the sign-in service — keeping the saved sign-in, showing a connection message', {
      error: sessionError?.message ?? sessionError,
    });
    logSessionError('session_restore', 'connection_problem', sessionError?.message);
    throw new AuthConnectionProblem();
  }

  authLog('refreshContext: no session — checking for backup refresh token cookie…');
  logSilentRecoveryAttempt('localStorage_empty_or_expired');
  
  const backupToken = getBackupRefreshTokenWithDiagnostics();
  if (!backupToken) {
    authLog('refreshContext: no backup token available');
    logBackupTokenStatus(false);
    return null;
  }

  logBackupTokenStatus(true);

  authLog('refreshContext: attempting silent recovery via refreshSession()…');
  const { data: recovered, error: refreshError } = await supabase.auth.refreshSession({
    refresh_token: backupToken,
  });

  if (!refreshError && recovered.session) {
    authLog(`refreshContext: silent recovery SUCCEEDED ✓ (user: ${recovered.session.user?.email ?? recovered.session.user?.id})`);
    logSilentRecoveryResult(true, undefined, recovered.session.user?.id);
    return recovered.session;
  }

  // Same as above: a connection problem is not a reason to throw away the
  // backup sign-in — it'll be needed once the service is reachable again.
  if (isAuthConnectionError(refreshError)) {
    authLog('refreshContext: silent recovery could not reach the sign-in service — keeping the backup token', {
      error: refreshError?.message ?? refreshError,
    });
    logSilentRecoveryResult(false, 'connection_problem', undefined);
    throw new AuthConnectionProblem();
  }

  authLog('refreshContext: silent recovery FAILED ✗', {
    error: refreshError?.message ?? refreshError,
    hasRecoveredSession: !!recovered.session,
  });
  logSilentRecoveryResult(false, refreshError?.name ?? 'unknown_error', undefined);
  logSessionError('silent_recovery', refreshError?.name ?? 'refresh_failed', refreshError?.message);
  clearBackupRefreshToken();
  return null;
}

async function syncSessionIfPresent(session: Session | null) {
  if (!session?.access_token || !session.refresh_token) {
    return;
  }

  backupRefreshToken(session.refresh_token);
  authLog('refreshContext: syncing session to server cookies…');
  
  try {
    const syncStart = performance.now();
    await syncSessionToServer(session.access_token, session.refresh_token);
    const syncDuration = Math.round(performance.now() - syncStart);
    authLog('refreshContext: server sync complete ✓');
    logServerSessionSync(true, undefined, undefined);
    logSessionError('server_sync', 'none', `completed in ${syncDuration}ms`);
  } catch (err) {
    const errorType = err instanceof Error ? err.name : typeof err;
    authLog('refreshContext: server sync error', err);
    logServerSessionSync(false, undefined, String(errorType));
    logSessionError('server_sync', String(errorType), err instanceof Error ? err.message : String(err));
  }
}

async function fetchContext(session: Session | null) {
  logContextFetchStart();
  try {
    const response = await fetch('/api/me/context', {
      method: 'GET',
      headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    });
    
    logContextFetchResult(response.ok, response.status, response.ok ? undefined : 'http_error');
    return response;
  } catch (err) {
    const errorType = err instanceof Error ? err.name : 'unknown';
    logContextFetchResult(false, undefined, errorType);
    throw err;
  }
}

export function AppContextProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [bootstrap, setBootstrap] = useState<BootstrapContext>(EMPTY_CONTEXT);
  const [isLoading, setIsLoading] = useState(true);
  const [connectionProblem, setConnectionProblem] = useState(false);
  const visibilityRefreshTimeoutRef = React.useRef<NodeJS.Timeout | null>(null);
  const isRedirectingRef = React.useRef(false);
  // Whether the screen already has your info loaded (kept in a ref so the
  // refresh below can check it without re-creating itself).
  const hasUserRef = React.useRef(false);

  const refreshContext = useCallback(async (options?: { silent?: boolean }) => {
    // When called silently (e.g. from visibilitychange), skip the loading spinner
    // so that in-progress form edits are not unmounted while the session is refreshed
    // in the background. Only show the loading state on the initial bootstrap or an
    // explicit (non-silent) refresh.
    if (!options?.silent) {
      setIsLoading(true);
    }
    logBootstrapStart();

    // Couldn't reach the sign-in service or load your info. If the screen
    // already shows your stuff (a background refresh), leave it alone — no
    // point interrupting someone mid-edit over a blip. Otherwise show the
    // "can't connect" message instead of a blank screen.
    const handleConnectionProblem = (reason: string, detail?: string) => {
      logSessionError('bootstrap', reason, detail);
      if (hasUserRef.current) {
        authLog(`refreshContext: ${reason} — keeping the current screen as is`);
        return;
      }
      authLog(`refreshContext: ${reason} — showing the connection message`);
      setConnectionProblem(true);
    };

    try {
      const supabase = getBrowserSupabaseClient();
      let session = await getOrRecoverBrowserSession(supabase);

      if (!session) {
        resetBootstrapState(setBootstrap);
        setConnectionProblem(false);

        if (typeof window !== 'undefined' && isSelfBootstrappingAuthRoute(window.location.pathname)) {
          authLog(`refreshContext: no session on ${window.location.pathname} — deferring to the page's own recovery flow`);
          return;
        }

        authLog('refreshContext: unable to establish browser session — redirecting to /login');
        logLoginRedirect('session_recovery_failed');
        routeToLogin(router, isRedirectingRef);
        return;
      }

      await syncSessionIfPresent(session);

      let response = await fetchContext(session);

      if (response.status === 401) {
        authLog('refreshContext: /api/me/context returned 401 — attempting repair-before-redirect');
        logSessionError('context_fetch', 'unauthorized_initial', 'attempting repair');
        session = await getOrRecoverBrowserSession(supabase);

        if (session) {
          await syncSessionIfPresent(session);
          response = await fetchContext(session);
        }
      }

      if (response.status === 401) {
        authLog('refreshContext: repair failed — redirecting to /login');
        logLoginRedirect('context_fetch_unauthorized', { repaired: true });
        resetBootstrapState(setBootstrap);
        setConnectionProblem(false);
        routeToLogin(router, isRedirectingRef);
        return;
      }

      if (!response.ok) {
        // Used to wipe everything here, which left a blank dark screen with
        // no explanation. (503 = the server couldn't reach the sign-in service.)
        handleConnectionProblem('context_fetch_failed', `status ${response.status}`);
        return;
      }

      const data = (await response.json()) as BootstrapContext;

      const storedWorkspaceId = readStoredValue(WORKSPACE_STORAGE_KEY);
      const storedProjectId = readStoredValue(PROJECT_STORAGE_KEY);
      const storedTourId = readStoredValue(TOUR_STORAGE_KEY);
      const pendingInviteScope = readPendingInviteScope();

      const {
        activeWorkspaceId,
        activeProjectId,
        activeTourId,
      } = resolveActiveContextSelection(
        data,
        {
          workspaceId: storedWorkspaceId,
          projectId: storedProjectId,
          tourId: storedTourId,
        },
        pendingInviteScope,
      );

      if (pendingInviteScope) {
        const inviteApplied = pendingInviteScope.workspaceId === activeWorkspaceId
          && (pendingInviteScope.scopeType !== 'projects' || pendingInviteScope.projectIds.length === 0 || pendingInviteScope.projectIds.includes(activeProjectId ?? ''))
          && (pendingInviteScope.scopeType !== 'tours' || pendingInviteScope.tourIds.length === 0 || pendingInviteScope.tourIds.includes(activeTourId ?? ''));

        if (inviteApplied || !isPendingInviteScopeFresh(pendingInviteScope)) {
          clearPendingInviteScope();
        }
      }

      setBootstrap({
        ...data,
        activeWorkspaceId,
        activeProjectId,
        activeTourId,
      });
      setConnectionProblem(false);
    } catch (err) {
      // Couldn't reach the sign-in service, or the request itself failed
      // (offline, outage). Before, this escaped and left a blank screen.
      handleConnectionProblem(
        err instanceof AuthConnectionProblem ? 'auth_service_unreachable' : 'request_failed',
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setIsLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void refreshContext();
  }, [refreshContext]);

  // Refresh context whenever the PWA comes to the foreground (visibilitychange).
  // This handles the case where the OS suspends the app and the session expires
  // while the tab is hidden, ensuring a fresh session on resume.
  // Debounce the refresh to avoid redirect races when visibility changes rapidly.
  useEffect(() => {
    const handleVisibilityChange = () => {
      logAppVisibility(document.visibilityState === 'visible');
      
      if (document.visibilityState === 'visible') {
        // Clear any pending refresh timer to debounce rapid visibility changes.
        if (visibilityRefreshTimeoutRef.current) {
          clearTimeout(visibilityRefreshTimeoutRef.current);
        }
        // Debounce the refresh by 300ms to avoid multiple simultaneous refresh attempts.
        visibilityRefreshTimeoutRef.current = setTimeout(() => {
          authLog('handleVisibilityChange: triggering silent context refresh after debounce');
          // Use silent=true so the loading spinner is NOT shown — this prevents
          // in-progress draft edits and invite flows from being unmounted on tab switch.
          void refreshContext({ silent: true });
        }, 300);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (visibilityRefreshTimeoutRef.current) {
        clearTimeout(visibilityRefreshTimeoutRef.current);
      }
    };
  }, [refreshContext]);

  // Subscribe to Supabase auth state changes so that when the access token is
  // automatically refreshed (every ~1 hour), we re-sync it to server cookies.
  // This keeps the server-side session alive for the full refresh-token TTL
  // without requiring the user to log in again.
  useEffect(() => {
    const supabase = getBrowserSupabaseClient();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      authLog(`onAuthStateChange: event="${event}" session=${session ? `✓ (user: ${session.user?.email ?? session.user?.id})` : 'null'}`);
      logAuthStateChange(event, !!session, session?.user?.id);

      if (event === 'TOKEN_REFRESHED' && session?.access_token && session?.refresh_token) {
        // Keep the cookie backup current whenever the token is refreshed
        // (Supabase rotates the refresh token on each refresh).
        authLog('onAuthStateChange: TOKEN_REFRESHED — updating backup cookie + server sync');
        backupRefreshToken(session.refresh_token);
        try {
          await syncSessionToServer(session.access_token, session.refresh_token);
          logServerSessionSync(true);
        } catch (err) {
          const errorType = err instanceof Error ? err.name : 'unknown';
          logServerSessionSync(false, undefined, errorType);
          authLog('onAuthStateChange: TOKEN_REFRESHED — server sync failed', err);
        }
      }

      if (event === 'SIGNED_IN' && session?.refresh_token) {
        // Also back up on initial sign-in (covers the login page path where
        // session is created and app is redirected to home).
        authLog('onAuthStateChange: SIGNED_IN — writing backup cookie');
        backupRefreshToken(session.refresh_token);
      }

      if (event === 'SIGNED_OUT') {
        authLog('onAuthStateChange: SIGNED_OUT — clearing auth backup cookie + server session (remembered email preserved)');
        clearBackupRefreshToken();
        try {
          await clearServerSession();
        } catch (error) {
          authLog('onAuthStateChange: SIGNED_OUT — server session clear failed', error);
          logSessionError('signed_out', 'server_clear_failed', error instanceof Error ? error.message : String(error));
        }
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    writeStoredValue(WORKSPACE_STORAGE_KEY, bootstrap.activeWorkspaceId);
  }, [bootstrap.activeWorkspaceId]);

  useEffect(() => {
    writeStoredValue(PROJECT_STORAGE_KEY, bootstrap.activeProjectId);
  }, [bootstrap.activeProjectId]);

  useEffect(() => {
    writeStoredValue(TOUR_STORAGE_KEY, bootstrap.activeTourId);
  }, [bootstrap.activeTourId]);

  // Reset redirect flag when user becomes authenticated (successful session restore or login).
  useEffect(() => {
    hasUserRef.current = Boolean(bootstrap.user);
    if (bootstrap.user) {
      isRedirectingRef.current = false;
    }
  }, [bootstrap.user]);

  const value = useMemo<AppContextValue>(() => ({
    ...bootstrap,
    isLoading,
    connectionProblem,
    refreshContext,
    resetContext: () => {
      resetBootstrapState(setBootstrap);
    },
    setActiveWorkspaceId: (workspaceId) => {
      setBootstrap((current) => {
        const nextProjects = current.projects.filter((project) => project.workspaceId === workspaceId);
        const nextProjectId = nextProjects.some((project) => project.id === current.activeProjectId)
          ? current.activeProjectId
          : nextProjects[0]?.id ?? null;
        const nextTours = current.tours.filter((tour) => tour.projectId === nextProjectId);
        const nextTourId = nextTours.some((tour) => tour.id === current.activeTourId)
          ? current.activeTourId
          : null;

        return {
          ...current,
          activeWorkspaceId: workspaceId,
          activeProjectId: nextProjectId,
          activeTourId: nextTourId,
        };
      });
    },
    setActiveProjectId: (projectId) => {
      setBootstrap((current) => {
        const nextTours = current.tours.filter((tour) => tour.projectId === projectId);
        const nextTourId = nextTours.some((tour) => tour.id === current.activeTourId)
          ? current.activeTourId
          : null;

        return {
          ...current,
          activeProjectId: projectId,
          activeTourId: nextTourId,
        };
      });
    },
    setActiveTourId: (tourId) => {
      setBootstrap((current) => ({
        ...current,
        activeTourId: tourId,
      }));
    },
  }), [bootstrap, isLoading, connectionProblem, refreshContext]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useAppContext() {
  const context = useContext(AppContext);

  if (!context) {
    throw new Error('useAppContext must be used within an AppContextProvider.');
  }

  return context;
}
