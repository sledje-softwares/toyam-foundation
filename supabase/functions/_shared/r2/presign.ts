// R2 evidence storage (D13): object key scheme and AWS SigV4 query-string presigning, shared by the
// `field-drain` and `evidence-upload` edge functions (PUT) and `evidence-view` (GET). Pure, no npm imports: runs in Deno and in Node's
// type stripping. Uses WebCrypto (crypto.subtle). Never logs or returns the secret access key.

/** R2 object key; the same convention is enforced by the database. */
export function evidenceKey(caseId: string, taskId: string, sha256: string, ext: string): string {
  return `cases/${caseId}/tasks/${taskId}/${sha256}.${ext}`;
}

/** Key of a file without a task: added to the case by office staff (D92); same scheme as evidence_validate(). */
export function caseFileKey(caseId: string, sha256: string, ext: string): string {
  return `cases/${caseId}/files/${sha256}.${ext}`;
}

/**
 * Key of a shrunk copy the field app made (D51); the database enforces the same scheme
 * (private.derivative_path). Content-addressed by the copy's own hash: other bytes, other key.
 */
export function derivativeKey(caseId: string, originalSha256: string, width: number, copySha256: string): string {
  return `derived/${caseId}/${originalSha256}/w${width}-${copySha256}.jpg`;
}

// ---------------------------------------------------------------------------------------------
// AWS Signature V4, query-string presigning (S3 / R2)
// ---------------------------------------------------------------------------------------------
const enc = new TextEncoder();
const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}
/** Lower-case hex SHA-256 of a string (UTF-8) or bytes (WebCrypto). Shared with ./s3.ts. */
export async function sha256HexOf(data: string | Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', (typeof data === 'string' ? enc.encode(data) : data) as Uint8Array<ArrayBuffer>));
}
/** Lower-case hex HMAC-SHA-256 of `msg` with an imported signing key. Shared with ./s3.ts. */
export async function hmacHex(key: CryptoKey, msg: string): Promise<string> {
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, msg: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(msg));
}
// The derived signing key only changes per (secret, day, region, service): keep the last one, as an
// imported CryptoKey, so presigning many files in one request (or many requests on a warm isolate)
// costs one HMAC instead of five derivations + imports.
let signingKeyCache: { id: string; key: Promise<CryptoKey> } | null = null;
export function signingKey(secret: string, day: string, region: string, service: string): Promise<CryptoKey> {
  const id = `${day}/${region}/${service}/${secret}`;
  if (signingKeyCache?.id === id) return signingKeyCache.key;
  const key = (async () => {
    let k = await hmac(enc.encode('AWS4' + secret), day);
    for (const part of [region, service, 'aws4_request']) k = await hmac(k, part);
    return crypto.subtle.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  })();
  signingKeyCache = { id, key };
  key.catch(() => { if (signingKeyCache?.key === key) signingKeyCache = null; });
  return key;
}

/** RFC 3986 encoding as SigV4 requires (encodeURIComponent leaves !'()* alone). */
export function uriEncode(s: string, keepSlash = false): string {
  const e = encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return keepSlash ? e.replace(/%2F/g, '/') : e;
}
export function amzDate(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

export interface PresignInput {
  method: 'GET' | 'PUT';
  host: string;
  path: string; // unencoded, starts with '/'
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  date: Date;
  expiresSeconds: number;
  /** Extra headers to sign (lower-case names); host is always signed. */
  headers?: Record<string, string>;
  /** Payload hash in the canonical request; defaults to UNSIGNED-PAYLOAD. */
  payloadHash?: string;
  /** Extra signed query parameters (e.g. response-content-disposition on a GET). */
  query?: Record<string, string>;
}

export async function presignUrl(p: PresignInput): Promise<string> {
  const stamp = amzDate(p.date);
  const day = stamp.slice(0, 8);
  const scope = `${day}/${p.region}/${p.service}/aws4_request`;
  const headers: Record<string, string> = { host: p.host, ...(p.headers ?? {}) };
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v.trim();
  const query: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${p.accessKeyId}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(p.expiresSeconds),
    'X-Amz-SignedHeaders': names.join(';'),
    ...(p.query ?? {}),
  };
  const canonicalQuery = Object.keys(query).sort().map((k) => `${uriEncode(k)}=${uriEncode(query[k])}`).join('&');
  const canonicalPath = uriEncode(p.path, true);
  const canonical = [
    p.method, canonicalPath, canonicalQuery,
    names.map((n) => `${n}:${lower[n]}\n`).join(''),
    names.join(';'),
    p.payloadHash ?? 'UNSIGNED-PAYLOAD',
  ].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, await sha256Hex(canonical)].join('\n');
  const key = await signingKey(p.secretAccessKey, day, p.region, p.service);
  const signature = hex(await crypto.subtle.sign('HMAC', key, enc.encode(toSign)));
  return `https://${p.host}${canonicalPath}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export interface R2Config {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}
export function readR2Config(get: (k: string) => string | undefined): R2Config | null {
  const accountId = get('R2_ACCOUNT_ID'), bucket = get('R2_BUCKET');
  const accessKeyId = get('R2_ACCESS_KEY_ID'), secretAccessKey = get('R2_SECRET_ACCESS_KEY');
  return accountId && bucket && accessKeyId && secretAccessKey ? { accountId, bucket, accessKeyId, secretAccessKey } : null;
}

export const PUT_EXPIRES_SECONDS = 600;

/**
 * Presigned PUT bound to the file's SHA-256, size and type. `x-amz-content-sha256`, `content-length`
 * and `content-type` are signed headers (the canonical payload hash is UNSIGNED-PAYLOAD, as R2 computes
 * it for presigned URLs): the store refuses another body, another size (SEC-EF-1) or another type
 * (SEC-EF-3), so the stored object's Content-Type is the one the server checked against the allow-list.
 * The client must send exactly the returned `headers` (the HTTP client sets `content-length` from the
 * file, so it is not in `headers`).
 */
export async function presignEvidencePut(cfg: R2Config, key: string, sha256: string, now: Date, file: {
  contentLength: number;
  contentType: string;
}): Promise<{
  url: string;
  headers: Record<string, string>;
  expires_in: number;
}> {
  if (!Number.isSafeInteger(file.contentLength) || file.contentLength <= 0) throw new Error('presignEvidencePut: contentLength must be a positive integer');
  if (!/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(file.contentType)) throw new Error('presignEvidencePut: contentType must be a bare type/subtype');
  const url = await presignUrl({
    method: 'PUT',
    host: `${cfg.accountId}.r2.cloudflarestorage.com`,
    path: `/${cfg.bucket}/${key}`,
    region: 'auto',
    service: 's3',
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    date: now,
    expiresSeconds: PUT_EXPIRES_SECONDS,
    headers: { 'content-length': String(file.contentLength), 'content-type': file.contentType, 'x-amz-content-sha256': sha256 },
    // R2 builds the canonical request of a presigned URL with UNSIGNED-PAYLOAD, whatever x-amz-content-sha256 says
    // (signing the hash here fails every PUT with SignatureDoesNotMatch, found in the 2026-11-18 E2E run). The hash
    // stays a signed header, so the client cannot change it, and the store compares the body with it.
  });
  return { url, headers: { 'content-type': file.contentType, 'x-amz-content-sha256': sha256 }, expires_in: PUT_EXPIRES_SECONDS };
}

export const GET_EXPIRES_SECONDS = 300;

/**
 * Presigned GET for viewing / downloading one evidence object. `contentType` and
 * `contentDisposition` become the signed `response-content-type` / `response-content-disposition`
 * overrides, so the store answers with the type recorded in the database (not whatever the uploader
 * sent) and the chosen inline / attachment disposition.
 */
export async function presignEvidenceGet(cfg: R2Config, key: string, now: Date, opts: {
  contentType: string;
  contentDisposition: string;
  expiresSeconds?: number;
}): Promise<{ url: string; expires_in: number }> {
  const expires = opts.expiresSeconds ?? GET_EXPIRES_SECONDS;
  const url = await presignUrl({
    method: 'GET',
    host: `${cfg.accountId}.r2.cloudflarestorage.com`,
    path: `/${cfg.bucket}/${key}`,
    region: 'auto',
    service: 's3',
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    date: now,
    expiresSeconds: expires,
    query: { 'response-content-disposition': opts.contentDisposition, 'response-content-type': opts.contentType },
  });
  return { url, expires_in: expires };
}
