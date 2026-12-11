// D86: recorded parts kept on the phone after upload, so the operator can play and crop a recording offline
// (docs/23 §2 "Playback source"). The outbox hands a stored part over (OutboxDeps.retainFile) instead of deleting it;
// this store moves the file into its own folder and keeps a small index.
//
// Policy (one place, `releaseDecision`):
//   - kept while the part's task is open on this phone (fetchOpenTasks / applyOpenTasks);
//   - once the task is no longer open (done, cancelled, reassigned), kept 72 h more (the D43 late window, in which a
//     crop saved offline is still accepted), then released;
//   - released at once when the recording is final (cut job done / cut files exist) or its parts were erased;
//   - the low-storage guard releases whole recordings, oldest first, until free space is back above the warn line
//     (500 MB), and nothing new is kept while space is below it;
//   - everything goes at sign-out (wipe).
// Without a local copy the crop screen streams the parts from the server (evidence-view).
// Pure: file moves, free space and the index persistence are injected (tested in retained.test.ts).
import { LOW_STORAGE_WARN_BYTES } from '../outbox/selectors';
import type { OutboxFile, OutboxItem } from '../outbox/types';

/** D43 late window: a crop saved offline before the task closed is accepted this long after. */
export const RETAIN_AFTER_TASK_MS = 72 * 3_600_000;

export interface RetainedPart {
  recording_id: string;
  part: number;
  case_id: string;
  task_id: string | null;
  /** file:// in the recordings folder. */
  local_path: string;
  duration_ms: number;
  size_bytes: number;
  mime_type: string;
  sha256: string;
  retained_at: string;
  /** First time this phone saw the task as no longer open (null = open / unknown). */
  task_gone_at: string | null;
}

export interface RetainedIo {
  /** Move the stored sandbox file to the recordings folder under `name`; returns its new file:// URI. */
  move(from: string, name: string): Promise<string>;
  remove(uri: string): Promise<void>;
  freeBytes(): Promise<number>;
  load(): Promise<RetainedPart[]>;
  save(parts: readonly RetainedPart[]): Promise<void>;
}

export interface ReleaseContext {
  now: Date;
  /** Free space on the phone (null = unknown: no space release). */
  freeBytes: number | null;
  /** Recordings that are final or erased on the server. */
  finalRecordings?: ReadonlySet<string>;
}

/**
 * Which recordings to release now (whole recordings: a recording with a missing part cannot be played offline).
 * Task gone > 72 h and final recordings first; then, if space is low, the oldest kept recordings until the freed
 * bytes bring free space back to LOW_STORAGE_WARN_BYTES.
 */
export function releaseDecision(parts: readonly RetainedPart[], ctx: ReleaseContext): string[] {
  const byRec = new Map<string, RetainedPart[]>();
  for (const p of parts) {
    const l = byRec.get(p.recording_id);
    if (l) l.push(p);
    else byRec.set(p.recording_id, [p]);
  }
  const out: string[] = [];
  const now = ctx.now.getTime();
  for (const [rid, list] of byRec) {
    const final = ctx.finalRecordings?.has(rid) ?? false;
    const gone = list.some((p) => p.task_gone_at !== null && now - Date.parse(p.task_gone_at) >= RETAIN_AFTER_TASK_MS);
    if (final || gone) out.push(rid);
  }
  if (ctx.freeBytes !== null && ctx.freeBytes < LOW_STORAGE_WARN_BYTES) {
    let free = ctx.freeBytes + [...byRec].filter(([rid]) => out.includes(rid)).reduce((n, [, l]) => n + bytes(l), 0);
    const oldest = [...byRec]
      .filter(([rid]) => !out.includes(rid))
      .sort(([, a], [, b]) => firstAt(a).localeCompare(firstAt(b)));
    for (const [rid, list] of oldest) {
      if (free >= LOW_STORAGE_WARN_BYTES) break;
      out.push(rid);
      free += bytes(list);
    }
  }
  return out;
}

const bytes = (l: readonly RetainedPart[]) => l.reduce((n, p) => n + Math.max(0, p.size_bytes), 0);
const firstAt = (l: readonly RetainedPart[]) => l.reduce((m, p) => (p.retained_at < m ? p.retained_at : m), l[0]?.retained_at ?? '');

/** Key of a part in `paths()`. */
export const partKey = (recordingId: string, part: number): string => `${recordingId}:${part}`;

export class RetainedRecordings {
  private io: RetainedIo;
  private now: () => Date;
  private parts: RetainedPart[] = [];
  private listeners = new Set<() => void>();
  private snap: ReadonlyMap<string, string> | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(io: RetainedIo, now: () => Date = () => new Date()) {
    this.io = io;
    this.now = now;
  }

  async init(): Promise<void> {
    try {
      this.parts = await this.io.load();
    } catch {
      this.parts = [];
    }
    this.changed();
  }

  /** Local file of each kept part, by partKey(recording_id, part). */
  paths(): ReadonlyMap<string, string> {
    if (!this.snap) this.snap = new Map(this.parts.map((p) => [partKey(p.recording_id, p.part), p.local_path] as const));
    return this.snap;
  }

  list(): readonly RetainedPart[] {
    return this.parts;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * OutboxDeps.retainFile: take over a stored part. False (the outbox deletes it) for a file that is not a part, when
   * space is low, or when the move fails.
   */
  retain(item: Pick<OutboxItem, 'case_id' | 'task_id'>, file: OutboxFile): Promise<boolean> {
    return this.serial(async () => {
      const r = file.recording;
      if (!r) return false;
      try {
        if ((await this.io.freeBytes()) < LOW_STORAGE_WARN_BYTES) return false;
      } catch {
        return false;
      }
      const ext = (file.ext || 'bin').toLowerCase().replace(/[^0-9a-z]/g, '') || 'bin';
      const safeId = r.id.toLowerCase().replace(/[^0-9a-f-]/g, '');
      let path: string;
      try {
        path = await this.io.move(file.local_path, `${safeId}-p${r.part}.${ext}`);
      } catch {
        return false;
      }
      const key = partKey(r.id, r.part);
      const old = this.parts.find((p) => partKey(p.recording_id, p.part) === key);
      if (old && old.local_path !== path) await this.io.remove(old.local_path).catch(() => {});
      this.parts = [...this.parts.filter((p) => p !== old), {
        recording_id: r.id, part: r.part, case_id: item.case_id, task_id: item.task_id, local_path: path,
        duration_ms: r.duration_ms, size_bytes: file.size_bytes, mime_type: file.mime_type, sha256: file.sha256,
        retained_at: this.now().toISOString(), task_gone_at: null,
      }];
      await this.persist();
      this.changed();
      return true;
    });
  }

  /** The operator's open tasks (all cases) as read from the server: start / stop the 72 h clock per part. */
  noteOpenTasks(openTaskIds: ReadonlySet<string>): Promise<void> {
    return this.serial(async () => {
      const at = this.now().toISOString();
      let dirty = false;
      for (const p of this.parts) {
        const open = p.task_id !== null && openTaskIds.has(p.task_id);
        if (!open && p.task_gone_at === null) { p.task_gone_at = at; dirty = true; }
        if (open && p.task_gone_at !== null) { p.task_gone_at = null; dirty = true; }
      }
      if (dirty) await this.persist();
      await this.releaseNow(null, undefined);
    });
  }

  /** Release what the policy says (call with free space once a minute, and with final recordings after a thread read). */
  sweep(freeBytes: number | null, finalRecordings?: ReadonlySet<string>): Promise<void> {
    return this.serial(() => this.releaseNow(freeBytes, finalRecordings));
  }

  /** Sign-out: every kept part goes. */
  wipe(): Promise<void> {
    return this.serial(async () => {
      for (const p of this.parts) await this.io.remove(p.local_path).catch(() => {});
      this.parts = [];
      await this.persist();
      this.changed();
    });
  }

  private async releaseNow(freeBytes: number | null, finals: ReadonlySet<string> | undefined): Promise<void> {
    const ids = new Set(releaseDecision(this.parts, { now: this.now(), freeBytes, finalRecordings: finals }));
    if (ids.size === 0) return;
    const gone = this.parts.filter((p) => ids.has(p.recording_id));
    for (const p of gone) await this.io.remove(p.local_path).catch(() => {});
    this.parts = this.parts.filter((p) => !ids.has(p.recording_id));
    await this.persist();
    this.changed();
  }

  private async persist(): Promise<void> {
    await this.io.save(this.parts).catch(() => {});
  }

  /** One change at a time (the outbox, the minute tick and the screens all call in). */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private changed(): void {
    this.snap = null;
    for (const l of this.listeners) l();
  }
}
