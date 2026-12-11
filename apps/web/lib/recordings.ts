/**
 * D86 recordings, office side: pure logic. An operator's recording reaches the server as parts (evidence rows with the
 * same `recording_id`, `recording_part` 1, 2, …, `recording_duration_ms`). The office sees ONE tile per recording; after
 * the operator crops it (latest `recording_crops` row), one tile per crop, playing its range across the parts, until the
 * cut job has made one real file per crop (those files are `capture_source = recording_cut` and show as normal files).
 * No React, no server imports.
 */
import { formatClipDuration } from "./evidence-item";
import { formatDmyHm } from "./format";

export type CropSpec = { startMs: number; endMs: number; name: string | null };

export type CutJobMeta = { id: string; status: string; dueAt: string; erasedAt: string | null; lastError: string | null };

/** What the case page knows about one recording besides its parts. */
export type RecordingMeta = {
  crops: CropSpec[] | null;
  totalMs: number | null;
  keptMs: number | null;
  job: CutJobMeta | null;
};

/** One stretch of one part to play: `toMs` null = to the end of the part. */
export type Segment = { evidenceId: string; part: number; fromMs: number; toMs: number | null };

export type RecordingTile = {
  recordingId: string;
  kind: "whole" | "crop";
  /** 1-based crop number (crop tiles). */
  cropNo: number | null;
  partCount: number;
  /** Length of what the tile plays (whole recording, or the crop); null when a part has no length. */
  lengthMs: number | null;
  segments: Segment[];
  /** The evidence row whose place the tile takes (the thread shows it in that row's message). */
  anchorId: string;
  /** "Cropped by operator · 3 crops · …" (crop tiles). */
  line: string | null;
  /** The cut job is running / queued, or failed (staff line). */
  cutting: "running" | "failed" | null;
  jobId: string | null;
  /** Orchestrator / admin may retry a failed job. */
  canRetry: boolean;
  /** Whole-recording tile: the parts for download. */
  parts: { id: string; part: number; durationMs: number | null }[];
};

/** The columns a recording part carries (read with the evidence rows). */
export type RecordingFields = {
  recordingId: string | null;
  recordingPart: number | null;
  recordingDurationMs: number | null;
  croppedOut: boolean;
};

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Reads the recording columns of an evidence row defensively (they do not exist before the D86 migration). */
export function recordingFields(row: unknown): RecordingFields {
  const r = typeof row === "object" && row !== null ? (row as Record<string, unknown>) : {};
  return {
    recordingId: typeof r.recording_id === "string" ? r.recording_id : null,
    recordingPart: isNum(r.recording_part) ? r.recording_part : null,
    recordingDurationMs: isNum(r.recording_duration_ms) && r.recording_duration_ms > 0 ? r.recording_duration_ms : null,
    croppedOut: typeof r.cropped_out_at === "string" && r.cropped_out_at !== "",
  };
}

/** The recording fields as EvidenceItem properties, for a row read with the recording columns. */
export function recordingItemFields(row: unknown) {
  const r = recordingFields(row);
  return { recordingId: r.recordingId, recordingPart: r.recordingPart, recordingDurationMs: r.recordingDurationMs, croppedOut: r.croppedOut };
}

/** `recording_crops.crops` (jsonb `[{start_ms, end_ms, name, …}]`) in time order; malformed entries dropped. */
export function parseCrops(raw: unknown): CropSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: CropSpec[] = [];
  for (const c of raw) {
    if (typeof c !== "object" || c === null) continue;
    const o = c as Record<string, unknown>;
    if (!isNum(o.start_ms) || !isNum(o.end_ms) || o.end_ms <= o.start_ms || o.start_ms < 0) continue;
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim() : null;
    out.push({ startMs: o.start_ms, endMs: o.end_ms, name });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** Latest crop save per recording (highest `seq`), plus the job of each recording. */
export function buildMeta(
  cropRows: { recording_id: string; seq: number; crops: unknown; total_ms: number; kept_ms: number }[] | null | undefined,
  jobRows: { id: string; recording_id: string; status: string; due_at: string; erased_at: string | null; last_error: string | null }[] | null | undefined,
): Map<string, RecordingMeta> {
  const out = new Map<string, RecordingMeta>();
  const latest = new Map<string, NonNullable<typeof cropRows>[number]>();
  for (const r of cropRows ?? []) {
    const cur = latest.get(r.recording_id);
    if (!cur || r.seq > cur.seq) latest.set(r.recording_id, r);
  }
  for (const [id, r] of latest) {
    const crops = parseCrops(r.crops);
    out.set(id, { crops: crops.length ? crops : null, totalMs: r.total_ms, keptMs: r.kept_ms, job: null });
  }
  for (const j of jobRows ?? []) {
    const m = out.get(j.recording_id) ?? { crops: null, totalMs: null, keptMs: null, job: null };
    m.job = { id: j.id, status: j.status, dueAt: j.due_at, erasedAt: j.erased_at, lastError: j.last_error };
    out.set(j.recording_id, m);
  }
  return out;
}

const crops = (n: number) => `${n} ${n === 1 ? "crop" : "crops"}`;

/** "Cropped by operator · 3 crops · 4:10 kept of 7:45 · rest erased on 12/12/2026 14:05" (IST). */
export function croppedLine(meta: RecordingMeta): string | null {
  if (!meta.crops) return null;
  const bits = ["Cropped by operator", crops(meta.crops.length)];
  const kept = formatClipDuration(meta.keptMs);
  const total = formatClipDuration(meta.totalMs);
  if (kept && total) bits.push(`${kept} kept of ${total}`);
  if (meta.job?.status === "done" && meta.job.erasedAt) bits.push(`rest erased on ${formatDmyHm(meta.job.erasedAt)}`);
  else if (meta.job?.dueAt) bits.push(`rest erased on ${formatDmyHm(meta.job.dueAt)}`);
  return bits.join(" · ");
}

type Part = { id: string; part: number; durationMs: number | null; startMs: number; croppedOut: boolean };

/** Parts in order with their start on the recording timeline (parts laid end to end). */
export function timeline(parts: { id: string; part: number | null; durationMs: number | null; croppedOut: boolean }[]): Part[] {
  const sorted = [...parts].sort((a, b) => (a.part ?? 1e9) - (b.part ?? 1e9));
  let at = 0;
  return sorted.map((p, i) => {
    const out = { id: p.id, part: p.part ?? i + 1, durationMs: p.durationMs, startMs: at, croppedOut: p.croppedOut };
    at += p.durationMs ?? 0;
    return out;
  });
}

/** What to play for a crop (`range`) or the whole recording (null): stretches of the parts that are still there. */
export function segmentsFor(parts: Part[], range: { startMs: number; endMs: number } | null): Segment[] {
  const out: Segment[] = [];
  for (const p of parts) {
    if (p.croppedOut) continue;
    if (!range) {
      out.push({ evidenceId: p.id, part: p.part, fromMs: 0, toMs: null });
      continue;
    }
    const end = p.startMs + (p.durationMs ?? 0);
    if (p.durationMs === null ? p.startMs > range.endMs : end <= range.startMs || p.startMs >= range.endMs) continue;
    const from = Math.max(range.startMs, p.startMs) - p.startMs;
    const to = Math.min(range.endMs, end) - p.startMs;
    out.push({ evidenceId: p.id, part: p.part, fromMs: from, toMs: p.durationMs !== null && to >= p.durationMs ? null : to });
  }
  return out;
}

/** Sum of the lengths, null when any is unknown. */
export function totalLength(parts: { durationMs: number | null }[]): number | null {
  let sum = 0;
  for (const p of parts) {
    if (p.durationMs === null) return null;
    sum += p.durationMs;
  }
  return sum > 0 ? sum : null;
}

/** The part of a recording a position falls in (for a crop's poster / labels); the first part when none matches. */
function partAt(parts: Part[], ms: number): Part | undefined {
  return parts.find((p) => !p.croppedOut && p.durationMs !== null && ms >= p.startMs && ms < p.startMs + p.durationMs) ?? parts.find((p) => !p.croppedOut);
}

/** The shape `collapseRecordings` needs; EvidenceItem and the report panel's file both fit. */
export type Collapsible = {
  id: string;
  type: string;
  name: string;
  source: string;
  size?: number | null;
  sha256?: string | null;
  media?: { durationMs: number | null } | null;
  recordingId?: string | null;
  recordingPart?: number | null;
  recordingDurationMs?: number | null;
  croppedOut?: boolean;
  recording?: RecordingTile | null;
  cutFrom?: boolean;
};

export type CollapseOpts = { canRetry?: boolean };

/**
 * One tile per recording (or per crop) instead of one per part. Cropped-out parts never show (they only count for the
 * timeline); when the cut job is done the parts are gone and the cut files (`recording_cut`) are the normal files.
 * A recording's tile(s) take the place of the first of its parts in `items`; everything else keeps its place.
 */
export function collapseRecordings<T extends Collapsible>(items: T[], metas: Map<string, RecordingMeta>, opts: CollapseOpts = {}): T[] {
  const byRec = new Map<string, T[]>();
  for (const it of items) {
    if (it.recordingId && it.source !== "recording_cut") byRec.set(it.recordingId, [...(byRec.get(it.recordingId) ?? []), it]);
  }
  const out: T[] = [];
  const done = new Set<string>();
  for (const it of items) {
    if (!it.recordingId) {
      out.push(it);
      continue;
    }
    if (it.source === "recording_cut") {
      out.push({ ...it, cutFrom: true });
      continue;
    }
    if (done.has(it.recordingId)) continue;
    done.add(it.recordingId);
    out.push(...tilesOf(it, byRec.get(it.recordingId)!, metas.get(it.recordingId) ?? null, opts));
  }
  return out;
}

function tilesOf<T extends Collapsible>(first: T, group: T[], meta: RecordingMeta | null, opts: CollapseOpts): T[] {
  const tl = timeline(group.map((g) => ({ id: g.id, part: g.recordingPart ?? null, durationMs: g.recordingDurationMs ?? null, croppedOut: Boolean(g.croppedOut) })));
  const byId = new Map(group.map((g) => [g.id, g]));
  const job = meta?.job ?? null;
  const cuttingState = job && (job.status === "queued" || job.status === "running") ? ("running" as const) : job?.status === "failed" ? ("failed" as const) : null;
  const base = {
    recordingId: first.recordingId!,
    partCount: tl.filter((p) => !p.croppedOut).length,
    anchorId: first.id,
    cutting: cuttingState,
    jobId: job?.id ?? null,
    canRetry: Boolean(opts.canRetry) && job?.status === "failed",
  };
  const make = (anchor: T, over: { id: string; name: string; kind: "whole" | "crop"; cropNo: number | null; lengthMs: number | null; segments: Segment[]; line: string | null }): T => {
    const tile: RecordingTile = {
      ...base,
      kind: over.kind,
      cropNo: over.cropNo,
      lengthMs: over.lengthMs,
      segments: over.segments,
      line: over.line,
      parts: over.kind === "whole" ? tl.filter((p) => !p.croppedOut).map((p) => ({ id: p.id, part: p.part, durationMs: p.durationMs })) : [],
    };
    return {
      ...anchor,
      id: over.id,
      name: over.name,
      media: { durationMs: over.lengthMs },
      size: over.kind === "whole" ? group.filter((g) => !g.croppedOut).reduce((s, g) => s + (g.size ?? 0), 0) || null : null,
      sha256: null,
      recording: tile,
    };
  };

  if (meta?.crops) {
    if (job?.status === "done") return []; // the parts are erased; the cut files stand in their place
    const line = croppedLine(meta);
    return meta.crops.flatMap((c, i) => {
      const segments = segmentsFor(tl, c);
      const startPart = partAt(tl, c.startMs);
      const anchor = (startPart && byId.get(startPart.id)) || first;
      if (segments.length === 0) return [];
      return [make(anchor, { id: `rec:${first.recordingId}:c${i + 1}`, name: c.name ?? `Crop ${i + 1}`, kind: "crop", cropNo: i + 1, lengthMs: c.endMs - c.startMs, segments, line })];
    });
  }
  const visible = tl.filter((p) => !p.croppedOut);
  if (visible.length === 0) return [];
  const anchor = byId.get(visible[0].id) ?? first;
  const noun = first.type === "audio" ? "Audio recording" : "Video recording";
  return [make(anchor, { id: `rec:${first.recordingId}`, name: noun, kind: "whole", cropNo: null, lengthMs: totalLength(visible), segments: segmentsFor(tl, null), line: null })];
}

/** "3 parts · 2:45" / "Crop 2 · 2:10" under a tile's name; null for normal files. */
export function recordingLine(r: { recording?: RecordingTile | null }): string | null {
  const t = r.recording;
  if (!t) return null;
  const len = formatClipDuration(t.lengthMs);
  const what = t.kind === "crop" ? `Crop ${t.cropNo}` : t.partCount === 1 ? "1 part" : `${t.partCount} parts`;
  return len ? `${what} · ${len}` : what;
}

/** Staff line about the cut job: null when nothing to say. */
export function cutStatusLine(t: RecordingTile | null | undefined): string | null {
  if (!t?.cutting) return null;
  return t.cutting === "running" ? "Cutting the crops…" : "Cutting failed — orchestrator notified";
}

/** Next segment index after one ended, or null at the end. */
export function nextSegment(index: number, count: number): number | null {
  return index + 1 < count ? index + 1 : null;
}

/** True when the playback position has reached the end of a segment that stops early. */
export function segmentDone(seg: Segment, currentSec: number): boolean {
  return seg.toMs !== null && currentSec * 1000 >= seg.toMs - 30;
}
