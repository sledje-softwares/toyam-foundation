"use client";

import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { ActionResult, LinkResult, PanelFile, SectionState, WorkspaceSection } from "@/lib/reports";
import { adjacentSectionKey, nextMissingRequired, overallProgress, sectionSearch, sectionStatus, type SectionPanel } from "@/lib/report-workspace";
import { formatDmyHm } from "@/lib/format";
import { ModalDialog, toast, useConfirm, useShortcut } from "@/components/ui";
import { revalidateWorkspace } from "@/app/(app)/reports/[caseRef]/actions";
import { draftReadyCounts, draftReadyMessage } from "@/lib/report-review";
import type { DraftRow } from "@/lib/report-draft";
import { EvidencePanel } from "./evidence-panel";
import type { LocationFlags } from "@/lib/location-checks";
import { PlannedNote } from "./planned";
import { focusField, SectionEditor, SourceMark, ValueText } from "./section-editor";
import { ProgressBar, SectionNav, StatusMark } from "./section-nav";
import { GOTO_EVENT, type GotoDetail } from "./goto";
import { useMediaQuery } from "./ux-local";
import type { AssistState, FieldMeta } from "@/lib/report-draft";
import { AssistProvider } from "./assist/context";
import type { FormatAction } from "./assist/field-format";
import { BoxToggleButton, FormatterBox } from "./assist/formatter-box";
import { DraftProvider, type StartDraftAction } from "./draft/context";
import { JudgementCard, type RecordJudgementAction } from "./draft/judgement-card";
import { SectionDraftBar, type SetPhotosAction } from "./draft/section-draft";
import { useAiReview } from "./review/context";
import { AiReviewBadge } from "./review/marker";

type Actions = {
  saveSection: (prev: SectionState, fd: FormData) => Promise<SectionState>;
  setRelevance: (fd: FormData) => Promise<ActionResult>;
  correctLabels: (fd: FormData) => Promise<ActionResult>;
  /** Kept for callers; files open through the same-origin /files/... redirect now. */
  evidenceLink?: (id: string) => Promise<LinkResult>;
  /** Phase 2 (docs/17 §A–C); each is optional, the part is hidden without it. */
  formatText?: FormatAction;
  recordJudgement?: RecordJudgementAction;
  startDraft?: StartDraftAction;
  setPhotoChoices?: SetPhotosAction;
};

const btn =
  "inline-flex h-11 min-w-11 items-center justify-center gap-1 rounded-full border border-slate-200 bg-surface px-3 text-sm font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 sm:h-9 sm:min-w-9";

/**
 * The report's sections, switched in the browser (no server round trip): `?section=` is updated with
 * history.pushState so a link or a refresh opens the same section and Back returns to the previous one.
 * From xl (1280 px): section list | form | files (sticky, own scroll). Below xl the list is a select bar on top and
 * the files open in a drawer from the right (a bottom sheet on phones).
 */
export function ReportWorkspace({
  caseId,
  caseRef,
  sections,
  initialKey,
  editable,
  filesEditable,
  canAddFiles,
  files,
  sectionPanels,
  labelOptions,
  actions,
  assist,
  prominentJudgement = false,
  locationFlags = null,
  renderFieldBadge,
  renderPreDraft,
}: {
  caseId: string;
  caseRef: string;
  sections: WorkspaceSection[];
  initialKey: string | null;
  editable: boolean;
  filesEditable: boolean;
  /** D92: add files from the computer. */
  canAddFiles: boolean;
  files: PanelFile[];
  sectionPanels: Record<string, SectionPanel>;
  labelOptions: { id: string; name: string }[];
  actions: Actions;
  /** Phase 2 state read by the page (lib/report-draft loadAssistState); without it there is no assist UI. */
  assist?: AssistState;
  /** Field work is done (office review): the judgement form opens by itself while none is recorded. */
  prominentJudgement?: boolean;
  /** D88: fake-location / network-far counts (staff only). */
  locationFlags?: LocationFlags | null;
  /**
   * WP6 slots (pass them from a client component; functions cannot cross the server boundary):
   * - renderFieldBadge(fieldKey): a badge per field, in the field's footer line under the control (edit and read views).
   * - renderPreDraft(): above the Draft report button in the judgement card (gap items).
   */
  renderFieldBadge?: (fieldKey: string) => React.ReactNode;
  renderPreDraft?: () => React.ReactNode;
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

  const confirm = useConfirm();
  const router = useRouter();
  const review = useAiReview();
  const finePointer = useMediaQuery("(pointer: fine)", true);
  // Files beside the form from 1280 px (with the section list: three columns); below that, a drawer.
  const wide = useMediaQuery("(min-width: 1280px)", true);
  const contentRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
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
          tone: "warning",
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
    const focused = (document.activeElement as HTMLElement | null)?.closest?.("[data-report-field]")?.getAttribute("data-report-field") ?? null;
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

  // Shortcuts (listed in the "?" overlay). Alt+↑/↓ also work while typing, except in a select or a date field
  // (they use Alt+↓ themselves); [ ] and m only outside text boxes.
  const step = (dir: 1 | -1) => (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t instanceof HTMLSelectElement || t?.getAttribute?.("aria-keyshortcuts")?.includes("Alt+ArrowDown")) return;
    e.preventDefault();
    const k = adjacentSectionKey(sections, currentKey, dir);
    if (k) void go(k, { focusFirst: true });
  };
  const SCOPE = "Report";
  useShortcut("alt+arrowdown", step(1), { description: "Next section", scope: SCOPE, preventDefault: false });
  useShortcut("alt+arrowup", step(-1), { description: "Previous section", scope: SCOPE, preventDefault: false });
  useShortcut("]", step(1), { description: "Next section", scope: SCOPE, preventDefault: false });
  useShortcut("[", step(-1), { description: "Previous section", scope: SCOPE, preventDefault: false });
  useShortcut("alt+m", jumpMissing, { description: "Next empty required field", scope: SCOPE });
  useShortcut("m", jumpMissing, { description: "Next empty required field", scope: SCOPE });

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

  const fieldMeta = useMemo<FieldMeta[]>(
    () => sections.flatMap((s) => s.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, sectionKey: s.key, sectionTitle: s.title }))),
    [sections],
  );
  const savedValues = useMemo(() => Object.fromEntries(sections.flatMap((s) => s.fields.map((f) => [f.key, f.value] as const))), [sections]);
  const sectionRefs = useMemo(() => sections.map((s) => ({ key: s.key, title: s.title })), [sections]);

  // D71: a finished draft has pre-filled the empty boxes on the server. Show them by reloading the values, unless the
  // open section has unsaved typing (a reload would remount its form): then its Save brings them in. Expected, so no
  // conflict message; the toast says what happened.
  const dirtyRef = useRef(false);
  useEffect(() => {
    dirtyRef.current = !!dirtyId;
  });
  const refreshValues = useCallback(async () => {
    try {
      await revalidateWorkspace(caseRef);
    } catch {
      // the refresh below still runs
    }
    startTransition(() => router.refresh());
  }, [caseRef, router]);
  const refreshWhenClean = useRef(false);
  const onDraftDone = useCallback(
    (row: DraftRow) => {
      const unsaved = dirtyRef.current;
      const counts = draftReadyCounts(row.output, fieldMeta, savedValues);
      toast({ kind: "success", message: draftReadyMessage(counts, unsaved) });
      if (counts.filled === 0) return;
      if (unsaved) refreshWhenClean.current = true;
      else void refreshValues();
    },
    [fieldMeta, savedValues, refreshValues],
  );
  // Saved or discarded after the draft finished: now show the pre-filled boxes.
  useEffect(() => {
    if (!dirtyId && refreshWhenClean.current) {
      refreshWhenClean.current = false;
      void refreshValues();
    }
  }, [dirtyId, refreshValues]);

  if (!section) return null;
  const total = overallProgress(sections);
  const assistOn = !!assist && editable;
  const status = sectionStatus(section);

  const filesPanel = (
    <EvidencePanel
      sectionTitle={section.title}
      categories={panelData?.categories ?? []}
      panel={panel}
      caseId={caseId}
      caseRef={caseRef}
      editable={filesEditable}
      canAdd={canAddFiles}
      labelOptions={labelOptions}
      actions={{ setRelevance: actions.setRelevance, correctLabels: actions.correctLabels }}
      locationFlags={locationFlags}
    />
  );

  return (
    <AssistProvider
      caseId={caseId}
      caseRef={caseRef}
      editable={assistOn && !!actions.formatText}
      formatKeys={assist?.formatKeys ?? []}
      markupKeys={assist?.markupKeys ?? []}
      sectionKey={section.key}
    >
      <DraftProvider
        caseId={caseId}
        caseRef={caseRef}
        editable={assistOn}
        outcomes={assist?.outcomes ?? null}
        judgements={assist?.judgements ?? []}
        initialDraft={assist?.draft ?? null}
        photoChoices={assist?.photoChoices ?? []}
        fields={fieldMeta}
        values={savedValues}
        files={files}
        startAction={actions.startDraft ?? null}
        onDone={onDraftDone}
      >
        {assist && (
          <JudgementCard
            record={actions.recordJudgement ?? null}
            fieldMeta={fieldMeta}
            sections={sectionRefs}
            prominent={prominentJudgement}
            renderPreDraft={renderPreDraft}
          />
        )}
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[15rem_minmax(0,1fr)_24rem] xl:gap-6">
      <aside className="hidden xl:sticky xl:top-4 xl:block xl:max-h-[calc(100vh-2rem)] xl:overflow-y-auto">
        <SectionNav sections={sections} active={section.key} dirtyKey={dirtyKey} onSelect={(k) => void go(k)} />
      </aside>

      <section aria-labelledby="section-h" className="dash-card min-w-0">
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
              className="h-11 min-w-0 flex-1 rounded-full border border-slate-300 bg-surface px-3 text-base font-medium sm:h-9 sm:text-sm"
            >
              {sections.map((s, i) => {
                const st = sectionStatus(s);
                const mark = st.state === "complete" ? "✓" : st.state === "missing" ? "!" : "○";
                const ai = review?.bySection[s.key] ?? 0;
                return (
                  <option key={s.id} value={s.key}>
                    {`${mark} ${i + 1}. ${s.title}${st.missing ? ` (${st.missing} required)` : ""}${ai ? ` · ${ai} AI to review` : ""}`}
                  </option>
                );
              })}
            </select>
            <button type="button" className={btn} disabled={!nextKey} onClick={() => nextKey && void go(nextKey)} aria-label="Next section">
              ›
            </button>
            {!wide && (
              <button type="button" className={btn} onClick={() => setSheetOpen(true)} aria-haspopup="dialog">
                Files <span className="tabular-nums text-text-muted">{fileCount}</span>
              </button>
            )}
          </div>
          <ProgressBar percent={total.percent} text={total.text} compact />
        </div>

        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 id="section-h" ref={headingRef} tabIndex={-1} className="flex scroll-mt-32 items-center gap-2 text-base font-semibold outline-none">
              <StatusMark s={section} />
              <span className="min-w-0 break-words">{section.title}</span>
              <span className="sr-only">
                , section {index + 1} of {sections.length}
              </span>
            </h2>
            {(status.missing > 0 || section.lastUpdatedAt) && (
              <p className="mt-0.5 text-xs text-text-muted tabular-nums">
                {status.missing > 0 && <span className="text-warning">{status.label}</span>}
                {status.missing > 0 && section.lastUpdatedAt && " · "}
                {section.lastUpdatedAt && <>Last change {formatDmyHm(section.lastUpdatedAt)}</>}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {assistOn && actions.formatText && <BoxToggleButton className="sm:hidden" />}
            {total.requiredFilled < total.requiredTotal && (
              <button type="button" className={btn} onClick={jumpMissing} title="Alt+M" aria-keyshortcuts="Alt+M">
                Next empty required
              </button>
            )}
          </div>
        </div>

        <div ref={contentRef} key={section.key} className="animate-fade-in space-y-4 px-4 pt-4 pb-0">
          {section.guidance && <p className="text-sm text-text-muted">{section.guidance}</p>}
          {editable ? (
            <SectionEditor
              key={section.id}
              caseId={caseId}
              sectionId={section.id}
              sectionKey={section.key}
              version={section.version}
              fields={section.fields}
              action={actions.saveSection}
              nextTitle={nextSection?.title ?? null}
              onDirtyChange={(d) => onDirtyChange(section.id, d)}
              onSaved={(intent) => {
                if (intent === "next" && nextKey) void go(nextKey, { focusFirst: true, skipGuard: true });
              }}
              formatAction={assistOn ? (actions.formatText ?? null) : null}
              renderFieldBadge={renderFieldBadge}
              topSlot={assistOn ? <SectionDraftBar sectionKey={section.key} setPhotos={actions.setPhotoChoices ?? null} /> : undefined}
            />
          ) : (
            <>
              <dl className="grid gap-x-4 gap-y-3 md:grid-cols-2">
                {section.fields.map((f) => (
                  <div key={f.key} data-report-field={f.key} className={f.type === "long_text" ? "md:col-span-2" : undefined}>
                    <dt className="text-sm font-medium">
                      {f.label}
                      {f.required && <span aria-hidden="true" className="text-danger"> *</span>}
                    </dt>
                    <dd className="mt-1 flex items-start gap-1.5 text-sm">
                      <span className="min-w-0">
                        <ValueText f={f} />
                      </span>
                      <SourceMark f={f} className="mt-0.5" />
                    </dd>
                    <dd className="mt-1 empty:hidden">
                      <AiReviewBadge fieldKey={f.key} />
                    </dd>
                    {renderFieldBadge && <dd className="mt-1 empty:hidden">{renderFieldBadge(f.key)}</dd>}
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
          <PlannedNote piece="7.4" title="Suggested values">
            {panelData?.pendingSuggestions
              ? `${panelData.pendingSuggestions} ${panelData.pendingSuggestions === 1 ? "suggestion is" : "suggestions are"} waiting for this section's fields. Accepting or rejecting them here comes next.`
              : "Values read from the files will be offered here to accept or reject, with the file they came from."}
          </PlannedNote>
        </div>
      </section>

      {wide ? (
        // ≥ 1280 px: the files stay beside the form and scroll on their own.
        <aside aria-label="Files for this section" className="sticky top-4 max-h-[calc(100vh-2rem)] overflow-y-auto overscroll-contain">
          {filesPanel}
        </aside>
      ) : (
        // Narrower: a drawer from the right (a bottom sheet on phones, from the dialog's own phone styles).
        <ModalDialog
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title={`Files for “${section.title}”`}
          bare
          // open:flex only: a display utility on a closed <dialog> would override the browser's display: none.
          className="overflow-hidden open:flex open:flex-col sm:my-0! sm:mr-0! sm:ml-auto! sm:h-dvh! sm:max-h-dvh! sm:w-[28rem]! sm:max-w-[calc(100%-3rem)]! sm:rounded-none! sm:rounded-l-lg! sm:border-y-0! sm:border-r-0!"
        >
          <div className="flex shrink-0 items-center justify-end border-b border-border px-2 py-1">
            <button type="button" className={btn} onClick={() => setSheetOpen(false)} aria-label="Close files">
              <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [&>.dash-card]:rounded-none [&>.dash-card]:border-0 [&>.dash-card]:shadow-none">{filesPanel}</div>
        </ModalDialog>
      )}
    </div>
        {assistOn && actions.formatText && <FormatterBox formatAction={actions.formatText} />}
      </DraftProvider>
    </AssistProvider>
  );
}
