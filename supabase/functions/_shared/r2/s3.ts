// R2 (S3 API) requests signed with AWS Signature V4 in the Authorization header, for server-side callers that
// hold the R2 write token (D86 recording cut job in pipeline-run): ranged GET, multipart upload (create / part /
// complete / abort), CopyObject, DeleteObject. Pure, no npm imports: runs in Deno and in Node's type stripping
// (WebCrypto only). The presigned-URL flavour (field uploads, view links) stays in ./presign.ts.
//
// Payload hash: requests without a body sign the empty-body hash; CompleteMultipartUpload signs its XML;
// UploadPart signs UNSIGNED-PAYLOAD by default (the caller already hashes the whole output once for evidence.sha256;
// hashing every 8 MiB part again costs ~0.5 s CPU per 190 MB on the 2 s edge budget). Pass `payload: 'sha256'` to
// sign the part's own hash instead. The body is protected in transit by TLS either way.
// Never logs or returns the secret access key; errors carry the operation, HTTP status and S3 error code only.
import { amzDate, hmacHex, type R2Config, sha256HexOf, signingKey, uriEncode } from './presign.ts';

export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
export const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';

export interface SignInput {
  method: string;
  host: string;
  /** unencoded, starts with '/' */
  path: string;
  /** query parameters; '' for a bare flag such as `uploads` */
  query?: Record<string, string>;
  /** extra headers to sign (any case); host, x-amz-date and x-amz-content-sha256 are always signed */
  headers?: Record<string, string>;
  /** hex SHA-256 of the body, EMPTY_SHA256, or UNSIGNED_PAYLOAD */
  payloadHash: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  date: Date;
}

export interface SignedRequest {
  url: string;
  /** every header to send (without host, which the HTTP client sets from the URL) */
  headers: Record<string, string>;
  /** for tests: the canonical request and the string to sign */
  canonical: string;
  stringToSign: string;
}

function canonicalQueryOf(query: Record<string, string>): string {
  return Object.entries(query)
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

/** AWS SigV4, Authorization header (S3 "single chunk" signing). */
export async function signRequest(p: SignInput): Promise<SignedRequest> {
  const stamp = amzDate(p.date);
  const day = stamp.slice(0, 8);
  const scope = `${day}/${p.region}/${p.service}/aws4_request`;
  const all: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.headers ?? {})) all[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  all.host = p.host;
  all['x-amz-date'] = stamp;
  all['x-amz-content-sha256'] = p.payloadHash;
  const names = Object.keys(all).sort();
  const canonicalPath = uriEncode(p.path, true);
  const canonicalQuery = canonicalQueryOf(p.query ?? {});
  const canonical = [
    p.method.toUpperCase(), canonicalPath, canonicalQuery,
    names.map((n) => `${n}:${all[n]}\n`).join(''),
    names.join(';'),
    p.payloadHash,
  ].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, await sha256HexOf(canonical)].join('\n');
  const key = await signingKey(p.secretAccessKey, day, p.region, p.service);
  const signature = await hmacHex(key, stringToSign);
  const headers: Record<string, string> = {};
  for (const n of names) if (n !== 'host') headers[n] = all[n];
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${p.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
  return { url: `https://${p.host}${canonicalPath}${canonicalQuery ? '?' + canonicalQuery : ''}`, headers, canonical, stringToSign };
}

// ---------------------------------------------------------------------------------------------
// R2 operations (path-style: https://{account}.r2.cloudflarestorage.com/{bucket}/{key})
// ---------------------------------------------------------------------------------------------
export interface R2Op {
  method: 'GET' | 'PUT' | 'POST' | 'DELETE';
  key: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  /** how to sign a byte body (strings are always hashed): default UNSIGNED-PAYLOAD */
  payload?: 'unsigned' | 'sha256';
}

export function r2Host(cfg: R2Config): string {
  return `${cfg.accountId}.r2.cloudflarestorage.com`;
}

export async function signR2(cfg: R2Config, op: R2Op, now: Date): Promise<SignedRequest> {
  let payloadHash = EMPTY_SHA256;
  if (typeof op.body === 'string') payloadHash = await sha256HexOf(op.body);
  else if (op.body) payloadHash = op.payload === 'sha256' ? await sha256HexOf(op.body) : UNSIGNED_PAYLOAD;
  return signRequest({
    method: op.method, host: r2Host(cfg), path: `/${cfg.bucket}/${op.key}`, query: op.query, headers: op.headers, payloadHash,
    region: 'auto', service: 's3', accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, date: now,
  });
}

/** `x-amz-copy-source` value for a key in the same bucket (URL-encoded, slashes kept). */
export function copySource(cfg: R2Config, key: string): string {
  return uriEncode(`/${cfg.bucket}/${key}`, true);
}

/** CompleteMultipartUpload body. */
export function completeXml(parts: ReadonlyArray<{ partNumber: number; etag: string }>): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
    + parts.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${esc(p.etag)}</ETag></Part>`).join('')
    + '</CompleteMultipartUpload>';
}

function xmlText(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml);
  if (!m) return null;
  return m[1].replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

export class R2Error extends Error {
  op: string;
  status: number;
  /** S3 error code from the body when there is one (e.g. NoSuchKey) */
  s3Code: string | null;
  retryable: boolean;
  constructor(op: string, status: number, s3Code: string | null) {
    super(`r2_${op}_http_${status}${s3Code ? `_${s3Code}` : ''}`);
    this.name = 'R2Error';
    this.op = op;
    this.status = status;
    this.s3Code = s3Code;
    this.retryable = status === 0 || status === 429 || status >= 500 || s3Code === 'InternalError' || s3Code === 'SlowDown';
  }
}

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface R2Client {
  /** bytes [start, endInclusive] (fewer at the end of the object) and the object's total size when the store says it */
  getRange(key: string, start: number, endInclusive: number, signal?: AbortSignal): Promise<{ bytes: Uint8Array; totalSize: number | null }>;
  /** the whole object, refused above maxBytes */
  getObject(key: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array>;
  createMultipartUpload(key: string, contentType: string, signal?: AbortSignal): Promise<string>;
  /** returns the part's ETag (quotes kept) */
  uploadPart(key: string, uploadId: string, partNumber: number, bytes: Uint8Array, signal?: AbortSignal): Promise<string>;
  completeMultipartUpload(key: string, uploadId: string, parts: ReadonlyArray<{ partNumber: number; etag: string }>, signal?: AbortSignal): Promise<void>;
  abortMultipartUpload(key: string, uploadId: string, signal?: AbortSignal): Promise<void>;
  /** server-side copy inside the bucket (no transfer through the caller) */
  copyObject(sourceKey: string, destKey: string, signal?: AbortSignal): Promise<void>;
  /** 404 counts as deleted */
  deleteObject(key: string, signal?: AbortSignal): Promise<void>;
}

async function failure(op: string, res: Response): Promise<R2Error> {
  let code: string | null = null;
  try {
    const text = await res.text();
    code = xmlText(text, 'Code');
  } catch { /* body unreadable */ }
  return new R2Error(op, res.status, code);
}

/** Read a body with a byte cap (Content-Length checked first when present). */
async function readCapped(op: string, res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel();
    throw new R2Error(op, 413, 'TooLarge');
  }
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new R2Error(op, 413, 'TooLarge');
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export function createR2Client(cfg: R2Config, deps: { fetch?: FetchFn; now?: () => Date } = {}): R2Client {
  const fetchFn: FetchFn = deps.fetch ?? ((u, i) => fetch(u, i));
  const now = deps.now ?? (() => new Date());

  async function send(name: string, op: R2Op, signal?: AbortSignal): Promise<Response> {
    const s = await signR2(cfg, op, now());
    try {
      return await fetchFn(s.url, {
        method: op.method, headers: s.headers, signal,
        ...(op.body !== undefined ? { body: op.body as BodyInit } : {}),
      });
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      throw new R2Error(name, 0, null);                              // network error: retryable
    }
  }

  return {
    async getRange(key, start, endInclusive, signal) {
      const res = await send('get', { method: 'GET', key, headers: { range: `bytes=${start}-${endInclusive}` } }, signal);
      if (res.status !== 206 && res.status !== 200) throw await failure('get', res);
      const range = res.headers.get('content-range');
      const m = range ? /\/(\d+)\s*$/.exec(range) : null;
      // 206: the range (fewer bytes at the end of the object). 200: the store sent the whole object (it ignored the
      // range); accepted only when it is no longer than the range's end, and its length is then the total size
      const bytes = await readCapped('get', res, res.status === 206 ? endInclusive - start + 1 : endInclusive + 1);
      const totalSize = m ? Number(m[1]) : res.status === 200 ? bytes.byteLength : null;
      return { bytes: res.status === 200 ? bytes.subarray(start, endInclusive + 1) : bytes, totalSize };
    },
    async getObject(key, maxBytes, signal) {
      const res = await send('get', { method: 'GET', key }, signal);
      if (!res.ok) throw await failure('get', res);
      return readCapped('get', res, maxBytes);
    },
    async createMultipartUpload(key, contentType, signal) {
      const res = await send('create_multipart', { method: 'POST', key, query: { uploads: '' }, headers: { 'content-type': contentType } }, signal);
      if (!res.ok) throw await failure('create_multipart', res);
      const id = xmlText(await res.text(), 'UploadId');
      if (!id) throw new R2Error('create_multipart', res.status, 'NoUploadId');
      return id;
    },
    async uploadPart(key, uploadId, partNumber, bytes, signal) {
      const res = await send('upload_part', {
        method: 'PUT', key, query: { partNumber: String(partNumber), uploadId }, body: bytes,
      }, signal);
      if (!res.ok) throw await failure('upload_part', res);
      await res.body?.cancel();
      const etag = res.headers.get('etag');
      if (!etag) throw new R2Error('upload_part', res.status, 'NoETag');
      return etag;
    },
    async completeMultipartUpload(key, uploadId, parts, signal) {
      const res = await send('complete_multipart', {
        method: 'POST', key, query: { uploadId }, body: completeXml(parts), headers: { 'content-type': 'application/xml' },
      }, signal);
      if (!res.ok) throw await failure('complete_multipart', res);
      const text = await res.text();
      if (/<Error>/.test(text)) throw new R2Error('complete_multipart', res.status, xmlText(text, 'Code') ?? 'Error');   // 200 with an error body
    },
    async abortMultipartUpload(key, uploadId, signal) {
      const res = await send('abort_multipart', { method: 'DELETE', key, query: { uploadId } }, signal);
      if (!res.ok && res.status !== 404) throw await failure('abort_multipart', res);
      await res.body?.cancel();
    },
    async copyObject(sourceKey, destKey, signal) {
      const res = await send('copy', { method: 'PUT', key: destKey, headers: { 'x-amz-copy-source': copySource(cfg, sourceKey) } }, signal);
      if (!res.ok) throw await failure('copy', res);
      const text = await res.text();
      if (/<Error>/.test(text)) throw new R2Error('copy', res.status, xmlText(text, 'Code') ?? 'Error');                // 200 with an error body
    },
    async deleteObject(key, signal) {
      const res = await send('delete', { method: 'DELETE', key }, signal);
      if (!res.ok && res.status !== 404) throw await failure('delete', res);
      await res.body?.cancel();
    },
  };
}
