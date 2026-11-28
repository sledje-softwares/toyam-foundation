"use client";

import { fileHref } from "@/lib/evidence-view-core";
import { formatRelativeDay } from "@/lib/format";
import {
  CAPTURE_LABELS,
  cardStates,
  confidenceLevel,
  fileTypeTag,
  isDimmed,
  isPersonLabel,
  itemDescription,
  labelPercent,
  sortLabels,
  type EvidenceItem,
  type EvidenceLabel,
} from "@/lib/evidence-item";
import { Badge } from "@/components/ui";
import { CachedImage } from "./cached-image";
import { Icon, ICON_BUTTON, SOURCE_ICONS } from "./icons";

const METER: Record<ReturnType<typeof confidenceLevel>, string> = {
  high: "bg-success",
  medium: "bg-primary",
  low: "bg-warning",
};

/** A thin bar + muted percent; the number is the information, the bar a glance cue. */
export function ConfidenceMeter({ value, className = "" }: { value: number; className?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`} title={`Labeller confidence ${pct}%`}>
      <span aria-hidden="true" className="h-1.5 w-8 overflow-hidden rounded-full bg-slate-200">
        <span className={`block h-full rounded-full ${METER[confidenceLevel(value)]}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="text-xs tabular-nums text-text-muted">
        {pct}%<span className="sr-only"> confidence</span>
      </span>
    </span>
  );
}

/** Primary label as a title-sized chip: AI labels blue with a confidence meter, a person's label green with a tick. */
export function PrimaryLabel({ label, size = "md" }: { label: EvidenceLabel; size?: "md" | "lg" }) {
  const person = isPersonLabel(label.source);
  const pct = labelPercent(label);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span
        className={`inline-flex min-w-0 items-center gap-1 rounded-md px-2 py-0.5 font-semibold ${size === "lg" ? "text-base" : "text-sm"} ${
          person ? "bg-success-soft text-success" : "bg-primary-soft text-blue-900"
        }`}
      >
        {person ? <Icon name="check" className="size-3.5" /> : <Icon name="sparkle" className="size-3.5 opacity-70" />}
        <span className="truncate">{label.name}</span>
        <span className="sr-only">{person ? " (set by a person)" : " (AI label)"}</span>
      </span>
      {pct !== null && <ConfidenceMeter value={pct / 100} />}
    </span>
  );
}

function SecondaryLabels({ labels }: { labels: EvidenceLabel[] }) {
  if (labels.length === 0) return null;
  return (
    <p className="truncate text-xs text-text-muted" title={labels.map((l) => l.name).join(", ")}>
      <span className="sr-only">Other labels: </span>
      <span aria-hidden="true">Also </span>
      {labels.map((l, i) => {
        const pct = labelPercent(l);
        return (
          <span key={l.categoryId}>
            {i > 0 && " · "}
            {l.name}
            {pct !== null && <span className="tabular-nums opacity-80"> {pct}%</span>}
          </span>
        );
      })}
    </p>
  );
}

function Thumb({ f, className, fit = "cover" }: { f: EvidenceItem; className: string; fit?: "cover" | "contain" }) {
  const tag = fileTypeTag(f.mime, f.type, f.name);
  const fallback = (
    <span aria-hidden="true" className="flex flex-col items-center gap-1 text-text-muted">
      <Icon name={f.type === "note" ? "text" : "file"} className="size-7" />
      <span className="text-[10px] font-semibold tracking-wide">{tag}</span>
    </span>
  );
  return (
    <span className={`relative flex items-center justify-center overflow-hidden bg-slate-100 ${className}`}>
      {f.type === "note" && f.noteText ? (
        <span aria-hidden="true" className="line-clamp-5 p-3 text-left text-xs italic leading-snug text-text-muted">
          “{f.noteText}”
        </span>
      ) : f.file ? (
        <CachedImage
          file={f.file}
          purpose="thumb"
          alt=""
          placeholder={fallback}
          className={`size-full ${fit === "cover" ? "object-cover" : "object-contain"} transition-transform duration-[var(--motion-slow)] group-hover:scale-[1.03]`}
        />
      ) : (
        fallback
      )}
    </span>
  );
}

function Meta({ f }: { f: EvidenceItem }) {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-text-muted">
      <span className="inline-flex items-center gap-1" title={CAPTURE_LABELS[f.source]}>
        <Icon name={SOURCE_ICONS[f.source] ?? "file"} className="size-3.5" />
        {CAPTURE_LABELS[f.source]}
      </span>
      <span className="inline-flex items-center gap-1 tabular-nums">
        <Icon name="clock" className="size-3.5" />
        <span className="sr-only">Received </span>
        {formatRelativeDay(f.server_received_at)}
      </span>
      {f.matchScore !== null && (
        <span
          className="inline-flex items-center gap-1 tabular-nums"
          title={f.matchFrom === "category" ? "Matched from the file's label through the template's category → field map" : "Matched by the labelling model for this file"}
        >
          <Icon name="target" className="size-3.5" />
          {Math.round(f.matchScore * 100)}% match{f.matchFrom === "category" ? " (label)" : ""}
        </span>
      )}
      {f.comments.length > 0 && (
        <span className="inline-flex items-center gap-1 tabular-nums text-primary" title="Operator comments">
          <Icon name="comment" className="size-3.5" />
          {f.comments.length}
          <span className="sr-only"> operator {f.comments.length === 1 ? "comment" : "comments"}</span>
        </span>
      )}
    </p>
  );
}

/** Open original (new tab) and Download, as icon links; notes have no file. */
export function FileLinks({ f, download = false }: { f: EvidenceItem; download?: boolean }) {
  if (f.type === "note") return null;
  return (
    <>
      <a href={fileHref("evidence", f.id)} target="_blank" rel="noopener noreferrer" className={ICON_BUTTON} title="Open original in a new tab" aria-label={`Open original of ${f.name} in a new tab`}>
        <Icon name="external" />
      </a>
      {download && (
        <a href={fileHref("evidence", f.id, { download: true })} className={ICON_BUTTON} title="Download original" aria-label={`Download original of ${f.name}`}>
          <Icon name="download" />
        </a>
      )}
    </>
  );
}

/**
 * One evidence file as a card. The whole card opens the viewer (a stretched button, also the roving-focus target);
 * the toolbar buttons sit above it. `list`: compact row for the narrow report panel; `grid`: image-first tile.
 */
export function EvidenceCard({
  item: f,
  layout,
  onOpen,
  toolbar,
}: {
  item: EvidenceItem;
  layout: "list" | "grid";
  onOpen: () => void;
  /** Extra icon buttons (relevance, change label) before the file links. */
  toolbar?: React.ReactNode;
}) {
  const sorted = sortLabels(f.labels);
  const primary = sorted[0] ?? null;
  const states = cardStates(f);
  const description = itemDescription(f);
  const dim = isDimmed(f);

  const open = (
    <button
      type="button"
      data-roving-target
      onClick={onOpen}
      aria-haspopup="dialog"
      className="absolute inset-0 z-0 rounded-lg focus-visible:outline-offset-0"
      aria-label={`View ${f.name}${primary ? `, ${primary.name}` : ""}`}
    />
  );

  const labelsBlock = primary ? (
    <div className="min-w-0 space-y-0.5">
      <PrimaryLabel label={primary} />
      <SecondaryLabels labels={sorted.slice(1)} />
    </div>
  ) : (
    <p className="text-sm font-medium text-text-muted">{f.type === "note" ? "Note" : "Not labelled yet"}</p>
  );

  const stateBadges = states.length > 0 && (
    <span className="flex flex-wrap gap-1">
      {states.map((s) => (
        <span key={s.key} title={s.title}>
          <Badge tone={s.tone}>{s.label}</Badge>
        </span>
      ))}
    </span>
  );

  const desc = description && (
    <p className="line-clamp-2 border-l-2 border-border pl-2 text-xs italic leading-snug text-text-muted" title={description}>
      “{description}”
    </p>
  );

  const actions = (
    <span className="flex items-center gap-0.5">
      {toolbar}
      <FileLinks f={f} download={layout === "grid"} />
    </span>
  );

  const frame = `group relative rounded-lg border bg-surface shadow-sm transition-[box-shadow,border-color] duration-[var(--motion-base)] hover:border-primary/40 hover:shadow-md focus-within:border-primary/50 ${
    f.flagged ? "border-danger/50" : "border-border"
  } ${dim ? "opacity-70 hover:opacity-100" : ""}`;

  if (layout === "list") {
    return (
      <article className={`${frame} flex gap-3 p-2`}>
        {open}
        <Thumb f={f} className="pointer-events-none size-24 shrink-0 rounded-md" />
        <div className="pointer-events-none flex min-w-0 flex-1 flex-col gap-1">
          {stateBadges}
          {labelsBlock}
          {desc}
          <Meta f={f} />
          <div className="mt-auto flex items-center justify-between gap-1">
            <span className="truncate text-xs text-text-muted" title={f.name}>
              {f.name}
            </span>
            <span className="pointer-events-auto">{actions}</span>
          </div>
        </div>
      </article>
    );
  }

  return (
    <article className={`${frame} flex flex-col overflow-hidden`}>
      {open}
      <span className="pointer-events-none relative block">
        <Thumb f={f} className="aspect-[4/3] w-full" />
        {states.length > 0 && <span className="absolute left-2 top-2 right-2">{stateBadges}</span>}
      </span>
      <div className="pointer-events-none flex flex-1 flex-col gap-1.5 p-3">
        {labelsBlock}
        {desc}
        <Meta f={f} />
        <div className="mt-auto flex items-center justify-between gap-1 border-t border-border pt-1.5">
          <span className="truncate text-xs text-text-muted" title={f.name}>
            {f.name}
          </span>
          <span className="pointer-events-auto">{actions}</span>
        </div>
      </div>
    </article>
  );
}
