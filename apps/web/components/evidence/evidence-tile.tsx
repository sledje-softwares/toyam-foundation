"use client";

import { useState } from "react";
import { fileHref } from "@/lib/evidence-view-core";
import { formatRelativeDay } from "@/lib/format";
import { cutStatusLine, recordingLine } from "@/lib/recordings";
import { CAPTURE_LABELS, compiledLine, fileTypeTag, formatClipDuration, isDimmed, primaryLabel, videoLabel, type EvidenceItem } from "@/lib/evidence-item";
import { chooseSource } from "@/lib/file-cache/view-core";
import { flowSpan, isSetAside, lowMatchPercent, needsLabelCheck, stackNearDuplicates, visibleFiles, type CategoryRef, type EvidenceGroupModel, type ViewMode } from "@/lib/evidence-groups";
import { useRovingFocus } from "@/components/ui";
import { CachedImage } from "./cached-image";
import { Icon, SOURCE_ICONS, TILE_BUTTON } from "./icons";

// ---------------------------------------------------------------------
// Thumbnail
// ---------------------------------------------------------------------
/** What a thumbnail needs: the cached file (null for notes / no stored file) and enough to draw a type tag. */
export type ThumbFile = Pick<EvidenceItem, "file" | "name" | "mime" | "type" | "media" | "recording"> & { noteText?: string | null };

/** A video whose phone sent a poster frame (D74: its 512 px copy). Without one the thumbnail stays a type tag. */
export function hasVideoFrame(f: Pick<ThumbFile, "type" | "file">): boolean {
  return f.type === "video" && Boolean(f.file && chooseSource(f.file, "thumb"));
}

/**
 * Over a video's frame: a play glyph in a dark translucent circle, centred, and the clip's length bottom-right on a dark
 * pill ("1:23"; hidden when unknown). Decorative: the control around the thumbnail names the clip (videoLabel).
 * `compact` for thumbnails under ~4 rem (thread attachments, list rows).
 */
function VideoOverlay({ durationMs, compact }: { durationMs: number | null | undefined; compact: boolean }) {
  const duration = formatClipDuration(durationMs);
  return (
    <span aria-hidden="true" className="pointer-events-none absolute inset-0">
      <span className="absolute inset-0 flex items-center justify-center">
        <span className={`flex items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/25 ${compact ? "size-6" : "size-10"}`}>
          <svg viewBox="0 0 24 24" className={compact ? "ml-px size-3" : "ml-0.5 size-5"} fill="currentColor" focusable="false">
            <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />
          </svg>
        </span>
      </span>
      {duration && (
        <span
          className={`absolute rounded bg-black/70 font-medium tabular-nums leading-none text-white ${
            compact ? "right-0.5 bottom-0.5 px-1 py-0.5 text-[10px]" : "right-1.5 bottom-1.5 px-1.5 py-1 text-[11px]"
          }`}
        >
          {duration}
        </span>
      )}
    </span>
  );
}

/**
 * The file's 512 px copy (384 px from older APKs; cover), else a type tag ("PDF", "MP4") or the note's text. A video with a
 * poster frame (D74) shows the frame with a play glyph and its length (VideoOverlay); without one, the type tag as before.
 * Purely visual and decorative (alt=""): wrap it in a button / link that names the file (for a video, add videoLabel:
 * "Video, 1 min 23 s"). Usable on its own, e.g. 64 px attachments in the thread:
 *
 *   <button onClick={open} aria-label={`View ${name}`}><EvidenceThumb file={f} className="size-16 rounded-md" compact /></button>
 */
export function EvidenceThumb({
  file: f,
  className = "size-16 rounded-md",
  fit = "cover",
  compact = false,
}: {
  file: ThumbFile;
  className?: string;
  fit?: "cover" | "contain";
  /** Small thumbnail (under ~4 rem): a smaller play glyph and duration pill. */
  compact?: boolean;
}) {
  const tag = fileTypeTag(f.mime, f.type, f.name);
  const fallback = (
    <span aria-hidden="true" className="flex flex-col items-center gap-0.5 text-text-muted">
      <Icon name={f.type === "note" ? "text" : "file"} className="size-6" />
      <span className="text-[10px] font-semibold tracking-wide">{tag}</span>
    </span>
  );
  const frame = hasVideoFrame(f);
  // D86: a recording without a picture (audio, or video before its poster frame): a glyph and its length.
  const pictureless = Boolean(f.recording) && !frame;
  return (
    <span className={`relative flex items-center justify-center overflow-hidden ${frame ? "bg-slate-800" : "bg-slate-100"} ${className}`}>
      {pictureless ? (
        <span aria-hidden="true" className="flex flex-col items-center gap-1 text-text-muted">
          {f.type === "audio" ? (
            <Icon name="mic" className={compact ? "size-5" : "size-8"} />
          ) : (
            <svg viewBox="0 0 24 24" className={compact ? "size-5" : "size-8"} fill="currentColor" focusable="false">
              <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />
            </svg>
          )}
          {formatClipDuration(f.media?.durationMs) && <span className={`font-medium tabular-nums text-slate-700 ${compact ? "text-[10px]" : "text-xs"}`}>{formatClipDuration(f.media?.durationMs)}</span>}
        </span>
      ) : f.type === "note" && f.noteText ? (
        <span aria-hidden="true" className="line-clamp-4 p-2 text-left text-xs italic leading-snug text-text-muted">
          “{f.noteText}”
        </span>
      ) : f.file ? (
        // A video's frame loads over a dark ground (no type tag behind the play glyph while it loads).
        <CachedImage file={f.file} purpose="thumb" alt="" placeholder={frame ? null : fallback} className={`size-full ${fit === "cover" ? "object-cover" : "object-contain"}`} />
      ) : (
        fallback
      )}
      {frame && <VideoOverlay durationMs={f.media?.durationMs} compact={compact} />}
    </span>
  );
}

// ---------------------------------------------------------------------
// Tile
// ---------------------------------------------------------------------
type Chip = { key: string; text: string; tone: "danger" | "warning" | "info" | "neutral"; title?: string };

const CHIP_TONE: Record<Chip["tone"], string> = {
  danger: "bg-danger-soft text-danger ring-red-200",
  warning: "bg-warning-soft text-warning ring-amber-300",
  info: "bg-primary-soft text-blue-900 ring-blue-200",
  neutral: "bg-surface text-slate-700 ring-slate-200",
};

/**
 * Exceptions only (normal files show none): flagged, label to check, low section match, labelling, staff only.
 * `showMatch: false` drops the low-match chip (the report panel shows it only inside the section's own categories:
 * "Other matches" already says its files are weaker matches).
 */
export function tileChips(f: EvidenceItem, opts: { inSetAsideGroup?: boolean; showMatch?: boolean } = {}): Chip[] {
  const out: Chip[] = [];
  if (f.locationCheck?.mocked) out.push({ key: "mocked", text: "Fake location", tone: "danger", title: "The phone reported a fake-GPS (mock location) app" });
  if (f.locationCheck?.networkFar) out.push({ key: "netfar", text: "Network far", tone: "warning", title: "The phone's network location was far from the photo's location" });
  if (f.flagged) out.push({ key: "flag", text: "Flagged", tone: "danger", title: f.flagReason ?? undefined });
  if (!opts.inSetAsideGroup && f.withdrawn) out.push({ key: "withdrawn", text: "Withdrawn", tone: "neutral" });
  if (!opts.inSetAsideGroup && f.relevance === "not_relevant") out.push({ key: "nr", text: "Not relevant", tone: "neutral" });
  if (needsLabelCheck(f)) {
    const p = primaryLabel(f.labels);
    out.push({ key: "check", text: "Check label", tone: "warning", title: p?.confidence != null ? `Labeller ${Math.round(p.confidence * 100)}% sure` : undefined });
  }
  const low = opts.showMatch === false ? null : lowMatchPercent(f.matchScore);
  if (low !== null) out.push({ key: "match", text: `${low}% match`, tone: "warning", title: "Low match to this section's fields" });
  if (f.labels.length === 0 && (f.processing === "pending" || f.processing === "processing")) out.push({ key: "labelling", text: "Labelling…", tone: "info" });
  if (f.labels.length === 0 && f.processing === "failed") out.push({ key: "failed", text: "Labelling failed", tone: "danger" });
  const cut = cutStatusLine(f.recording);
  if (cut) out.push({ key: "cut", text: f.recording?.cutting === "failed" ? "Cutting failed" : "Cutting…", tone: f.recording?.cutting === "failed" ? "danger" : "info", title: cut });
  if (f.staffOnly) out.push({ key: "staff", text: "Staff only", tone: "neutral" });
  if (f.needsDetail) out.push({ key: "detail", text: "Needs detail", tone: "warning" });
  return out;
}

function Chips({ chips, className = "" }: { chips: Chip[]; className?: string }) {
  if (!chips.length) return null;
  return (
    <span className={`flex flex-wrap gap-1 ${className}`}>
      {chips.map((c) => (
        <span key={c.key} title={c.title} className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium leading-none ring-1 ring-inset ${CHIP_TONE[c.tone]}`}>
          {c.text}
        </span>
      ))}
    </span>
  );
}

function SourceDate({ f }: { f: EvidenceItem }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-xs text-text-muted" title={`${CAPTURE_LABELS[f.source]} · received ${formatRelativeDay(f.server_received_at)}`}>
      <Icon name={SOURCE_ICONS[f.source] ?? "file"} className="size-3.5" />
      <span className="sr-only">{CAPTURE_LABELS[f.source]}, received </span>
      <span className="truncate tabular-nums">{formatRelativeDay(f.server_received_at)}</span>
    </span>
  );
}

function CommentCount({ n }: { n: number }) {
  if (!n) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 text-xs tabular-nums text-primary" title={`${n} operator ${n === 1 ? "comment" : "comments"}`}>
      <Icon name="comment" className="size-3.5" />
      {n}
      <span className="sr-only"> operator {n === 1 ? "comment" : "comments"}</span>
    </span>
  );
}

/** Open the original in a new tab, and (optionally) download it. Notes have no file. */
function FileButtons({ f, download }: { f: EvidenceItem; download: boolean }) {
  if (f.type === "note" || f.recording) return null;
  return (
    <>
      <a href={fileHref("evidence", f.id)} target="_blank" rel="noopener noreferrer" className={TILE_BUTTON} title="Open original in a new tab" aria-label={`Open original of ${f.name} in a new tab`}>
        <Icon name="external" />
      </a>
      {download && (
        <a href={fileHref("evidence", f.id, { download: true })} className={TILE_BUTTON} title="Download original" aria-label={`Download original of ${f.name}`}>
          <Icon name="download" />
        </a>
      )}
    </>
  );
}

export type TileSize = "md" | "sm";

/**
 * One file, thumbnail first. Visible: image, file name (and the label when `showLabel`), exception chips. On hover /
 * keyboard focus a bar slides over the image's foot: source + date and the actions (relevance, change label, open,
 * download). Touch screens get no hover bar: a tap opens the viewer, which has every action.
 * `stack`: number of near-duplicates behind this tile; the "+n" button expands them in place.
 */
export function EvidenceTile({
  item: f,
  onOpen,
  layout = "grid",
  size = "md",
  showLabel = false,
  inSetAsideGroup = false,
  showMatch = true,
  stack = 0,
  stackOpen = false,
  onToggleStack,
  actions,
}: {
  item: EvidenceItem;
  onOpen: () => void;
  layout?: ViewMode;
  size?: TileSize;
  showLabel?: boolean;
  /** Inside the "Not relevant" / "Withdrawn" group the group says it: no chip. */
  inSetAsideGroup?: boolean;
  /** Show a low section match as a chip (only inside the section's own category groups). */
  showMatch?: boolean;
  stack?: number;
  stackOpen?: boolean;
  onToggleStack?: () => void;
  /** Relevance / change-label buttons (only when the user may change them). */
  actions?: React.ReactNode;
}) {
  const label = primaryLabel(f.labels);
  const chips = tileChips(f, { inSetAsideGroup, showMatch });
  const video = videoLabel(f);
  const dim = isDimmed(f) && !inSetAsideGroup;
  const openBtn = (
    <button
      type="button"
      data-roving-target
      onClick={onOpen}
      aria-haspopup="dialog"
      className="absolute inset-0 z-0 rounded-md focus-visible:outline-offset-[-2px]"
      aria-label={`View ${f.name}${video ? `, ${video.toLowerCase()}` : ""}${recordingLine(f) ? `, ${recordingLine(f)}` : ""}${f.recording && formatClipDuration(f.media?.durationMs) ? `, ${formatClipDuration(f.media?.durationMs)}` : ""}${label ? `, ${label.name}` : ""}${stack ? `, ${stack} similar ${stack === 1 ? "file" : "files"}` : ""}`}
    />
  );
  const stackBtn =
    stack > 0 && onToggleStack ? (
      <button
        type="button"
        onClick={onToggleStack}
        aria-expanded={stackOpen}
        title={stackOpen ? "Hide the similar files" : `${stack} more with the same name`}
        className="relative z-10 inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-slate-900/80 px-1.5 text-[11px] font-semibold tabular-nums text-white hover:bg-slate-900"
      >
        {stackOpen ? "−" : `+${stack}`}
        <span className="sr-only">{stackOpen ? " hide similar files" : ` similar ${stack === 1 ? "file" : "files"}, show`}</span>
      </button>
    ) : null;
  const frame = `group relative rounded-md border bg-surface transition-[box-shadow,border-color] duration-[var(--motion-base)] hover:border-primary/40 hover:shadow-sm focus-within:border-primary/50 ${
    f.flagged ? "border-danger/50" : "border-border"
  } ${dim ? "opacity-70 hover:opacity-100 focus-within:opacity-100" : ""}`;

  if (layout === "list") {
    return (
      <article className={`${frame} flex min-h-14 items-center gap-3 px-2 py-1.5`}>
        {openBtn}
        <EvidenceThumb file={f} className="pointer-events-none size-11 shrink-0 rounded" compact />
        <span className="pointer-events-none flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm" title={f.name}>
              {f.name}
            </span>
            <Chips chips={chips} className="shrink-0" />
          </span>
          <span className="flex min-w-0 items-center gap-3">
            {showLabel && label && <span className="truncate text-xs font-medium text-slate-700">{label.name}</span>}
            <SourceDate f={f} />
            {compiledLine(f) && <span className="truncate text-xs text-text-muted">{compiledLine(f)}</span>}
            {recordingLine(f) && <span className="truncate text-xs text-text-muted">{recordingLine(f)}</span>}
            <CommentCount n={f.comments.length} />
          </span>
        </span>
        {stackBtn}
        <span className="relative z-10 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-[var(--motion-fast)] group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:hidden">
          {actions}
          <FileButtons f={f} download />
        </span>
      </article>
    );
  }

  const sm = size === "sm";
  return (
    <article className={`${frame} flex flex-col overflow-hidden`}>
      {openBtn}
      <span className="pointer-events-none relative block">
        <EvidenceThumb file={f} className="aspect-[4/3] w-full" />
        {chips.length > 0 && <Chips chips={chips} className="absolute top-1.5 left-1.5 right-9" />}
        {/* Hover / focus bar: source + date and the actions. */}
        <span className="pointer-events-auto absolute inset-x-0 bottom-0 z-10 flex items-center justify-between gap-1 border-t border-border bg-surface/95 px-1 py-0.5 opacity-0 backdrop-blur-sm transition-opacity duration-[var(--motion-fast)] group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:hidden">
          {!sm && (
            <span className="min-w-0 pl-1">
              <SourceDate f={f} />
            </span>
          )}
          <span className={`flex shrink-0 items-center ${sm ? "w-full justify-between" : ""}`}>
            {actions}
            <FileButtons f={f} download={!sm} />
          </span>
        </span>
      </span>
      {stackBtn && <span className="absolute top-1.5 right-1.5 z-10">{stackBtn}</span>}
      <span className={`pointer-events-none flex min-w-0 flex-col ${sm ? "px-1.5 py-1" : "px-2 py-1.5"}`}>
        {showLabel && <span className="truncate text-xs font-medium text-slate-700">{label ? label.name : f.type === "note" ? "Note" : "Not labelled"}</span>}
        <span className="flex min-w-0 items-center justify-between gap-1">
          <span className="truncate text-xs text-text-muted" title={f.name}>
            {f.name}
          </span>
          <CommentCount n={f.comments.length} />
        </span>
        {compiledLine(f) && <span className="truncate text-xs text-text-muted">{compiledLine(f)}</span>}
        {recordingLine(f) && (
          <span className="truncate text-xs text-text-muted" title={f.recording?.line ?? undefined}>
            {recordingLine(f)}
          </span>
        )}
      </span>
    </article>
  );
}

// ---------------------------------------------------------------------
// Group
// ---------------------------------------------------------------------
const GRID: Record<TileSize, string> = {
  md: "grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2 lg:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] lg:gap-3",
  sm: "grid grid-cols-3 gap-2",
};

function GroupHeader({ title, count, as: H = "h3", size }: { title: string; count: number; as?: "h2" | "h3"; size: TileSize }) {
  return (
    <H className={`${size === "sm" ? "text-xs" : "text-sm"} font-semibold text-text`}>
      {title}{" "}
      {/* Inline, so a long title in a narrow group wraps as text and the count stays at its end. */}
      <span className="whitespace-nowrap font-normal tabular-nums text-text-muted">
        <span aria-hidden="true">· </span>
        {count}
        <span className="sr-only"> {count === 1 ? "file" : "files"}</span>
      </span>
    </H>
  );
}

type TileRow = { f: EvidenceItem; stack: number; open: boolean; toggle: () => void };

/** The group's tiles with near-duplicates stacked (only inside a category: same label, same picture by name). */
function useStackedRows(group: EvidenceGroupModel<EvidenceItem>) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const stacks = group.kind === "category" ? stackNearDuplicates(group.items) : group.items.map((f) => ({ key: f.id, lead: f, rest: [] as EvidenceItem[] }));
  const rows: TileRow[] = stacks.flatMap((s) => {
    const open = expanded.has(s.key);
    const toggle = () =>
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(s.key)) next.delete(s.key);
        else next.add(s.key);
        return next;
      });
    return [s.lead, ...(open ? s.rest : [])].map((f, i) => ({ f, stack: i === 0 ? s.rest.length : 0, open, toggle }));
  });
  // The viewer walks every file of the group (stacked ones too), in the order shown with stacks opened.
  const walk = visibleFiles(stacks, new Set(stacks.map((s) => s.key)));
  return { rows, walk };
}

function Tiles({
  group,
  rows,
  walk,
  layout,
  size,
  className,
  onOpen,
  renderActions,
}: {
  group: EvidenceGroupModel<EvidenceItem>;
  rows: TileRow[];
  walk: EvidenceItem[];
  layout: ViewMode;
  size: TileSize;
  className: string;
  onOpen: (list: EvidenceItem[], id: string) => void;
  renderActions?: (f: EvidenceItem) => React.ReactNode;
}) {
  const { ref, onKeyDown } = useRovingFocus<HTMLUListElement>({ orientation: layout === "grid" ? "both" : "vertical" });
  // A group of set-aside files only (folded group, or the "Not relevant" view) says it once: no chip per tile.
  const setAside = group.kind === "not_relevant" || group.kind === "withdrawn" || group.items.every(isSetAside);
  return (
    <ul ref={ref} onKeyDown={onKeyDown} className={className}>
      {rows.map(({ f, stack, open, toggle }) => (
        <li key={f.id} data-roving-item className="flex [&>article]:w-full">
          <EvidenceTile
            item={f}
            layout={layout}
            size={size}
            showLabel={group.showLabels}
            inSetAsideGroup={setAside}
            showMatch={group.kind === "category"}
            stack={stack}
            stackOpen={open}
            onToggleStack={toggle}
            onOpen={() => onOpen(walk, f.id)}
            actions={renderActions?.(f)}
          />
        </li>
      ))}
    </ul>
  );
}

/**
 * A group of tiles under "Vehicle photo · 15". Folded groups (not relevant, withdrawn, other matches) start closed
 * behind a disclosure. `onOpen(list, id)` opens the viewer on `id`, walking `list` (this group's files).
 * `flow`: the group is an item of the Evidence tab's FLOW_GRID (grid view): it spans as many columns as it shows
 * tiles (flowSpan) and its tiles sit on the board's columns (subgrid); folded groups take the full row.
 */
export function EvidenceGroup({
  group,
  layout = "grid",
  size = "md",
  headingLevel = "h3",
  flow = false,
  onOpen,
  renderActions,
}: {
  group: EvidenceGroupModel<EvidenceItem>;
  layout?: ViewMode;
  size?: TileSize;
  headingLevel?: "h2" | "h3";
  flow?: boolean;
  onOpen: (list: EvidenceItem[], id: string) => void;
  renderActions?: (f: EvidenceItem) => React.ReactNode;
}) {
  const { rows, walk } = useStackedRows(group);
  const flowing = flow && layout === "grid";
  const tiles = (className: string) => (
    <Tiles group={group} rows={rows} walk={walk} layout={layout} size={size} className={className} onOpen={onOpen} renderActions={renderActions} />
  );
  const listClass = layout === "grid" ? GRID[size] : "space-y-1.5";
  if (group.folded) {
    return (
      <details className={`details-animated group/fold ${flow ? "col-span-full pb-6" : ""}`}>
        <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 text-text-muted [&::-webkit-details-marker]:hidden">
          <Icon name="right" className="size-3.5 transition-transform group-open/fold:rotate-90" />
          <GroupHeader title={group.title} count={group.items.length} as={headingLevel} size={size} />
        </summary>
        <div className="mt-2">{tiles(listClass)}</div>
      </details>
    );
  }
  const label = `${group.title}, ${group.items.length} ${group.items.length === 1 ? "file" : "files"}`;
  if (flowing) {
    return (
      // Two board rows (heading, tiles) through subgrid: headings of one row share a height, so tiles side by side
      // start on the same line even when a long heading wraps in a narrow group.
      <section aria-label={label} className={`row-span-2 grid grid-cols-subgrid grid-rows-subgrid ${flowSpan(rows.length)}`}>
        <div className="col-span-full self-end pb-2">
          <GroupHeader title={group.title} count={group.items.length} as={headingLevel} size={size} />
        </div>
        {tiles("col-span-full grid grid-cols-subgrid content-start gap-y-2 pb-6 lg:gap-y-3")}
      </section>
    );
  }
  return (
    <section aria-label={label} className={`space-y-2 ${flow ? "col-span-full pb-6" : ""}`}>
      <GroupHeader title={group.title} count={group.items.length} as={headingLevel} size={size} />
      {tiles(listClass)}
    </section>
  );
}

/**
 * Categories with no file yet. `tone="required"` (checklist): amber, "none yet". `tone="quiet"` (section category in
 * the report panel): muted. With `onAdd` a slot is a button that adds files to that category (D92).
 */
export function MissingSlots({
  categories,
  tone = "required",
  size = "md",
  onAdd,
}: {
  categories: CategoryRef[];
  tone?: "required" | "quiet";
  size?: TileSize;
  onAdd?: (categoryId: string) => void;
}) {
  if (!categories.length) return null;
  const req = tone === "required";
  const slot = `inline-flex items-center gap-1.5 rounded-md border border-dashed px-2.5 py-1 text-xs ${
    req ? "border-amber-400 bg-warning-soft text-warning" : "border-slate-300 text-text-muted"
  }`;
  return (
    <section aria-label={req ? "Required, no file yet" : "No file yet"}>
      <ul className={`flex flex-wrap ${size === "sm" ? "gap-1.5" : "gap-2"}`}>
        {categories.map((c) => {
          const text = (
            <>
              {req && <span aria-hidden="true" className="font-bold">!</span>}
              <span className="font-medium">{c.name}</span>
              <span aria-hidden="true">—</span>
              <span>none yet</span>
            </>
          );
          return (
            <li key={c.id} className="inline-flex">
              {onAdd ? (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  title={`Add files: ${c.name}`}
                  onClick={() => onAdd(c.id)}
                  className={`${slot} min-h-11 transition-colors duration-[var(--motion-fast)] hover:border-solid sm:min-h-9`}
                >
                  {text}
                  <Icon name="upload" className="size-3.5" />
                </button>
              ) : (
                <span className={`${slot} min-h-9`}>{text}</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
