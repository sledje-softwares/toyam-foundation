// One polling run of the Gmail → intake relay. Since D33 this is the hourly safety net behind
// push intake (email.ts); it is idempotent, so mail already forwarded is ignored downstream.
// Originally D12. No Cloudflare imports here so it can be
// tested in Node; `index.ts` wires it to cron, KV and `connect()`.
import { type Duplex, ImapClient } from './imap.ts';

export interface RelayEnv {
  GMAIL_USER: string;
  GMAIL_APP_PASSWORD: string;
  INTAKE_URL: string;              // https://<project>.supabase.co/functions/v1/intake
  INTAKE_SECRET: string;
  MAILBOX?: string;                // default INBOX
  MAX_PER_RUN?: string;            // default 10
  BACKFILL_SINCE?: string;         // optional first-run start, IMAP date e.g. 01-Nov-2026
  ONLY_FROM?: string;              // comma-separated sender domains / addresses (IMAP-side filter)
  RELAY_MAX_ATTEMPTS?: string;     // runs a UID may fail before it is set aside as failed (default 3)
}

/**
 * Answers that will not change on a retry of the same message (bad request, too large, unsupported).
 * Auth / routing / rate-limit answers are configuration or load problems: those are retried.
 */
export function isPermanentStatus(status: number): boolean {
  return status >= 400 && status < 500 && ![401, 403, 404, 405, 408, 409, 425, 429].includes(status);
}

/** IMAP search terms for ONLY_FROM: FROM a | OR FROM a FROM b | OR FROM a OR FROM b FROM c ... */
export function fromCriteria(onlyFrom: string | undefined): string {
  const terms = (onlyFrom ?? '').split(',').map((s) => s.trim().replace(/["\\]/g, '')).filter((s) => s !== '')
    .map((s) => `FROM "${s}"`);
  const or = (t: string[]): string => (t.length === 1 ? t[0] : `OR ${t[0]} ${or(t.slice(1))}`);
  return terms.length ? or(terms) : '';
}

export interface StateStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface RelayState {
  uidValidity: number;
  lastUid: number;
  failUid?: number;                // the UID that failed on the last run(s)
  failCount?: number;              // consecutive runs it failed
}

export interface RunResult {
  relayed: number[];
  failedUid: number | null;
  /** UIDs the intake function could not take, recorded as failed emails (D39 queue) and passed over */
  setAside: number[];
  /** UIDs passed over although even recording them failed with a permanent answer (logged only) */
  skipped: number[];
  state: RelayState;
  note?: string;
}

function intakeOpUrl(base: string, op: string): string {
  const u = new URL(base);
  u.searchParams.set('op', op);
  return u.toString();
}

const STATE_KEY = 'gmail-relay-state';

export async function pollOnce(
  env: RelayEnv,
  open: () => Promise<Duplex> | Duplex,
  store: StateStore,
  post: typeof fetch = fetch,
): Promise<RunResult> {
  const client = new ImapClient(await open());
  try {
    await client.greeting();
    await client.login(env.GMAIL_USER, env.GMAIL_APP_PASSWORD);
    const box = await client.select(env.MAILBOX ?? 'INBOX');

    const saved = await store.get(STATE_KEY);
    let state: RelayState | null = saved ? JSON.parse(saved) : null;
    let note: string | undefined;
    let candidates: number[];
    const filter = fromCriteria(env.ONLY_FROM);
    const withFilter = (c: string) => (filter ? `${c} ${filter}` : c);

    if (!state || state.uidValidity !== box.uidValidity) {
      // First run, or the mailbox was rebuilt: start from now (or from BACKFILL_SINCE).
      note = state ? 'UIDVALIDITY changed: restarted' : 'first run';
      if (env.BACKFILL_SINCE) {
        candidates = await client.uidSearch(withFilter(`SINCE ${env.BACKFILL_SINCE}`));
        state = { uidValidity: box.uidValidity, lastUid: 0 };
      } else {
        state = { uidValidity: box.uidValidity, lastUid: Math.max(box.uidNext - 1, 0) };
        await store.put(STATE_KEY, JSON.stringify(state));
        return { relayed: [], failedUid: null, setAside: [], skipped: [], state, note };
      }
    } else {
      // "n:*" always returns the highest UID, even when it is below n
      candidates = (await client.uidSearch(withFilter(`UID ${state.lastUid + 1}:*`))).filter((u) => u > state!.lastUid);
    }

    const max = parseInt(env.MAX_PER_RUN ?? '10', 10) || 10;
    const maxAttempts = Math.max(parseInt(env.RELAY_MAX_ATTEMPTS ?? '3', 10) || 3, 1);
    const relayed: number[] = [];
    const setAside: number[] = [];
    const skipped: number[] = [];
    let failedUid: number | null = null;
    const startState = JSON.stringify(state);
    // The position is saved once after the loop (also when a fetch throws), not after every message:
    // a crash in between only re-posts mail the intake function already knows (idempotent on Message-ID).
    try {
    for (const uid of candidates.slice(0, max)) {
      const msg = await client.fetchMessage(uid);
      if (msg) {
        const headers: Record<string, string> = {
          'content-type': 'message/rfc822',
          'x-intake-secret': env.INTAKE_SECRET,
        };
        if (msg.gmailThreadId) headers['x-gmail-thread-id'] = msg.gmailThreadId;
        if (msg.gmailMessageId) headers['x-gmail-msgid'] = msg.gmailMessageId;
        headers['x-intake-via'] = 'imap';
        const send = async (url: string, extra: Record<string, string> = {}): Promise<{ status: number; error?: string }> => {
          try {
            const res = await post(url, { method: 'POST', headers: { ...headers, ...extra }, body: msg.raw as unknown as BodyInit });
            return { status: res.ok ? 200 : res.status };
          } catch (e) {
            return { status: 0, error: e instanceof Error ? e.message : String(e) };
          }
        };
        const first = await send(env.INTAKE_URL);
        if (first.status !== 200) {
          // SEC-IN-2: a message that fails for a data reason (or keeps failing run after run) must not
          // hold up the mailbox. It is recorded as a failed email without parsing (D39 failed-mail queue,
          // staff retry it) and the poll moves on. Transient errors are retried as before, in order.
          const attempts = state.failUid === uid ? (state.failCount ?? 0) + 1 : 1;
          const permanent = first.status !== 0 && isPermanentStatus(first.status);
          if (!permanent && attempts < maxAttempts) {
            failedUid = uid;
            state = { ...state, failUid: uid, failCount: attempts };
            break;                                  // keep order: retry from here next run
          }
          const reason = first.status ? `status ${first.status} after ${attempts} run(s)` : `${first.error ?? 'network error'} after ${attempts} run(s)`;
          const rec = await send(intakeOpUrl(env.INTAKE_URL, 'record-failure'), { 'x-intake-error': reason.replace(/[^\x20-\x7e]/g, '?').slice(0, 300) });
          if (rec.status === 200) setAside.push(uid);
          else if (rec.status !== 0 && isPermanentStatus(rec.status)) skipped.push(uid);   // nothing more can be done
          else {
            failedUid = uid;
            state = { ...state, failUid: uid, failCount: attempts };
            break;
          }
        } else {
          relayed.push(uid);
        }
      }
      state = { uidValidity: state.uidValidity, lastUid: uid };
    }
    } finally {
      if (JSON.stringify(state) !== startState) await store.put(STATE_KEY, JSON.stringify(state));
    }
    return { relayed, failedUid, setAside, skipped, state, note };
  } finally {
    await client.logout();
  }
}
