// Is this a "can't reach the sign-in service right now" problem, rather than
// "you're signed out"?
//
// Why it matters: when the sign-in service (Supabase) has a hiccup, the app
// used to treat it like a sign-out — it would wait, give up, wipe the backup
// sign-in cookie and leave a dark, empty screen. A connection problem should
// instead show a clear "can't connect right now" message with Try again, and
// keep the person signed in so it just works once the service is back.
//
// Kept free of imports so it can be used in the browser, on the server and in
// unit tests alike.

type ErrorLike = { name?: unknown; status?: unknown } | null | undefined;

export function isAuthConnectionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, status } = error as ErrorLike & object;

  // The request never got a usable answer (offline, blocked, or the service's
  // front door sent back an error page). Supabase labels this one itself.
  if (name === 'AuthRetryableFetchError') return true;
  // An answer that wasn't what the sign-in service normally sends (e.g. an
  // HTML error page from the front door instead of a real reply).
  if (name === 'AuthUnknownError') return true;
  // A plain browser "Failed to fetch" / "Load failed".
  if (error instanceof TypeError) return true;
  // The service answered, but with a server-side error.
  if (typeof status === 'number' && status >= 500) return true;

  return false;
}

/** Thrown in the browser when the sign-in check couldn't reach the service. */
export class AuthConnectionProblem extends Error {
  constructor(message = 'Could not reach the sign-in service.') {
    super(message);
    this.name = 'AuthConnectionProblem';
  }
}
