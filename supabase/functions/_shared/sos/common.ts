// Shared pieces of the SOS edge functions (D90, docs/26-sos.md): replies, error shape, input patterns.
// No npm imports: runs in Deno and in Node's type stripping (tests in services/intake/test/sos*.test.ts).

export interface DbErrorLike {
  code?: string | null;
  message?: string | null;
  hint?: string | null;
}

export interface RpcResult {
  data: unknown;
  error: DbErrorLike | null;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
  /** Seconds; set on 429 (Retry-After header). */
  retryAfter?: number;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const HEX64 = /^[0-9a-f]{64}$/;
/** ISO 8601 with an offset, as the database accepts it (same pattern as the SQL check). */
export const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}(:?\d{2})?)$/;

export function fail(status: number, code: string, message: string, extra: Partial<Reply> = {}): Reply {
  return { status, body: { ok: false, error: { code, message } }, ...extra };
}

export const internal = (): Reply => fail(500, 'internal', 'Something went wrong. Try again later.');

export function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** True when the body is over the cap (cheap check first: a UTF-16 length is never above the UTF-8 byte length). */
export function tooLarge(bodyText: string, maxBytes: number): boolean {
  return bodyText.length > maxBytes || byteLength(bodyText) > maxBytes;
}

export function retrySeconds(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.ceil(n), 86_400) : fallback;
}

export function parseJsonObject(bodyText: string): Record<string, unknown> | null {
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return null;
  }
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
}

/** First row of an RPC answer that returns a table (supabase-js gives an array) or a single object. */
export function firstRow<T>(data: unknown): T | undefined {
  return (Array.isArray(data) ? data[0] : data) as T | undefined;
}
