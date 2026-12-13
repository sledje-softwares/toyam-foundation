// D88: signed network token from the web Worker (`GET {EXPO_PUBLIC_WEB_URL}/api/geo` -> { token }). The phone treats it
// as opaque. Any failure (offline, 503, timeout, bad body, no URL) just means "no token": nothing is ever shown.

export const GEO_REFRESH_MS = 120_000;
export const GEO_MAX_AGE_MS = 300_000;
export const GEO_TIMEOUT_MS = 5_000;

export interface GeoTokenDeps {
  /** Base URL of the web app, without a trailing slash needed; empty / undefined = feature off. */
  baseUrl: string | undefined;
  fetch: (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
  now: () => number;
  timeoutMs?: number;
}

export interface GeoTokenClient {
  /** One fetch; never throws. Resolves true when a new token was stored. */
  refresh(): Promise<boolean>;
  /** The newest token when it was fetched <= 5 minutes ago, else null. */
  current(): string | null;
}

export function createGeoTokenClient(deps: GeoTokenDeps): GeoTokenClient {
  let token: string | null = null;
  let fetchedAt = 0;
  const base = (deps.baseUrl ?? '').trim().replace(/\/+$/, '');
  return {
    async refresh() {
      if (!base) return false;
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), deps.timeoutMs ?? GEO_TIMEOUT_MS) : null;
      try {
        const res = await deps.fetch(`${base}/api/geo`, { signal: ctl?.signal, headers: { accept: 'application/json' } });
        if (!res.ok) return false;
        const body = (await res.json()) as { token?: unknown } | null;
        if (!body || typeof body.token !== 'string' || body.token.length === 0 || body.token.length > 2000) return false;
        token = body.token;
        fetchedAt = deps.now();
        return true;
      } catch {
        return false;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    current() {
      if (!token) return null;
      const age = deps.now() - fetchedAt;
      return age >= 0 && age <= GEO_MAX_AGE_MS ? token : null;
    },
  };
}
