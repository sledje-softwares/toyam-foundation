// D85 joining errors (pure, tested): fe-files replies (supabase/functions/fe-files/README.md "Errors") and the HINT
// codes of the fe_* functions (migration 20261214100000_fe_agreement.sql) → what the FE reads and whether the screen
// tries again by itself (online only, while the screen is open).

export type JoiningErrorKind =
  /** no signal, server busy, rate limit, expired link: tried again while the screen is open */
  | 'transient'
  /** session gone: sign in again */
  | 'auth'
  /** the server refused; trying again does not help */
  | 'refused'
  /** view: the file is not there yet (signed copy still being put together) */
  | 'not_ready';

export class JoiningError extends Error {
  readonly kind: JoiningErrorKind;
  readonly code: string;
  constructor(kind: JoiningErrorKind, code: string, message: string) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}

export const NO_SIGNAL = 'No signal. Trying again…';
export const SERVER_BUSY = 'The server did not answer. Trying again…';
export const SIGN_IN_AGAIN = 'Your session has ended. Sign out and sign in again.';
const GENERIC_FILE = 'This file could not be sent. Please take it again.';

/** HINT codes of the fe_* functions (and the `conflict` message of fe-files, which is the HINT). */
const HINTS: Readonly<Record<string, string>> = {
  photo_not_needed: 'This card photo is not needed now. The screen shows its latest status.',
  same_photo: 'This photo was already sent. Take a new photo.',
  consent_required: 'Please read the note above the cards, then send the photo again.',
  client_id_used: GENERIC_FILE,
  bad_key: GENERIC_FILE,
  bad_sha256: GENERIC_FILE,
  bad_mime: GENERIC_FILE,
  bad_size: GENERIC_FILE,
  bad_kind: GENERIC_FILE,
  bad_request: GENERIC_FILE,
  bad_ocr: GENERIC_FILE,
  bad_code: GENERIC_FILE,
  bad_page_no: GENERIC_FILE,
  bad_source: GENERIC_FILE,
  not_page_photos: GENERIC_FILE,
  copy_under_review: 'Your signed copy is already with the office.',
  already_signed: 'This agreement is already signed.',
  agreement_withdrawn: 'This agreement was replaced. Open the newest one.',
  agreement_not_released: 'This agreement is not ready yet.',
  copy_finished: 'This signed copy was already sent.',
  page_already_sent: 'A page was already sent. Take the pages again.',
  pages_missing: 'A page is missing. Take the pages again.',
  no_pages: 'Take at least one page.',
  too_many_copies: 'Too many copies were sent for this agreement. Please call the office.',
  not_found: 'Not found. Go back and open it again.',
  not_field: 'This app is for field operators only.',
};

export function messageForHint(hint: string): string | null {
  return HINTS[hint] ?? null;
}

/** An RPC error from supabase-js (`{ code, hint, message }`, or a thrown network error). */
export function fromRpcError(e: { code?: string | null; hint?: string | null; message?: string | null } | null | undefined): JoiningError {
  const hint = (e?.hint ?? '').trim();
  const code = (e?.code ?? '').trim();
  if (hint === 'not_field' || code === '42501') return new JoiningError('refused', hint || code, HINTS.not_field!);
  if (code === 'PGRST301' || code === 'PGRST303') return new JoiningError('auth', code, SIGN_IN_AGAIN);
  if (hint && HINTS[hint]) return new JoiningError('refused', hint, HINTS[hint]!);
  // no SQLSTATE: the request never reached the database (network)
  if (!code) return new JoiningError('transient', 'network', NO_SIGNAL);
  // statement timeout / too many connections / server shutting down
  if (code === '57014' || code === '53300' || code === '57P01' || code.startsWith('08')) return new JoiningError('transient', code, SERVER_BUSY);
  if (code === 'P0002') return new JoiningError('refused', 'not_found', HINTS.not_found!);
  return new JoiningError('refused', hint || code, GENERIC_FILE);
}

/** A non-2xx fe-files reply (status + `{ ok:false, error:{ code, message } }`), or null status for a network failure. */
export function fromFunctionError(status: number | null, body: unknown): JoiningError {
  if (status === null) return new JoiningError('transient', 'network', NO_SIGNAL);
  const err = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  const code = typeof err?.code === 'string' ? err.code : `http_${status}`;
  const message = typeof err?.message === 'string' ? err.message : '';
  if (status === 401 || code === 'unauthorized') return new JoiningError('auth', code, SIGN_IN_AGAIN);
  if (code === 'no_file') return new JoiningError('not_ready', code, 'Not ready yet. Try again in a few minutes.');
  if (code === 'conflict') {
    const m = messageForHint(message);
    return new JoiningError('refused', message || code, m ?? GENERIC_FILE);
  }
  if (status === 429 || code === 'rate_limited') return new JoiningError('transient', code, 'Too many tries. Waiting a moment…');
  if (status === 404 || code === 'not_found') return new JoiningError('refused', 'not_found', HINTS.not_found!);
  if (code === 'file_too_large' || status === 413) return new JoiningError('refused', code, 'This file is too large to send.');
  if (code === 'unsupported_type') return new JoiningError('refused', code, GENERIC_FILE);
  if (status === 403 || code === 'forbidden') return new JoiningError('refused', code, 'This upload is not allowed now. Go back and open the screen again.');
  if (status >= 500 || status === 408) return new JoiningError('transient', code, SERVER_BUSY);
  return new JoiningError('refused', code, GENERIC_FILE);
}

/** `view` of a signed copy: 404 means its PDF is still being put together (fe-files README). */
export function forSignedCopyView(e: JoiningError): JoiningError {
  return e.code === 'not_found' || e.kind === 'not_ready'
    ? new JoiningError('not_ready', e.code, 'Your signed copy is not ready yet. Try again in a few minutes.')
    : e;
}

/** Anything thrown → a JoiningError (unknown errors count as "no signal": the screen keeps trying). */
export function asJoiningError(e: unknown): JoiningError {
  if (e instanceof JoiningError) return e;
  return new JoiningError('transient', 'network', NO_SIGNAL);
}

/** Wait before try `attempt` (1 = first retry): 2, 5, 10, 20, then 30 s. */
export function retryDelayMs(attempt: number): number {
  const steps = [2000, 5000, 10000, 20000];
  return steps[Math.max(0, attempt - 1)] ?? 30000;
}
