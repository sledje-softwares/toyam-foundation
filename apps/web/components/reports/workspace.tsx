"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { ActionResult, LinkResult, PanelFile, SectionState, WorkspaceSection } from "@/lib/reports";
import { adjacentSectionKey, nextMissingRequired, overallProgress, sectionSearch, sectionStatus, type SectionPanel } from "@/lib/report-workspace";
import { formatDateTime } from "@/lib/format";
import { Badge } from "@/components/ui";
import { EvidencePanel } from "./evidence-panel";
import { PlannedNote } from "./planned";
import { focusField, SectionEditor, SourceBadge, ValueText } from "./section-editor";
import { ProgressBar, SectionNav, StatusMark } from "./section-nav";
import { GOTO_EVENT, type GotoDetail } from "./goto";
import { isTypingTarget, useConfirmLocal, useMediaQuery } from "./ux-local";

type Actions = {
  saveSection: (prev: SectionState, fd: FormData) => Promise<SectionState>;
  setRelevance: (fd: FormData) => Promise<ActionResult>;
  correctLabels: (fd: FormData) => Promise<ActionResult>;
  evidenceLink: (id: string) => Promise<LinkResult>;
};

const btn =
  "inline-flex h-9 min-w-9 items-center justify-center gap-1 rounded border border-border-input bg-surface px-3 text-sm font-medium text-text hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50";

/**
 * The report's sections, switched in the browser (no server round trip): `?section=` is updated with
 * history.pushState so a link or a refresh opens the same section and Back returns to the previous one.
 * Wide screens: section list | form | files. Below xl the list is a select bar on top; below lg the files open in a
 * bottom sheet.
 */
export function ReportWorkspace({
  caseId,
  caseRef,
  sections,
  initialKey,
  editable,
  filesEditable,
  files,
  sectionPanels,
  labelOptions,
  actions,
}: {
  caseId: string;
  caseRef: string;
  sections: WorkspaceSection[];
  initialKey: string | null;
  editable: boolean;
  filesEditable: boolean;
  files: PanelFile[];
  sectionPanels: Record<string, SectionPanel>;
  labelOptions: { id: string; name: string }[];
  actions: Actions;
}) {
  const params = useSearchParams();
  const urlKey = params.get("section");
  const [active, setActive] = useState<string | null>(() => (sections.some((s) => s.key === urlKey) ? urlKey : initialKey));
  // Back / forward change the URL: follow it.
  const [seenUrl, setSeenUrl] = useState(urlKey);
  if (seenUrl !== urlKey) {
    setSeenUrl(urlKey);
    if (urlKey && urlKey !== active && sections.some((s) => s.key === urlKey)) setActive(urlKey);
  }
  const section = sections.find((s) => s.key === active) ?? sections[0] ?? null;
  const index = section ? sections.indexOf(section) : -1;
  const prevKey = adjacentSectionKey(sections, section?.key, -1);
  const nextKey = adjacentSectionKey(sections, section?.key, 1);
  const nextSection = sections.find((s) => s.key === nextKey) ?? null;

  // Id of the section whose form has unsaved changes (only the open section has a form).
  const [dirtyId, setDirtyId] = useState<string | null>(null);
  const onDirtyChange = useCallback((id: string, d: boolean) => setDirtyId((prev) => (d ? id : prev === id ? null : prev)), []);
  const dirtyKey = sections.find((s) => s.id === dirtyId)?.key ?? null;
  const currentKey = section?.key ?? null;

  const { confirm, dialog } = useConfirmLocal(); // TODO(foundation): shared useConfirm()
  const finePointer = useMediaQuery("(pointer: fine)", true);
  const wide = useMediaQuery("(min-width: 1024px)", true);
  const contentRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sheetRef = useRef<HTMLDialogElement>(null);
  // Where the cursor goes after a switch; the tick re-runs the effect that applies it.
  const pendingFocus = useRef<{ field: string | null; first: boolean } | null>(null);
  const [focusTick, setFocusTick] = useState(0);

  const go = useCallback(
    async (key: string, opts: { field?: string | null; focusFirst?: boolean; skipGuard?: boolean } = {}) => {
      if (!sections.some((s) => s.key === key)) return;
      if (key !== currentKey && !opts.skipGuard && dirtyKey && dirtyKey === currentKey) {
        const title = sections.find((s) => s.key === dirtyKey)?.title ?? "this section";
        const ok = await confirm({
          title: "Discard unsaved changes?",
          body: <>Your changes in “{title}” are not saved yet.</>,
          confirmLabel: "Discard and switch",
          cancelLabel: "Keep editing",
          tone: "danger",
        });
        if (!ok) return;
        setDirtyId(null);
      }
      if (key !== currentKey) {
        setActive(key);
        window.history.pushState(null, "", sectionSearch(window.location.search, key));
      }
      pendingFocus.current = { field: opts.field ?? null, first: !!opts.focusFirst };
      setFocusTick((n) => n + 1);
    },
    [sections, dirtyKey, currentKey, confirm],
  );

  // After a switch: bring the section into view and put the cursor where the user is heading.
  useEffect(() => {
    const want = pendingFocus.current;
    if (!want) return;
    pendingFocus.current = null;
    const id = requestAnimationFrame(() => {
      const root = contentRef.current;
      const head = headingRef.current;
      if (head && head.getBoundingClientRect().top < 0) head.scrollIntoView({ block: "start" });
      if (root && want.field && focusField(root, want.field)) return;
      if (root && want.first && finePointer) {
        const first = root.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea');
        if (first) {
          first.focus({ preventScroll: true });
          return;
        }
      }
    });
    return () => cancelAnimationFrame(id);
  }, [focusTick, finePointer]);

  // From the focused field onwards, so pressing it again walks through every empty required field.
  const jumpMissing = useCallback(() => {
    const focused = (document.activeElement as HTMLElement | null)?.closest?.("[data-field]")?.getAttribute("data-field") ?? null;
    const m = nextMissingRequired(sections, currentKey, focused);
    if (m) void go(m.sectionKey, { field: m.fieldKey });
  }, [sections, currentKey, go]);

  // Other parts of the page (approval card, warnings) open a section through an event.
  useEffect(() => {
    const onGoto = (e: Event) => {
      const d = (e as CustomEvent<GotoDetail>).detail;
      if (!d) return;
      let field = d.field ?? null;
      if (d.missing) {
        const s = sections.find((x) => x.key === d.section);
        field = s?.fields.find((f) => f.required && !f.value.trim())?.key ?? field;
      }
      void go(d.section, { field, focusFirst: !field });
    };
    window.addEventListener(GOTO_EVENT, onGoto);
    return () => window.removeEventListener(GOTO_EVENT, onGoto);
  }, [sections, go]);

  // Shortcuts: Alt+↑/↓ or [ ] = previous / next section, Alt+M or m = next missing required field.
  // TODO(foundation): register in the shared shortcut registry (help overlay).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || document.querySelector("dialog[open]")) return;
      const typing = isTypingTarget(e.target);
      const cur = currentKey;
      let target: string | null = null;
      if (e.altKey && !e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp") && !(e.target instanceof HTMLSelectElement)) {
        target = adjacentSectionKey(sections, cur, e.key === "ArrowDown" ? 1 : -1);
      } else if (!e.altKey && !typing && (e.key === "]" || e.key === "[")) {
        target = adjacentSectionKey(sections, cur, e.key === "]" ? 1 : -1);
      } else if ((e.altKey && e.code === "KeyM") || (!e.altKey && !typing && e.key === "m")) {
        e.preventDefault();
        jumpMissing();
        return;
      } else return;
      e.preventDefault();
      if (target) void go(target, { focusFirst: true });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sections, currentKey, go, jumpMissing]);

  const byId = useMemo(() => new Map(files.map((f) => [f.id, f])), [files]);
  const panelData = section ? sectionPanels[section.id] : undefined;
  const panel = useMemo(() => {
    const pick = (ids: string[] | undefined) =>
      (ids ?? []).flatMap((id) => {
        const f = byId.get(id);
        return f ? [{ ...f, matchScore: panelData?.scores[id] ?? null, matchFrom: panelData?.origins[id] ?? null }] : [];
      });
    return { matched: pick(panelData?.matched), unlabelled: pick(panelData?.unlabelled), notRelevant: pick(panelData?.notRelevant) };
  }, [byId, panelData]);
  const fileCount = panel.matched.length + panel.unlabelled.length;

  if (!section) return null;
  const total = overallProgress(sections);
  const status = sectionStatus(section);

  const filesPanel = (
    <EvidencePanel
      sectionTitle={section.title}
      categories={panelData?.categories ?? []}
      panel={panel}
      caseRef={caseRef}
      editable={filesEditable}
      labelOptions={labelOptions}
      actions={{ setRelevance: actions.setRelevance, correctLabels: actions.correctLabels, evidenceLink: actions.evidenceLink }}
    />
  );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-6 xl:grid-cols-[15rem_minmax(0,1fr)_24rem]">
      {dialog}
      <aside className="hidden xl:sticky xl:top-4 xl:block xl:max-h-[calc(100vh-2rem)] xl:overflow-y-auto">
        <SectionNav sections={sections} active={section.key} dirtyKey={dirtyKey} onSelect={(k) => void go(k)} />
      </aside>

      <section aria-labelledby="section-h" className="min-w-0 rounded border border-border bg-surface">
        {/* Below xl: the section list as a select, with previous / next and the files button. */}
        <div className="sticky top-14 z-20 space-y-2 rounded-t border-b border-border bg-surface/95 px-3 py-2 backdrop-blur lg:top-0 xl:hidden">
          <div className="flex items-center gap-2">
            <button type="button" className={btn} disabled={!prevKey} onClick={() => prevKey && void go(prevKey)} aria-label="Previous section">
              ‹
            </button>
            <label className="sr-only" htmlFor="section-select">
              Section
            </label>
            <select
              id="section-select"
              value={section.key}
              onChange={(e) => void go(e.target.value)}
              className="h-9 min-w-0 flex-1 rounded border border-border-input bg-surface px-2 text-sm font-medium"
            >
              {sections.map((s, i) => {
                const st = sectionStatus(s);
                const mark = st.state === "complete" ? "✓" : st.state === "missing" ? "!" : "○";
                return (
                  <option key={s.id} value={s.key}>
                    {`${mark} ${i + 1}. ${s.title}${st.missing ? ` (${st.missing} required)` : ""}`}
                  </option>
                );
              })}
            </select>
            <button type="button" className={btn} disabled={!nextKey} onClick={() => nextKey && void go(nextKey)} aria-label="Next section">
              ›
            </button>
            {!wide && (
              <button type="button" className={btn} onClick={() => sheetRef.current?.showModal()} aria-haspopup="dialog">
                Files <span className="tabular-nums text-text-muted">{fileCount}</span>
              </button>
            )}
          </div>
          <ProgressBar percent={total.percent} text={total.text} compact />
        </div>

        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <p className="text-xs text-text-muted tabular-nums">
              Section {index + 1} of {sections.length}
            </p>
            <h2 id="section-h" ref={headingRef} tabIndex={-1} className="flex scroll-mt-32 items-center gap-2 text-base font-semibold outline-none">
              <StatusMark s={section} />
              <span className="min-w-0 break-words">{section.title}</span>
            </h2>
            <p className="mt-0.5 text-xs text-text-muted tabular-nums">
              {section.filled}/{section.total} filled
              {status.missing > 0 ? <span className="text-warning"> · {status.label}</span> : section.requiredTotal > 0 ? " · all required filled" : ""}
              {section.lastUpdatedAt && <> · last change {formatDateTime(section.lastUpdatedAt)}</>}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {total.requiredFilled < total.requiredTotal ? (
              <button type="button" className={btn} onClick={jumpMissing} title="Alt+M">
                Next missing required
                <Badge tone="warning">{total.requiredTotal - total.requiredFilled}</Badge>
              </button>
            ) : (
              total.requiredTotal > 0 && <span className="text-sm text-success">✓ All required fields filled</span>
            )}
          </div>
        </div>

        <div ref={contentRef} key={section.key} className="ws-section-enter space-y-4 px-4 pt-4 pb-0 motion-safe:animate-[ws-in_180ms_ease-out]">
          {section.guidance && <p className="text-sm text-text-muted">{section.guidance}</p>}
          {editable ? (
            <SectionEditor
              key={section.id}
              caseId={caseId}
              sectionId={section.id}
              version={section.version}
              fields={section.fields}
              action={actions.saveSection}
              nextTitle={nextSection?.title ?? null}
              onDirtyChange={(d) => onDirtyChange(section.id, d)}
              onSaved={(intent) => {
                if (intent === "next" && nextKey) void go(nextKey, { focusFirst: true, skipGuard: true });
              }}
            />
          ) : (
            <>
              <dl className="grid gap-x-4 gap-y-3 md:grid-cols-2">
                {section.fields.map((f) => (
                  <div key={f.key} data-field={f.key} className={f.type === "long_text" ? "md:col-span-2" : undefined}>
                    <dt className="text-sm font-medium">
                      {f.label}
                      {f.required && <span aria-hidden="true" className="text-danger"> *</span>}
                    </dt>
                    <dd className="mt-1 text-sm">
                      <ValueText f={f} /> <SourceBadge f={f} />
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="flex justify-between gap-2 border-t border-border py-3">
                <button type="button" className={btn} disabled={!prevKey} onClick={() => prevKey && void go(prevKey)}>
                  ‹ Previous
                </button>
                <button type="button" className={btn} disabled={!nextKey} onClick={() => nextKey && void go(nextKey)}>
                  Next ›
                </button>
              </div>
            </>
          )}
          <div className="pb-4">
            <PlannedNote piece="7.4" title="Suggested values">
              {panelData?.pendingSuggestions
                ? `${panelData.pendingSuggestions} ${panelData.pendingSuggestions === 1 ? "suggestion is" : "suggestions are"} waiting for this section's fields. Accepting or rejecting them here comes next.`
                : "Values read from the files will be offered here to accept or reject, with the file they came from."}
            </PlannedNote>
          </div>
        </div>
      </section>

      {wide ? (
        <aside aria-labelledby="files-h" className="lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
          {filesPanel}
        </aside>
      ) : (
        <dialog
          ref={sheetRef}
          aria-labelledby="files-h"
          className="mx-0 mt-auto mb-0 max-h-[85dvh] w-full max-w-none overflow-y-auto rounded-t-xl border border-border bg-surface p-0 text-text shadow-xl backdrop:bg-slate-900/50 motion-safe:animate-[ws-sheet_200ms_ease-out]"
          onClick={(e) => {
            if (e.target === e.currentTarget) sheetRef.current?.close();
          }}
        >
          <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-surface px-4 py-2">
            <span aria-hidden="true" className="mx-auto h-1 w-10 rounded-full bg-slate-300" />
            <button type="button" className="absolute right-2 inline-flex size-10 items-center justify-center text-xl" aria-label="Close files" onClick={() => sheetRef.current?.close()}>
              ×
            </button>
          </div>
          <div className="p-2">{filesPanel}</div>
        </dialog>
      )}
      <style>{`@keyframes ws-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}@keyframes ws-sheet{from{transform:translateY(100%)}to{transform:none}}`}</style>
    </div>
  );
}
