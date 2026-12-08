'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppContext } from '@/hooks/use-app-context';

// How often to quietly try again while the "can't connect" message is up.
const AUTO_RETRY_MS = 30_000;
// How long the loading placeholders can sit before we say "still connecting".
const SLOW_NOTICE_MS = 6_000;

/**
 * Shown instead of a blank screen when TourBook can't reach the sign-in
 * service or load your info (e.g. a short outage). You stay signed in; it
 * tries again on its own every 30 seconds and when you come back to the tab,
 * and there's a Try again button.
 */
export function ConnectionProblemScreen() {
  const { refreshContext } = useAppContext();
  const [retrying, setRetrying] = useState(false);
  const retryingRef = useRef(false);

  const retry = useCallback(async () => {
    if (retryingRef.current) return;
    retryingRef.current = true;
    setRetrying(true);
    try {
      // Silent: keep this message on screen while it tries, rather than
      // flipping back to the loading placeholders.
      await refreshContext({ silent: true });
    } finally {
      retryingRef.current = false;
      setRetrying(false);
    }
  }, [refreshContext]);

  useEffect(() => {
    const timer = setInterval(() => {
      void retry();
    }, AUTO_RETRY_MS);
    return () => clearInterval(timer);
  }, [retry]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-zinc-950 px-4 py-10 text-zinc-50">
      <div className="w-full max-w-sm rounded-xl border border-white/10 bg-white/5 p-5 shadow-2xl" role="alert">
        <span className="inline-flex items-center gap-2 rounded-full border border-amber-300/20 bg-amber-300/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-amber-100">
          <span className="h-2 w-2 rounded-full bg-amber-300" aria-hidden="true" />
          Can&apos;t connect
        </span>
        <h1 className="mt-4 text-xl font-semibold tracking-tight">TourBook can&apos;t connect right now</h1>
        <p className="mt-2 text-sm leading-6 text-zinc-300">
          This is usually a short hiccup. You&apos;re still signed in, and TourBook will keep trying on its own.
        </p>
        <button
          type="button"
          onClick={() => void retry()}
          disabled={retrying}
          className="mt-5 w-full rounded-[10px] bg-white px-4 py-3 text-sm font-semibold text-black transition hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {retrying ? 'Trying…' : 'Try again'}
        </button>
      </div>
    </main>
  );
}

/**
 * A small line under the loading placeholders if they've been up for a
 * while, so nobody's left staring at a dark screen wondering.
 */
export function SlowLoadingNotice() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setShow(true), SLOW_NOTICE_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!show) return null;

  return (
    <p className="fixed inset-x-0 bottom-[max(calc(env(safe-area-inset-bottom)+1.5rem),1.5rem)] px-4 text-center text-sm text-zinc-400" role="status">
      Still connecting… this is taking longer than usual.
    </p>
  );
}
