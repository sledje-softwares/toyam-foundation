// D91: recordings started from the "On duty" notification (Video / Audio next to SOS), pure part, tested.
// The service records without the app's JS, so the case is decided beforehand (the target, named on the notification)
// and every finished part waits on disk with a note until it is on the outbox (drainParts).
import type { NewItem } from '../outbox/types';
import { isUuid, segmentSizeProblem, usableSegment, type RawSegment } from './session';
import { buildSegmentFile, buildSegmentItem, segmentSandboxName, type SegmentContext } from './segment';

export interface ShortcutTarget {
  caseId: string;
  taskId: string;
  /** What the operator knows the case by (insured's name, else the reference). */
  label: string;
}

interface OpenTaskLike { task_id: string; case_id: string; created_at?: string }

/**
 * The case a tap on Video / Audio records for: the operator's only case with an open task (user 2026-12-19, Q41).
 * With two or more such cases there is no default: the tap opens the app, which asks every time. Never a guess between
 * several cases: a file in the wrong case cannot be moved. Within the case, the task kept from before while it is still
 * open, else the newest open task.
 */
export function pickTarget(
  open: readonly OpenTaskLike[], current: ShortcutTarget | null, label: (caseId: string) => string,
): ShortcutTarget | null {
  const caseIds = new Set(open.map((t) => t.case_id));
  if (caseIds.size !== 1) return null;
  const caseId = [...caseIds][0]!;
  const tasks = open.filter((t) => t.case_id === caseId).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  const same = current?.caseId === caseId && tasks.some((t) => t.task_id === current.taskId);
  return {
    caseId, taskId: same ? current!.taskId : tasks[0]!.task_id,
    label: label(caseId) || (current?.caseId === caseId ? current.label : ''),
  };
}

export interface ShortcutPart {
  /** Name of the note, for ack. */
  name: string;
  raw: RawSegment;
  part: number;
  ctx: SegmentContext;
}

/** A note written by RecorderShortcut.savePart, or null when it cannot be used. */
export function parsePart(json: string): ShortcutPart | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  const { name, uri, sessionId, mediaType, caseId, taskId } = o;
  const part = Number(o.part);
  if (typeof name !== 'string' || typeof uri !== 'string' || typeof caseId !== 'string' || typeof taskId !== 'string') return null;
  if (!isUuid(sessionId) || (mediaType !== 'audio' && mediaType !== 'video') || !Number.isInteger(part) || part < 1) return null;
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  return {
    name, part,
    raw: {
      sessionId, index: part, uri, mediaType, startedAtMs: Number(o.startedAtMs), durationMs: Number(o.durationMs),
      width: num(o.width), height: num(o.height),
    },
    ctx: { caseId, taskId, categoryCode: null, checklistItemId: null },
  };
}

export interface DrainDeps {
  list(): Promise<string[]>;
  /** Deletes the note and the recorder's file. */
  ack(name: string): Promise<void>;
  exists(uri: string): boolean;
  /** Copy (not move: the original stays until ack) into the outbox sandbox. */
  copy(uri: string, name: string): Promise<string>;
  fileSize(uri: string): Promise<number>;
  sha256(uri: string): Promise<string>;
  remove(uri: string): Promise<void>;
  /** This part is already on the outbox or was sent (the app died between enqueue and ack). */
  known(recordingId: string, part: number): boolean;
  enqueue(item: NewItem): Promise<unknown>;
  uuid(): string;
  log(m: string): void;
}

/** Put every waiting part on the outbox, in recording order. Returns how many. A part that fails stays for the next run. */
export async function drainParts(d: DrainDeps): Promise<number> {
  const parts = (await d.list()).flatMap((j) => parsePart(j) ?? [])
    .sort((a, b) => a.raw.startedAtMs - b.raw.startedAtMs || a.part - b.part);
  let queued = 0;
  for (const p of parts) {
    const id = p.raw.sessionId.toLowerCase();
    let local: string | null = null;
    try {
      if (d.known(id, p.part) || !d.exists(p.raw.uri)) {
        await d.ack(p.name);
        continue;
      }
      local = await d.copy(p.raw.uri, segmentSandboxName(d.uuid(), p.raw));
      const sizeBytes = await d.fileSize(local);
      if (!usableSegment(p.raw, sizeBytes) || segmentSizeProblem(p.raw.mediaType, sizeBytes)) {
        d.log(`shortcut part ${p.name}: not usable (${sizeBytes} bytes)`);
        await d.remove(local);
        await d.ack(p.name);
        continue;
      }
      const file = buildSegmentFile(p.raw, { localPath: local, sha256: await d.sha256(local), sizeBytes }, p.ctx, { recordingId: id, part: p.part });
      await d.enqueue(buildSegmentItem(file, p.ctx));
      local = null; // the outbox owns it now
      queued += 1;
      await d.ack(p.name);
    } catch (e) {
      d.log(`shortcut part ${p.name}: ${e instanceof Error ? e.message : String(e)}`);
      if (local) await d.remove(local).catch(() => undefined);
    }
  }
  return queued;
}
