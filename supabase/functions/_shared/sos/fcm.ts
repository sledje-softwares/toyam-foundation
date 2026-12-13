// Firebase Cloud Messaging (HTTP v1) for the SOS dispatcher (D90, docs/26-sos.md): Google service-account JSON, an
// OAuth2 access token from a JWT signed with WebCrypto RS256 (PKCS8 private key), cached in memory until shortly
// before it expires, the high-priority data message, and the classification of FCM's answer.
// The token endpoint is fixed (https://oauth2.googleapis.com/token), whatever token_uri the JSON names, so the
// signed assertion only ever goes to Google. Nothing here logs; callers log counts only (never tokens or keys).
// No npm imports: runs in Deno and in Node's type stripping (tests: services/intake/test/sos-fcm.test.ts).

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
/** Seconds before expiry when a cached access token is replaced. */
export const TOKEN_REFRESH_MARGIN_S = 120;
/** ttl of a ring message: the server re-sends every minute while the SOS is open. */
export const RING_TTL = '60s';
/** ttl of a stop message. */
export const STOP_TTL = '600s';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  status: number;
  text(): Promise<string>;
}>;

export interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  private_key_id?: string;
}

/** The parts of the service-account JSON we use, or null when missing / not usable. */
export function parseServiceAccount(json: string | undefined | null): ServiceAccount | null {
  if (!json || !json.trim()) return null;
  let o: unknown;
  try {
    o = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof o !== 'object' || o === null) return null;
  const a = o as Record<string, unknown>;
  if (typeof a.project_id !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(a.project_id)) return null;
  if (typeof a.client_email !== 'string' || !a.client_email.includes('@')) return null;
  if (typeof a.private_key !== 'string' || !a.private_key.includes('PRIVATE KEY')) return null;
  return {
    project_id: a.project_id,
    client_email: a.client_email,
    private_key: a.private_key,
    private_key_id: typeof a.private_key_id === 'string' ? a.private_key_id : undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// base64 / base64url
// ---------------------------------------------------------------------------------------------
function bytesToBinary(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
}

export function base64url(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return btoa(bytesToBinary(bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** DER bytes of a PEM "PRIVATE KEY" (PKCS8). Accepts "\n" written as two characters too. */
export function pemToDer(pem: string): ArrayBuffer {
  const body = pem
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN [A-Z ]+-----/, '')
    .replace(/-----END [A-Z ]+-----/, '')
    .replace(/\s+/g, '');
  const bin = atob(body);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return buf;
}

export async function importPrivateKey(pem: string): Promise<CryptoKey> {
  if (/BEGIN RSA PRIVATE KEY/.test(pem)) throw new Error('PKCS1 keys are not supported; use the PKCS8 key of the service-account JSON');
  return await crypto.subtle.importKey('pkcs8', pemToDer(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

/** A compact JWS (RS256) over the given header and claims. */
export async function signJwtRs256(header: Record<string, unknown>, claims: Record<string, unknown>, key: CryptoKey): Promise<string> {
  const input = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const sig = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, key, new TextEncoder().encode(input));
  return `${input}.${base64url(new Uint8Array(sig))}`;
}

/** The OAuth2 JWT-bearer assertion for the FCM scope (valid 1 hour). */
export async function googleAssertion(account: ServiceAccount, key: CryptoKey, nowS: number): Promise<string> {
  const header: Record<string, unknown> = { alg: 'RS256', typ: 'JWT' };
  if (account.private_key_id) header.kid = account.private_key_id;
  return await signJwtRs256(header, {
    iss: account.client_email,
    scope: FCM_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat: nowS,
    exp: nowS + 3600,
  }, key);
}

export interface AccessTokenSource {
  /** A valid access token (cached; one exchange at a time). */
  get(): Promise<string>;
  /** Forget the cached token (FCM answered 401). */
  invalidate(): void;
}

export class OAuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'OAuthError';
    this.status = status;
  }
}

export function createAccessTokenSource(account: ServiceAccount, fetchFn: FetchLike, nowMs: () => number = () => Date.now()): AccessTokenSource {
  let cached: { token: string; until: number } | null = null;
  let inflight: Promise<string> | null = null;
  let keyP: Promise<CryptoKey> | null = null;

  async function exchange(): Promise<string> {
    keyP ??= importPrivateKey(account.private_key);
    let key: CryptoKey;
    try {
      key = await keyP;
    } catch (e) {
      keyP = null;
      throw e;
    }
    const nowS = Math.floor(nowMs() / 1000);
    const assertion = await googleAssertion(account, key, nowS);
    const res = await fetchFn(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(assertion)}`,
    });
    const text = await res.text();
    if (res.status !== 200) throw new OAuthError(`token endpoint answered ${res.status}`, res.status);
    let j: { access_token?: unknown; expires_in?: unknown };
    try {
      j = JSON.parse(text);
    } catch {
      throw new OAuthError('token endpoint answered no JSON', res.status);
    }
    if (typeof j.access_token !== 'string' || !j.access_token) throw new OAuthError('token endpoint answered no access_token', res.status);
    const life = typeof j.expires_in === 'number' && j.expires_in > 0 ? j.expires_in : 3600;
    cached = { token: j.access_token, until: nowMs() + Math.max(life - TOKEN_REFRESH_MARGIN_S, 30) * 1000 };
    return j.access_token;
  }

  return {
    get() {
      if (cached && nowMs() < cached.until) return Promise.resolve(cached.token);
      inflight ??= exchange().finally(() => {
        inflight = null;
      });
      return inflight;
    },
    invalidate() {
      cached = null;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------
export type SosMessageKind = 'ring' | 'stop';

export interface SosMessageAlert {
  sos_id: string;
  kind: SosMessageKind;
  fe_name: string | null;
  raised_at: string | null;
  lat: number | null;
  lon: number | null;
  accuracy_m: number | null;
}

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

/** FCM v1 body: a high-priority data message (no notification block: the app shows its own full-screen alarm). */
export function buildFcmMessage(token: string, alert: SosMessageAlert): Record<string, unknown> {
  return {
    message: {
      token,
      data: {
        type: alert.kind === 'ring' ? 'sos_ring' : 'sos_stop',
        sos_id: alert.sos_id,
        fe_name: str(alert.fe_name).slice(0, 100),
        raised_at: str(alert.raised_at),
        lat: str(alert.lat),
        lon: str(alert.lon),
        accuracy_m: str(alert.accuracy_m),
      },
      android: { priority: 'high', ttl: alert.kind === 'ring' ? RING_TTL : STOP_TTL },
    },
  };
}

export function fcmSendUrl(projectId: string): string {
  return `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`;
}

/**
 * sent: delivered to FCM. unregistered: the token is gone (404 / UNREGISTERED): finish that device. auth: our access
 * token was refused (401 / 403 UNAUTHENTICATED / PERMISSION_DENIED): drop the cached token. failed: anything else
 * (quota, 5xx, bad request); the next run tries again.
 */
export type FcmOutcome = 'sent' | 'unregistered' | 'auth' | 'failed';

export function classifyFcmResponse(status: number, bodyText: string): FcmOutcome {
  if (status >= 200 && status < 300) return 'sent';
  if (status === 404) return 'unregistered';
  let errorCode = '';
  let errStatus = '';
  try {
    const j = JSON.parse(bodyText) as { error?: { status?: unknown; details?: unknown } };
    errStatus = typeof j.error?.status === 'string' ? j.error.status : '';
    if (Array.isArray(j.error?.details)) {
      for (const d of j.error.details as Record<string, unknown>[]) {
        if (d && typeof d.errorCode === 'string') errorCode = d.errorCode;
      }
    }
  } catch {
    // not JSON
  }
  if (errorCode === 'UNREGISTERED') return 'unregistered';
  if (status === 401 || errStatus === 'UNAUTHENTICATED') return 'auth';
  if (status === 403 && errorCode !== 'SENDER_ID_MISMATCH') return 'auth';
  return 'failed';
}

export async function sendFcmMessage(
  fetchFn: FetchLike,
  projectId: string,
  accessToken: string,
  message: Record<string, unknown>,
): Promise<FcmOutcome> {
  try {
    const res = await fetchFn(fcmSendUrl(projectId), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(message),
    });
    return classifyFcmResponse(res.status, await res.text());
  } catch {
    return 'failed';
  }
}
