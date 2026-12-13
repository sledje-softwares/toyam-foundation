/**
 * One evidence file as the office cards and the evidence viewer show it (report workspace panel, case evidence tab),
 * plus the pure helpers they share: label order and origin, card states, which image variant the viewer loads,
 * keyboard mapping, zoom scroll and grouping. No React, no server imports.
 */
import type { Enums } from "@/lib/database.types";
import { chooseSource, type CachedFile, type Source } from "@/lib/file-cache/view-core";
import type { Variant } from "@/lib/evidence-view-core";
import type { OcrDisplay } from "@/lib/ocr-display";
import type { FileComment } from "@/lib/evidence-comments";
import type { Tone } from "@/components/ui/badge";
import { isIntentionVerdict, type IntentionVerdict } from "./task-intention";
import type { EvidenceLocation } from "./location";
import type { LocationCheck } from "./location-checks";
import type { RecordingTile } from "./recordings";

export type LabelSource = Enums<"label_source">;

export type EvidenceLabel = {
  categoryId: string;
  name: string;
  /** 0..1 as the labeller reported it; null for people and rules without a score. */
  confidence: number | null;
  source: LabelSource;
  /** Model id for AI labels (evidence_labels.model). */
  model?: string | null;
  /** Who set it (evidence_labels.created_by → profile name) for staff corrections and operator tags. */
  setBy?: string | null;
  setAt?: string | null;
};

export type EvidenceItem = {
  id: string;
  type: Enums<"evidence_type">;
  name: string;
  mime: string | null;
  source: Enums<"capture_source">;
  server_received_at: string;
  relevance: Enums<"evidence_relevance">;
  /** Hashes of the original and its copies (RLS read) for the browser file cache; null for notes / no stored file. */
  file: CachedFile | null;
  labels: EvidenceLabel[];
  /** AI description of the file (evidence_labels.description of the active label). */
  description: string | null;
  /** D54: operator comments added after sending, oldest first. */
  comments: FileComment[];
  /** Gap 35: phone description + full OCR text (staff only, RLS). */
  ocr: OcrDisplay | null;
  /** v_evidence_processing.state */
  processing: string | null;
  matchScore: number | null;
  matchFrom: "category" | "model" | null;
  // Details for the viewer (all optional so older callers keep compiling).
  /** Staff-only transcript of the file (evidence_labels.transcript), null when there is none. */
  transcript?: string | null;
  /** D75: English translation of a non-English transcript (evidence_labels.transcript_en, same row), null when none. */
  transcriptEn?: string | null;
  /** D78: values the AI read from the file (evidence_labels.details, same row as the description). */
  details?: EvidenceDetail[];
  /** D84: the AI's answer to the file's task intention (same readers as the description). */
  intention?: FileIntention | null;
  capturedAt?: string | null;
  uploader?: string | null;
  size?: number | null;
  sha256?: string | null;
  needsDetail?: boolean;
  flagged?: boolean;
  flagReason?: string | null;
  withdrawn?: boolean;
  staffOnly?: boolean;
  taskTitle?: string | null;
  noteText?: string | null;
  /** D74: what the phone recorded about a video (evidence.media_info); null / missing = unknown (older APKs, other types). */
  media?: VideoMedia | null;
  /** D83: a PDF the server made from the operator's photos: its page count (evidence.device_info.pages). */
  compiledPages?: number | null;
  /** D79: where / when the file was captured (lib/location.ts); null = no line (insurer file without GPS, note). */
  location?: EvidenceLocation | null;
  /** D88: fake-GPS / network-far check of a camera file (staff only); null / missing = nothing to warn about. */
  locationCheck?: LocationCheck | null;
  /** D86: a recording part (read from the row); the page collapses parts into one tile (lib/recordings.ts). */
  recordingId?: string | null;
  recordingPart?: number | null;
  recordingDurationMs?: number | null;
  croppedOut?: boolean;
  /** D86: set on a tile that stands for a whole recording or one crop of it. */
  recording?: RecordingTile | null;
  /** D86: a file the server cut from a cropped recording (capture_source recording_cut). */
  cutFrom?: boolean;
};

// ---------------------------------------------------------------------
// Compiled PDFs (D83)
// ---------------------------------------------------------------------
/** Page count of a compiled PDF (capture_source compiled_pdf, device_info.pages), else null. */
export function compiledPages(source: Enums<"capture_source">, deviceInfo: unknown): number | null {
  if (source !== "compiled_pdf") return null;
  const n = deviceInfo && typeof deviceInfo === "object" ? (deviceInfo as { pages?: unknown }).pages : null;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : 0;
}

/** "Made from 4 photos by Ravi" for a compiled PDF, else null. */
export function compiledLine(f: Pick<EvidenceItem, "compiledPages" | "uploader">): string | null {
  if (f.compiledPages === null || f.compiledPages === undefined) return null;
  const n = f.compiledPages;
  const what = n > 0 ? (n === 1 ? "1 photo" : n + " photos") : "photos";
  return "Made from " + what + (f.uploader ? " by " + f.uploader : "");
}

// ---------------------------------------------------------------------
// Videos (D74)
// ---------------------------------------------------------------------
/** The parts of `evidence.media_info` the office shows. */
export type VideoMedia = { durationMs: number | null };

/** Longest duration taken at face value (24 h); anything longer or not a finite positive number is "unknown". */
const MAX_DURATION_MS = 24 * 3600 * 1000;

/**
 * `evidence.media_info` (jsonb, D74: `{duration_ms, width, height, recorded_at, original_sha256, …}`), read defensively:
 * missing, malformed or a non-object value → null; a bad duration → `durationMs: null` (the tile hides it).
 */
export function parseVideoMedia(raw: unknown): VideoMedia | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const d = (raw as Record<string, unknown>).duration_ms;
  const ms = typeof d === "number" ? d : typeof d === "string" && /^\d+(\.\d+)?$/.test(d.trim()) ? Number(d) : NaN;
  return { durationMs: Number.isFinite(ms) && ms > 0 && ms <= MAX_DURATION_MS ? Math.round(ms) : null };
}

const wholeSeconds = (ms: number) => Math.max(1, Math.round(ms / 1000));

/** "0:07", "1:23", "1:02:03" for a clip's length; null when unknown. A clip under a second shows as "0:01". */
export function formatClipDuration(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return null;
  const t = wholeSeconds(ms);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** Spoken form for screen readers: "7 s", "1 min 23 s", "2 min", "1 h 2 min 3 s"; null when unknown. */
export function spokenClipDuration(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return null;
  const t = wholeSeconds(ms);
  const parts: string[] = [];
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  if (h) parts.push(`${h} h`);
  if (m) parts.push(`${m} min`);
  if (s) parts.push(`${s} s`);
  return parts.join(" ");
}

/** "Video, 1 min 23 s" (or "Video" when the length is unknown); null for other types. */
export function videoLabel(f: { type: string; media?: VideoMedia | null }): string | null {
  if (f.type !== "video") return null;
  const d = spokenClipDuration(f.media?.durationMs);
  return d ? `Video, ${d}` : "Video";
}

// ---------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------
const SOURCE_RANK: Record<LabelSource, number> = { human: 0, operator: 1, filename_rule: 2, text_rule: 3, llm: 4, model: 5 };

/** Set by a person (office correction or the operator's own tag): no confidence is shown for these. */
export const isPersonLabel = (s: LabelSource) => s === "human" || s === "operator";

/**
 * Primary first: a person's label wins over rules and AI; within the same kind, higher confidence first (unknown last),
 * then by name so the order is stable.
 */
export function sortLabels<L extends EvidenceLabel>(labels: readonly L[]): L[] {
  const person = (l: L) => (isPersonLabel(l.source) ? 0 : 1);
  return [...labels].sort(
    (a, b) =>
      person(a) - person(b) ||
      (b.confidence ?? -1) - (a.confidence ?? -1) ||
      SOURCE_RANK[a.source] - SOURCE_RANK[b.source] ||
      a.name.localeCompare(b.name),
  );
}

export function primaryLabel<L extends EvidenceLabel>(labels: readonly L[]): L | null {
  return sortLabels(labels)[0] ?? null;
}

/** Whole percent, or null when the label has no score or a person set it. */
export function labelPercent(l: Pick<EvidenceLabel, "confidence" | "source">): number | null {
  if (l.confidence === null || isPersonLabel(l.source)) return null;
  return Math.round(Math.min(1, Math.max(0, l.confidence)) * 100);
}

export type ConfidenceLevel = "high" | "medium" | "low";
export function confidenceLevel(c: number): ConfidenceLevel {
  return c >= 0.85 ? "high" : c >= 0.6 ? "medium" : "low";
}

/** Who or what set a label, for the viewer ("AI · claude-haiku-5-5", "Corrected by Asha"). */
export function labelOrigin(l: EvidenceLabel): { kind: "staff" | "operator" | "rule" | "ai"; text: string } {
  switch (l.source) {
    case "human":
      return { kind: "staff", text: l.setBy ? `Corrected by ${l.setBy}` : "Staff correction" };
    case "operator":
      return { kind: "operator", text: l.setBy ? `Tagged by ${l.setBy}` : "Operator's tag" };
    case "filename_rule":
      return { kind: "rule", text: "File name rule" };
    case "text_rule":
      return { kind: "rule", text: "Text rule" };
    default:
      return { kind: "ai", text: l.model && l.model !== "category_map" ? `AI · ${l.model}` : "AI" };
  }
}

// ---------------------------------------------------------------------
// Card states
// ---------------------------------------------------------------------
export type CardState = { key: string; label: string; tone: Tone; title?: string };

const PROCESSING_STATE: Record<string, CardState> = {
  pending: { key: "labelling", label: "Labelling…", tone: "info" },
  processing: { key: "labelling", label: "Labelling…", tone: "info" },
  failed: { key: "failed", label: "Labelling failed", tone: "danger" },
  none: { key: "unprocessed", label: "Not processed", tone: "neutral" },
};

/** Badges a card shows over its image, most important first. Processing shows only while the file has no label. */
export function cardStates(f: EvidenceItem): CardState[] {
  const out: CardState[] = [];
  if (f.withdrawn) out.push({ key: "withdrawn", label: "Withdrawn", tone: "neutral" });
  if (f.flagged) out.push({ key: "flagged", label: "Flagged", tone: "danger", title: f.flagReason ?? undefined });
  if (f.relevance === "not_relevant") out.push({ key: "not_relevant", label: "Not relevant", tone: "neutral" });
  if (f.staffOnly) out.push({ key: "staff_only", label: "Staff only", tone: "warning" });
  if (f.needsDetail) out.push({ key: "needs_detail", label: "Needs detail", tone: "warning" });
  if (f.labels.length === 0 && f.processing && f.processing !== "done" && PROCESSING_STATE[f.processing]) out.push(PROCESSING_STATE[f.processing]);
  return out;
}

/** Withdrawn or not relevant: the card is shown faded. */
export const isDimmed = (f: Pick<EvidenceItem, "withdrawn" | "relevance">) => Boolean(f.withdrawn) || f.relevance === "not_relevant";

/** The text under the labels: the AI description, else the phone's OCR summary. */
export const itemDescription = (f: Pick<EvidenceItem, "description" | "ocr">) => f.description?.trim() || f.ocr?.summary?.trim() || null;

/** Short type tag for a file without an image ("PDF", "MP4", "M4A"). */
export function fileTypeTag(mime: string | null, type: Enums<"evidence_type">, name = ""): string {
  const sub = (mime ?? "").split(";")[0].split("/")[1]?.toLowerCase() ?? "";
  const known: Record<string, string> = { pdf: "PDF", jpeg: "JPG", png: "PNG", webp: "WEBP", heic: "HEIC", heif: "HEIF", mp4: "MP4", mpeg: "MP3", "x-m4a": "M4A", mp4a: "M4A", aac: "AAC", ogg: "OGG", quicktime: "MOV", msword: "DOC" };
  if (known[sub]) return known[sub];
  if (sub.includes("wordprocessingml")) return "DOCX";
  if (sub.includes("spreadsheetml")) return "XLSX";
  const ext = /\.([a-z0-9]{2,5})$/i.exec(name)?.[1];
  if (ext) return ext.toUpperCase();
  return type === "note" ? "NOTE" : type.toUpperCase();
}

export const CAPTURE_LABELS: Record<Enums<"capture_source">, string> = {
  camera: "Camera",
  gallery: "Gallery",
  share: "Shared",
  web_upload: "Office upload",
  email_attachment: "Insurer email",
  compiled_pdf: "PDF from photos",
  recording_cut: "Cut from a recording",
};

// ---------------------------------------------------------------------
// Viewer image
// ---------------------------------------------------------------------
/**
 * What the viewer loads: the 1024 px copy (1600 px from older APKs), else the original when the browser can show it
 * (chooseSource "preview"); the 512 px (or 384 px) copy is the blurred placeholder while it loads (only when it is a
 * different variant). main null = no in-page image: the viewer shows a file card with View / Download original.
 */
export function viewerSources(file: CachedFile | null): { main: Source | null; placeholder: Source | null } {
  if (!file) return { main: null, placeholder: null };
  const main = chooseSource(file, "preview");
  const thumb = chooseSource(file, "thumb");
  return { main, placeholder: main && thumb && thumb.variant !== main.variant ? thumb : null };
}

/** What the image on screen is, after the reply said which bytes were served (a file without copies serves the original). */
export function servedLabel(variant: Variant | null, width?: number | null): string {
  if (variant === "w1024" || variant === "w1600") return width ? `Copy, ${width} px wide` : `${variant.slice(1)} px copy`;
  if (variant === "w384" || variant === "w512") return `${variant.slice(1)} px copy`;
  if (variant === "original") return "Original";
  return "";
}

// ---------------------------------------------------------------------
// Viewer navigation and zoom
// ---------------------------------------------------------------------
/** Previous / next index in a list of `count`, or null at the ends (no wrap: the end of a list is a real boundary). */
export function stepIndex(current: number, count: number, dir: -1 | 1): number | null {
  const n = current + dir;
  return n >= 0 && n < count ? n : null;
}

export type ViewerAction = "prev" | "next" | "toggleZoom" | "fit";

/** Keys in the viewer: ←/→ move, z / + / - zoom, 0 fit. Ignored while typing or with Ctrl / Alt / ⌘ held. */
export function viewerKeyAction(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; targetTag?: string | null; editable?: boolean }): ViewerAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const tag = (e.targetTag ?? "").toUpperCase();
  if (e.editable || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return null;
  switch (e.key) {
    case "ArrowLeft":
      return "prev";
    case "ArrowRight":
      return "next";
    case "z":
    case "Z":
    case "+":
    case "=":
      return "toggleZoom";
    case "-":
    case "0":
      return "fit";
    default:
      return null;
  }
}

/**
 * Scroll offsets that keep the point under the pointer in place when switching from "fit" to 100 %.
 * click: pointer position inside the stage; fit: the rendered image's box inside the stage; natural: image pixels.
 */
export function zoomScroll(a: {
  clickX: number;
  clickY: number;
  fit: { left: number; top: number; width: number; height: number };
  natural: { width: number; height: number };
  stage: { width: number; height: number };
}): { left: number; top: number } {
  const clamp = (v: number, max: number) => Math.round(Math.min(Math.max(v, 0), Math.max(max, 0)));
  const rx = a.fit.width > 0 ? Math.min(Math.max((a.clickX - a.fit.left) / a.fit.width, 0), 1) : 0.5;
  const ry = a.fit.height > 0 ? Math.min(Math.max((a.clickY - a.fit.top) / a.fit.height, 0), 1) : 0.5;
  return {
    left: clamp(rx * a.natural.width - a.clickX, a.natural.width - a.stage.width),
    top: clamp(ry * a.natural.height - a.clickY, a.natural.height - a.stage.height),
  };
}

// ---------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------
/** "3f2a9c1b…e04d" for a 64-hex SHA-256; anything else unchanged. */
export function shortHash(sha: string | null | undefined): string {
  if (!sha) return "";
  return /^[0-9a-f]{64}$/i.test(sha) ? `${sha.slice(0, 8)}…${sha.slice(-4)}` : sha;
}

/** Transcript paragraphs: split on blank lines, line breaks inside a paragraph kept, empty paragraphs dropped. */
export function transcriptParagraphs(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.replace(/^\n+|\s+$/g, ""))
    .filter((p) => p.trim() !== "");
}

// ---------------------------------------------------------------------
// Grouping (case evidence tab)
// ---------------------------------------------------------------------
export type ItemGroup<E> = { key: string; title: string; items: E[] };

export const UNLABELLED_GROUP = "__unlabelled";

/** Groups by primary label, alphabetical, "Not labelled" last; items keep their order inside a group. */
export function groupByPrimaryLabel<E extends Pick<EvidenceItem, "labels">>(items: readonly E[]): ItemGroup<E>[] {
  const groups = new Map<string, ItemGroup<E>>();
  for (const it of items) {
    const p = primaryLabel(it.labels);
    const key = p ? p.categoryId : UNLABELLED_GROUP;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, title: p ? p.name : "Not labelled", items: [] }));
    g.items.push(it);
  }
  return [...groups.values()].sort((a, b) => (a.key === UNLABELLED_GROUP ? 1 : b.key === UNLABELLED_GROUP ? -1 : a.title.localeCompare(b.title)));
}

export type EvidenceDetail = { kind: string; value: string; label: string | null };

const DETAIL_NAMES: Record<string, string> = {
  registration_no: "Registration no.",
  chassis_no: "Chassis no.",
  engine_no: "Engine no.",
  odometer_km: "Odometer (km)",
  stamp_datetime: "Photo date/time",
  stamp_place: "Photo place",
  stamp_gps: "GPS",
  document_no: "Document no.",
  document_date: "Document date",
  amount: "Amount",
  aadhaar_no: "Aadhaar no.",
  pan_no: "PAN",
  dl_no: "DL no.",
  phone_no: "Phone",
  handwritten_note: "Handwritten note",
};

/** Kinds shown full-width under their name (multi-line verbatim text) instead of in the value cell. */
export const LONG_DETAIL_KINDS: ReadonlySet<string> = new Set(["handwritten_note"]);

/** Tolerant read of evidence_labels.details: keeps well-formed entries (string kind and non-empty value), at most 20. */
export function parseDetails(raw: unknown): EvidenceDetail[] {
  if (!Array.isArray(raw)) return [];
  const out: EvidenceDetail[] = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const { kind, value, label } = e as Record<string, unknown>;
    if (typeof kind !== "string" || typeof value !== "string" || value.trim() === "") continue;
    out.push({ kind, value: kind === "handwritten_note" ? value.trim().slice(0, 1000) : value.trim(), label: typeof label === "string" && label.trim() !== "" ? label.trim() : null });
    if (out.length === 20) break;
  }
  return out;
}

/** Display name of a detail: the fixed name per kind, with the model's label as context ("Amount — Estimate grand total"); "other" shows its label. */
export function detailName(d: EvidenceDetail): string {
  const base = DETAIL_NAMES[d.kind];
  if (!base) return d.label ?? "Other";
  return d.label ? `${base} — ${d.label}` : base;
}

type LabelTextRow = {
  source: LabelSource;
  is_active: boolean;
  created_at: string;
  description: string | null;
  transcript?: string | null;
  transcript_en?: string | null;
  details?: unknown;
  intention_answered?: string | null;
  intention_note?: string | null;
};

/**
 * The AI description and transcript of a file. Both are stored on the first row of an LLM answer (source 'llm'); an
 * office relabel deactivates those rows, so the newest LLM row that carries either text is used whether or not it is
 * active. Without one: the description of any active label (operator / rule rows), no transcript. The English
 * translation (D75) comes only from the row of the transcript shown; the details read by the AI (D78) come from the same row as the description.
 */
export function aiTextFromLabels(
  rows: readonly LabelTextRow[] | null | undefined,
): { description: string | null; transcript: string | null; transcriptEn: string | null; details: EvidenceDetail[]; intention: FileIntention | null } {
  const intention = intentionFromLabels(rows);
  const has = (v: string | null | undefined) => typeof v === "string" && v.trim() !== "";
  const llm = (rows ?? [])
    .filter((r) => r.source === "llm" && (has(r.description) || has(r.transcript)))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  const top = llm[0];
  if (top) {
    const transcript = has(top.transcript) ? top.transcript! : null;
    return {
      description: has(top.description) ? top.description!.trim() : null,
      transcript,
      transcriptEn: transcript && has(top.transcript_en) ? top.transcript_en! : null,
      details: parseDetails(top.details),
      intention,
    };
  }
  const active = (rows ?? []).find((r) => r.is_active && has(r.description));
  return { description: active ? active.description!.trim() : null, transcript: null, transcriptEn: null, details: [], intention };
}

/** D84: what the AI said about the file and its task's intention (verdict + note travel together). */
export type FileIntention = { answered: IntentionVerdict; note: string | null };

/** The newest LLM row with a valid verdict (also after an office relabel deactivated it); null when none. */
export function intentionFromLabels(
  rows: readonly Pick<LabelTextRow, "source" | "created_at" | "intention_answered" | "intention_note">[] | null | undefined,
): FileIntention | null {
  const top = (rows ?? [])
    .filter((r) => r.source === "llm" && isIntentionVerdict(r.intention_answered))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))[0];
  if (!top) return null;
  const note = typeof top.intention_note === "string" && top.intention_note.trim() ? top.intention_note.trim() : null;
  return { answered: top.intention_answered as IntentionVerdict, note };
}

/** Supabase error for a column that does not exist yet (used to read `transcript` before its migration is applied). */
export function isMissingColumn(error: { code?: string | null; message?: string | null } | null | undefined, column: string): boolean {
  if (!error) return false;
  const msg = error.message ?? "";
  return (error.code === "42703" || error.code === "PGRST204" || /does not exist|could not find/i.test(msg)) && msg.includes(column);
}
