"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { fileHref } from "@/lib/evidence-view-core";
import { fileSize } from "@/lib/cases";
import { formatDmyHm } from "@/lib/format";
import type { Variant } from "@/lib/evidence-view-core";
import {
  CAPTURE_LABELS,
  compiledLine,
  cardStates,
  detailName,
  LONG_DETAIL_KINDS,
  fileTypeTag,
  formatClipDuration,
  labelOrigin,
  labelPercent,
  servedLabel,
  shortHash,
  sortLabels,
  stepIndex,
  transcriptParagraphs,
  viewerKeyAction,
  viewerSources,
  zoomScroll,
  type EvidenceDetail,
  type EvidenceItem,
} from "@/lib/evidence-item";
import { Badge, buttonClass, ModalDialog } from "@/components/ui";
import { LOW_CONFIDENCE } from "@/lib/evidence-groups";
import { CachedImage } from "./cached-image";
import { Icon, SOURCE_ICONS } from "./icons";
import { LocationLine } from "./location-line";
import { LocationCheckBlock } from "./location-check-block";
import { OcrText } from "./ocr-text";
import { OperatorComments } from "./operator-comments";
import { IntentionAnswer } from "./intention-answer";
import { RecordingNotes, RecordingPlayer, VideoClipPlayer } from "./recording-player";

const NAV_BTN =
  "inline-flex size-11 items-center justify-center rounded-md text-text-muted hover:bg-slate-100 hover:text-text disabled:cursor-not-allowed disabled:opacity-40 sm:size-9";

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="inline-flex min-h-11 items-center gap-1 rounded px-2 text-xs font-medium text-primary hover:bg-primary-soft sm:min-h-7"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          setCopied(false);
        }
      }}
    >
      <Icon name={copied ? "check" : "copy"} className="size-3.5" />
      {copied ? "Copied" : label}
      <span role="status" className="sr-only">
        {copied ? `${label}: copied` : ""}
      </span>
    </button>
  );
}

type Ready = { variant: Variant; naturalWidth: number; naturalHeight: number };

/**
 * The image area: the 1024 px copy (1600 px from older APKs, or an inline-safe original) over a blurred 512 px
 * placeholder. Click (or z / +) toggles fit ⇄ 100 %; at 100 % drag or scroll to pan, and the point clicked stays under the pointer.
 */
function Stage({ f, zoomed, setZoomed, onReady, ready }: { f: EvidenceItem; zoomed: boolean; setZoomed: (z: boolean) => void; onReady: (r: Ready) => void; ready: Ready | null }) {
  const stage = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const pendingScroll = useRef<{ left: number; top: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const { main, placeholder } = viewerSources(f.file);

  useLayoutEffect(() => {
    const s = stage.current;
    const want = pendingScroll.current;
    if (!s || !zoomed || !want) return;
    pendingScroll.current = null;
    s.scrollTo({ left: want.left, top: want.top });
  }, [zoomed]);

  if (f.type === "note" || !main) {
    const tag = fileTypeTag(f.mime, f.type, f.name);
    return (
      <div className="flex h-full min-h-56 flex-col items-center justify-center gap-3 bg-slate-100 p-6 text-center">
        {f.type === "note" && f.noteText ? (
          <blockquote className="max-w-prose whitespace-pre-wrap text-left text-base italic text-text">“{f.noteText}”</blockquote>
        ) : (
          <>
            <span className="flex size-20 flex-col items-center justify-center gap-1 rounded-xl border border-border bg-surface text-text-muted shadow-sm">
              <Icon name="file" className="size-8" />
              <span className="text-xs font-semibold">{tag}</span>
            </span>
            <p className="max-w-sm break-words text-sm font-medium">{f.name}</p>
            <p className="text-xs text-text-muted">{[f.mime, fileSize(f.size ?? f.file?.original.size)].filter(Boolean).join(" · ")}</p>
            <p className="max-w-sm text-xs text-text-muted">There is no in-page preview for this type. View or download the original.</p>
          </>
        )}
      </div>
    );
  }

  const zoomAt = (clientX: number, clientY: number) => {
    const s = stage.current;
    const i = img.current;
    if (!s || !i || !ready) return setZoomed(!zoomed);
    if (zoomed) return setZoomed(false);
    const sr = s.getBoundingClientRect();
    const ir = i.getBoundingClientRect();
    pendingScroll.current = zoomScroll({
      clickX: clientX - sr.left,
      clickY: clientY - sr.top,
      fit: { left: ir.left - sr.left, top: ir.top - sr.top, width: ir.width, height: ir.height },
      natural: { width: ready.naturalWidth, height: ready.naturalHeight },
      stage: { width: sr.width, height: sr.height },
    });
    setZoomed(true);
  };

  return (
    <div className="relative h-full min-h-0 bg-slate-950">
      <div
        ref={stage}
        className={`h-full w-full ${zoomed ? "cursor-grab overflow-auto active:cursor-grabbing" : "cursor-zoom-in overflow-hidden"} select-none`}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const s = stage.current!;
          drag.current = { x: e.clientX, y: e.clientY, left: s.scrollLeft, top: s.scrollTop, moved: false };
          s.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
          if (zoomed && d.moved) {
            stage.current!.scrollLeft = d.left - dx;
            stage.current!.scrollTop = d.top - dy;
          }
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (d && !d.moved) zoomAt(e.clientX, e.clientY);
        }}
        onPointerCancel={() => (drag.current = null)}
      >
        {placeholder && !ready && !failed && f.file && (
          <span aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
            <CachedImage file={f.file} purpose="thumb" alt="" lazy={false} placeholder={null} className="size-full scale-105 object-contain opacity-70 blur-lg" />
          </span>
        )}
        {f.file && (
          <CachedImage
            file={f.file}
            purpose="preview"
            alt={f.name}
            lazy={false}
            imgRef={img}
            onReady={onReady}
            onError={() => setFailed(true)}
            wrapperClassName={zoomed ? "relative flex min-h-full min-w-full w-max" : "relative flex size-full items-center justify-center p-2"}
            className={zoomed ? "m-auto max-w-none" : "max-h-full max-w-full object-contain"}
            placeholder={
              placeholder ? null : (
                <span role="status" className="text-sm text-slate-300">
                  Loading…
                </span>
              )
            }
          />
        )}
      </div>
      <div className="pointer-events-none absolute inset-x-2 bottom-2 flex items-end justify-between gap-2">
        <span className="rounded bg-black/60 px-2 py-1 text-xs text-slate-100">
          {ready ? servedLabel(ready.variant, ready.variant === "original" ? null : ready.naturalWidth) : failed ? "Not shown here: try View original" : "Loading…"}
        </span>
        <button
          type="button"
          disabled={!ready}
          onClick={() => {
            const s = stage.current;
            if (!s) return;
            const r = s.getBoundingClientRect();
            zoomAt(r.left + r.width / 2, r.top + r.height / 2);
          }}
          className="pointer-events-auto inline-flex h-11 items-center gap-1.5 rounded-md bg-black/60 px-3 text-xs font-medium text-white hover:bg-black/80 disabled:opacity-50 sm:h-8"
          aria-pressed={zoomed}
          title="Click the image or press Z to toggle"
        >
          <Icon name={zoomed ? "zoomOut" : "zoomIn"} />
          {zoomed ? "Fit" : "100 %"}
        </button>
      </div>
    </div>
  );
}

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="space-y-2 border-t border-border px-4 py-3 first:border-t-0">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Details({ f, ready, actions, extra }: { f: EvidenceItem; ready: Ready | null; actions?: React.ReactNode; extra?: React.ReactNode }) {
  const labels = sortLabels(f.labels);
  const states = cardStates(f);
  const paragraphs = transcriptParagraphs(f.transcript);
  const translation = transcriptParagraphs(f.transcriptEn);
  const sha = f.sha256 ?? f.file?.original.sha256 ?? null;
  const size = f.size ?? f.file?.original.size ?? null;
  const facts: [string, React.ReactNode][] = [
    [
      "Source",
      <span key="s" className="inline-flex items-center gap-1">
        <Icon name={SOURCE_ICONS[f.source] ?? "file"} className="size-3.5" />
        {CAPTURE_LABELS[f.source]}
      </span>,
    ],
    ["Uploaded by", f.uploader ?? "—"],
    ...(f.cutFrom ? ([["Cut from", `a recording${f.uploader ? ` by ${f.uploader}` : ""}`]] as [string, React.ReactNode][]) : []),
    ...(compiledLine(f) ? ([["Made from", compiledLine(f)!.replace(/^Made from /, "")]] as [string, React.ReactNode][]) : []),
    ["Captured", f.capturedAt ? formatDmyHm(f.capturedAt) : "—"],
    ["Received", formatDmyHm(f.server_received_at)],
    ...(f.taskTitle ? ([["Task", f.taskTitle]] as [string, React.ReactNode][]) : []),
    ["Type", [f.mime, fileSize(size)].filter(Boolean).join(" · ") || "—"],
    ...((f.type === "video" || f.recording) && formatClipDuration(f.media?.durationMs)
      ? ([["Length", formatClipDuration(f.media?.durationMs)]] as [string, React.ReactNode][])
      : []),
    ...(ready ? ([["Showing", servedLabel(ready.variant, ready.variant === "original" ? null : ready.naturalWidth)]] as [string, React.ReactNode][]) : []),
  ];
  return (
    <div className="text-sm">
      {(actions || (f.type !== "note" && !f.recording)) && (
        <div role="toolbar" aria-label="File actions" className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          {actions}
          {f.type !== "note" && !f.recording && (
            <>
              <a href={fileHref("evidence", f.id, { download: true })} className={buttonClass("secondary")}>
                <Icon name="download" />
                Download
              </a>
              <a
                href={fileHref("evidence", f.id)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex size-11 items-center justify-center rounded-md text-text-muted hover:bg-slate-100 hover:text-text sm:size-9"
                title="Open original in a new tab"
                aria-label="Open original in a new tab"
              >
                <Icon name="external" />
              </a>
            </>
          )}
        </div>
      )}
      {states.length > 0 && (
        <div className="flex flex-wrap gap-1 px-4 pt-3">
          {states.map((s) => (
            <span key={s.key} title={s.title}>
              <Badge tone={s.tone}>{s.label}</Badge>
            </span>
          ))}
          {f.flagged && f.flagReason && <p className="w-full text-xs text-danger">Flag: {f.flagReason}</p>}
        </div>
      )}

      {(f.description || f.location || f.locationCheck) && (
        <Section title={f.description ? "AI description" : "Location"}>
          {f.description && <p className="border-l-2 border-primary/40 pl-3 italic leading-relaxed text-text">“{f.description}”</p>}
          {f.location && <LocationLine location={f.location} />}
          <LocationCheckBlock check={f.locationCheck} />
        </Section>
      )}

      {f.intention && (
        <Section title="What the task asked: AI check">
          <IntentionAnswer intention={f.intention} />
        </Section>
      )}

      {f.details && f.details.length > 0 && (
        <Section title="Details read by AI">
          <AiDetails details={f.details} />
        </Section>
      )}

      {f.comments.length > 0 && (
        <Section title="Operator comments">
          <OperatorComments comments={f.comments} />
        </Section>
      )}

      <Section title={`Labels${labels.length > 1 ? ` (${labels.length})` : ""}`}>
        {labels.length === 0 ? (
          <p className="text-text-muted">{f.type === "note" ? "Notes are not labelled." : "No label yet."}</p>
        ) : (
          <ul className="space-y-2">
            {labels.map((l, i) => {
              const origin = labelOrigin(l);
              const pct = labelPercent(l);
              return (
                <li key={l.categoryId} className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className={`block ${i === 0 ? "font-semibold" : ""}`}>
                      {l.name}
                      {i === 0 && <span className="sr-only"> (primary)</span>}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs text-text-muted">
                      <Icon name={origin.kind === "ai" ? "sparkle" : origin.kind === "rule" ? "file" : "user"} className="size-3" />
                      {origin.text}
                      {l.setAt && origin.kind !== "ai" ? ` · ${formatDmyHm(l.setAt)}` : ""}
                    </span>
                  </span>
                  {pct !== null && pct < LOW_CONFIDENCE * 100 && (
                    <span className="shrink-0 rounded bg-warning-soft px-1.5 py-0.5 text-xs font-medium text-warning ring-1 ring-inset ring-amber-300" title="Labeller confidence">
                      Check label · {pct}%
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {paragraphs.length > 0 && (
        <Section title="Transcript" aside={<CopyButton text={f.transcript ?? ""} label="Copy" />}>
          <div className="max-h-72 space-y-2 overflow-y-auto rounded-md bg-slate-50 p-3 leading-relaxed text-text" tabIndex={0} aria-label="Transcript">
            {paragraphs.map((p, i) => (
              <p key={i} className="whitespace-pre-line break-words">
                {p}
              </p>
            ))}
          </div>
        </Section>
      )}

      {/* D75: the AI's English translation of a non-English transcript; this is what the AI report draft reads */}
      {paragraphs.length > 0 && translation.length > 0 && (
        <Section title="English translation (AI)" aside={<CopyButton text={f.transcriptEn ?? ""} label="Copy" />}>
          <div
            className="max-h-72 space-y-2 overflow-y-auto rounded-md bg-slate-50 p-3 leading-relaxed text-text"
            tabIndex={0}
            aria-label="English translation of the transcript"
          >
            {translation.map((p, i) => (
              <p key={i} className="whitespace-pre-line break-words">
                {p}
              </p>
            ))}
          </div>
        </Section>
      )}

      {f.ocr && (
        <Section title="Text read from the file">
          <OcrText ocr={f.ocr} />
        </Section>
      )}

      <Section title="File">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
          {facts.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-text-muted">{k}</dt>
              <dd className="min-w-0 break-words">{v}</dd>
            </div>
          ))}
          {sha && !f.recording && (
            <div className="contents">
              <dt className="text-text-muted">SHA-256</dt>
              <dd className="flex min-w-0 flex-wrap items-center gap-1">
                <code className="font-mono" title={sha}>
                  {shortHash(sha)}
                </code>
                <CopyButton text={sha} label="Copy hash" />
              </dd>
            </div>
          )}
        </dl>
        <p className="pt-1 text-xs text-text-muted break-words">{f.name}</p>
      </Section>
      {extra && <div className="border-t border-border px-4 py-3">{extra}</div>}
    </div>
  );
}

/**
 * Evidence viewer: a large card (a bottom sheet on phones) with the image at 1024 px (zoomable), every label with who set
 * it, the AI description, transcript, OCR text, comments and the file facts, plus View / Download original.
 * ← / → (or the arrows) move through `items`; Esc closes; focus is trapped by the dialog and returns to the opener.
 *
 *   const [openId, setOpenId] = useState<string | null>(null);
 *   <EvidenceViewer items={list} openId={openId} onOpenIdChange={setOpenId} />
 */
/** D78: the values the AI read from the file; long text (handwritten notes) full-width under its name. */
export function AiDetails({ details }: { details: EvidenceDetail[] }) {
  return (
    <dl className="space-y-2" data-testid="ai-details">
      {details.map((d, i) =>
        LONG_DETAIL_KINDS.has(d.kind) ? (
          <div key={i}>
            <dt className="text-xs text-text-muted">{detailName(d)}</dt>
            <dd className="mt-0.5 select-text whitespace-pre-wrap break-words text-text">{d.value}</dd>
          </div>
        ) : (
          <div key={i} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3">
            <dt className="text-xs text-text-muted">{detailName(d)}</dt>
            <dd className="select-text break-words font-mono text-sm tabular-nums text-text">{d.value}</dd>
          </div>
        ),
      )}
    </dl>
  );
}

export function EvidenceViewer({
  items,
  openId,
  onOpenIdChange,
  renderActions,
  renderExtra,
  caseRef,
}: {
  items: EvidenceItem[];
  openId: string | null;
  onOpenIdChange: (id: string | null) => void;
  /** Buttons under the labels (relevance, change label) for the file shown. */
  renderActions?: (f: EvidenceItem) => React.ReactNode;
  /** A last block in the details (e.g. a planned-feature note). */
  renderExtra?: (f: EvidenceItem) => React.ReactNode;
  /** For the recording block's Retry (D86). */
  caseRef?: string;
}) {
  const index = openId ? items.findIndex((f) => f.id === openId) : -1;
  const f = index >= 0 ? items[index] : null;
  const [zoomed, setZoomed] = useState(false);
  const [ready, setReady] = useState<{ id: string; r: Ready } | null>(null);
  const prev = stepIndex(index, items.length, -1);
  const next = stepIndex(index, items.length, 1);

  const go = (i: number | null) => {
    if (i === null) return;
    setZoomed(false);
    onOpenIdChange(items[i].id);
  };

  const shownReady = f && ready?.id === f.id ? ready.r : null;

  return (
    <ModalDialog
      open={!!f}
      onClose={() => {
        setZoomed(false);
        onOpenIdChange(null);
      }}
      title={f ? `${f.name}${items.length > 1 ? ` (${index + 1} of ${items.length})` : ""}` : "File"}
      size="xl"
      bare
      initialFocus="[data-viewer-close]"
      className="overflow-hidden sm:h-[min(92vh,60rem)] sm:max-h-[92vh]"
      onKeyDown={(e) => {
        const t = e.target as HTMLElement;
        // Keys from a dialog opened over the viewer (e.g. Change label) must not move the viewer underneath it.
        if (t.closest("dialog") !== e.currentTarget) return;
        const a = viewerKeyAction({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, targetTag: t.tagName, editable: t.isContentEditable });
        if (!a) return;
        e.preventDefault();
        if (a === "prev") go(prev);
        else if (a === "next") go(next);
        else if (a === "fit") setZoomed(false);
        else if (shownReady) setZoomed(!zoomed);
      }}
    >
      {f && (
        <div className="flex h-full max-h-[90dvh] flex-col sm:max-h-none">
          <header className="flex shrink-0 items-center gap-2 border-b border-border py-1.5 pr-1.5 pl-4">
            <div className="min-w-0 flex-1" aria-hidden="true">
              <p className="truncate text-sm font-semibold" title={f.name}>
                {sortLabels(f.labels)[0]?.name ?? f.name}
              </p>
              <p className="truncate text-xs text-text-muted">
                {items.length > 1 && (
                  <span className="tabular-nums">
                    {index + 1} of {items.length} ·{" "}
                  </span>
                )}
                {f.name}
              </p>
            </div>
            <button type="button" className={NAV_BTN} disabled={prev === null} onClick={() => go(prev)} aria-label="Previous file" title="Previous (←)">
              <Icon name="left" className="size-5" />
            </button>
            <button type="button" className={NAV_BTN} disabled={next === null} onClick={() => go(next)} aria-label="Next file" title="Next (→)">
              <Icon name="right" className="size-5" />
            </button>
            <button type="button" data-viewer-close className={NAV_BTN} onClick={(e) => (e.currentTarget.closest("dialog") as HTMLDialogElement | null)?.close()} aria-label="Close viewer" title="Close (Esc)">
              <Icon name="close" className="size-5" />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:overflow-hidden">
            <div className="h-[45dvh] sm:h-[55vh] lg:h-full">
              {f.recording ? (
                <RecordingPlayer key={f.id} f={f} />
              ) : f.type === "video" ? (
                <VideoClipPlayer key={f.id} f={f} />
              ) : (
                <Stage key={f.id} f={f} zoomed={zoomed} setZoomed={setZoomed} ready={shownReady} onReady={(r) => setReady({ id: f.id, r })} />
              )}
            </div>
            <aside aria-label="File details" className="animate-fade-in border-border lg:overflow-y-auto lg:border-l" key={`d-${f.id}`}>
              <Details f={f} ready={shownReady} actions={renderActions?.(f)} extra={
                  f.recording ? (
                    <>
                      <RecordingNotes f={f} caseRef={caseRef ?? ""} />
                      {renderExtra?.(f)}
                    </>
                  ) : (
                    renderExtra?.(f)
                  )
                }
              />
            </aside>
          </div>
        </div>
      )}
    </ModalDialog>
  );
}

/**
 * Keeps the list a viewer walks through stable while it is open (a file marked not relevant moves to another group on
 * refresh but stays reachable). `open(list, id)` snapshots the list's ids.
 */
export function useViewerList<E extends { id: string }>(all: E[]) {
  const [state, setState] = useState<{ ids: string[]; id: string } | null>(null);
  const byId = new Map(all.map((f) => [f.id, f]));
  const items = state ? state.ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])) : [];
  return {
    items,
    openId: state && byId.has(state.id) ? state.id : null,
    open: (list: E[], id: string) => setState({ ids: list.map((f) => f.id), id }),
    setOpenId: (id: string | null) => setState((s) => (id && s ? { ...s, id } : null)),
  };
}
