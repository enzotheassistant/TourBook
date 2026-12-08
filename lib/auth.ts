import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { RT_COOKIE, EMAIL_COOKIE, REMEMBER_EMAIL_PREF_COOKIE } from "@/lib/supabase/constants";
import { isAuthConnectionError } from "@/lib/auth/connection-errors";
import { createRouteHandlerSupabaseClient, createServerSupabaseClient, getServerSupabaseConfig } from "@/lib/supabase/server";

export type AuthenticatedUser = {
  id: string;
  email: string | null;
};

export type AuthState = {
  user: AuthenticatedUser;
  response: NextResponse;
  supabase: SupabaseClient;
};

export function hasSupabaseAuthEnv() {
  try {
    getServerSupabaseConfig();
    return true;
  } catch {
    return false;
  }
}

function mapUser(user: { id: string; email?: string | null }): AuthenticatedUser {
  return {
    id: user.id,
    email: user.email ?? null,
  };
}

export async function getAuthenticatedUser(): Promise<AuthenticatedUser | null> {
  if (!hasSupabaseAuthEnv()) return null;

  try {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    return mapUser(data.user);
  } catch {
    return null;
  }
}

// `serviceUnavailable` is true when the sign-in service couldn't be reached
// (outage), as opposed to the person simply not being signed in. Callers can
// then answer "try again shortly" (503) instead of "signed out" (401), so a
// short outage doesn't bounce everyone to the sign-in page.
async function resolveRequestAuth(request: NextRequest): Promise<{ state: AuthState | null; serviceUnavailable: boolean }> {
  if (!hasSupabaseAuthEnv()) return { state: null, serviceUnavailable: false };

  const response = NextResponse.next();
  let cookieCheckUnreachable = false;

  try {
    const supabase = createRouteHandlerSupabaseClient(request, response);
    const { data, error } = await supabase.auth.getUser();
    if (!error && data.user) {
      return { state: { user: mapUser(data.user), response, supabase }, serviceUnavailable: false };
    }
    cookieCheckUnreachable = isAuthConnectionError(error);
  } catch (err) {
    cookieCheckUnreachable = isAuthConnectionError(err);
    // Fall through to bearer token fallback.
  }

  try {
    const authHeader = request.headers.get("authorization");
    const token = authHeader?.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) return { state: null, serviceUnavailable: cookieCheckUnreachable };

    const { url, anonKey } = getServerSupabaseConfig();
    const supabase = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      global: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    });

    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) return { state: null, serviceUnavailable: isAuthConnectionError(error) };
    return { state: { user: mapUser(data.user), response, supabase }, serviceUnavailable: false };
  } catch (err) {
    return { state: null, serviceUnavailable: isAuthConnectionError(err) };
  }
}

export async function getAuthStateFromRequest(request: NextRequest): Promise<AuthState | null> {
  return (await resolveRequestAuth(request)).state;
}

export async function isAuthenticated() {
  const user = await getAuthenticatedUser();
  return Boolean(user);
}

export async function isAdminAuthenticated() {
  return isAuthenticated();
}

export async function requireApiAuth(request: NextRequest): Promise<AuthState | NextResponse> {
  const { state, serviceUnavailable } = await resolveRequestAuth(request);
  if (state) return state;
  if (serviceUnavailable) {
    return NextResponse.json(
      { error: "Can't reach the sign-in service right now. Please try again shortly." },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

export async function requireApiAuthForWorkspaceAdmin(
  request: NextRequest,
  workspaceId: string,
): Promise<AuthState | NextResponse> {
  const authState = await requireApiAuth(request);
  if (authState instanceof NextResponse) return authState;

  const normalizedWorkspaceId = workspaceId.trim();
  if (!normalizedWorkspaceId) {
    return NextResponse.json({ error: 'workspaceId is required.' }, { status: 400 });
  }

  const { data, error } = await authState.supabase
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', normalizedWorkspaceId)
    .eq('user_id', authState.user.id)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const role = String(data?.role ?? '');
  // Managers ('editor') use the admin side too (e.g. Quick import).
  if (role !== 'owner' && role !== 'admin' && role !== 'editor') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  return authState;
}

/** @deprecated Use requireApiAuthForWorkspaceAdmin() with explicit workspace scope. */
export async function requireAdminApiAuth(request: NextRequest) {
  return NextResponse.json(
    { error: 'Deprecated auth helper. Use requireApiAuthForWorkspaceAdmin with explicit workspaceId.' },
    { status: 500 },
  );
}

/**
 * Get the remembered email from the server-side cookie.
 * Use this in Server Components to prefill the login form without client-side timing issues.
 * Returns null if no email cookie is found.
 */
export async function getRememberedEmailFromCookies(): Promise<string | null> {
  try {
    const cookieStore = await cookies();
    const email = cookieStore.get(EMAIL_COOKIE)?.value;
    return email ?? null;
  } catch (err) {
    // cookies() throws if called outside of Server Component context
    return null;
  }
}

export async function getRememberEmailPreferenceFromCookies(): Promise<boolean> {
  try {
    const cookieStore = await cookies();
    const raw = cookieStore.get(REMEMBER_EMAIL_PREF_COOKIE)?.value?.trim().toLowerCase();
    if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

export function finalizeAuthResponse(response: NextResponse, authState?: AuthState) {
  if (!authState) return response;

  for (const cookie of authState.response.cookies.getAll()) {
    response.cookies.set(cookie);
  }

  return response;
}

export function clearSessionCookies(request: NextRequest, response: NextResponse) {
  const cookieNames = new Set<string>([RT_COOKIE]);

  for (const cookie of request.cookies.getAll()) {
    if (cookie.name.startsWith('sb-')) {
      cookieNames.add(cookie.name);
    }
  }

  for (const cookie of authStateCookieCandidates()) {
    cookieNames.add(cookie);
  }

  for (const cookieName of cookieNames) {
    response.cookies.set(cookieName, '', {
      maxAge: 0,
      path: '/',
    });
  }

  return response;
}

function authStateCookieCandidates() {
  return [
    'sb-access-token',
    'sb-refresh-token',
  ];
}
