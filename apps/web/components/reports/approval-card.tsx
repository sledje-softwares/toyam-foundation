"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { formatDateTime } from "@/lib/format";
import { APPROVAL_DECISIONS, type ApprovalModel, type MessageResult, type VersionRow } from "@/lib/reports";
import { generatedToast, type PrimaryAction, type ReadinessItem, type SlimItem } from "@/lib/report-workspace";
import { FORMAT_LABEL, isReportFormat, reportFileHref } from "@/lib/report-generate-core";
import { Badge, buttonClass, InlineAlert, useConfirm } from "@/components/ui";
import { useAiReview } from "./review/context";
import { ApproveReportButton, DecideApproval, RequestApprovalButton } from "./approval-actions";
import { BuildProgressView, BuildWarnings } from "./build-progress";
import { useGenerate } from "./generate-report";
import { gotoSection } from "./goto";
import { GapItems } from "./gap-items";
import { notify } from "./ux-local";

type MessageAction = (fd: FormData) => Promise<MessageResult>;
type SectionRef = { key: string; title: string; fields: { key: string }[] };

const STATE_TEXT: Record<ApprovalModel["state"], string> = {
  not_required: "This template does not require approval; the report can be sent once it is generated.",
  no_version: "No version generated yet.",
  not_requested: "The latest version has not been sent for approval yet.",
  pending: "The latest version is waiting for an orchestrator.",
  approved: "The latest version is approved and can be sent.",
  changes_requested: "Changes were requested on the latest version.",
};

const PRIMARY_ID = "report-primary";

function focusPrimary() {
  const el = document.getElementById(PRIMARY_ID);
  if (!el) return;
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.focus({ preventScroll: true });
}

function Readiness({ items }: { items: ReadinessItem[] }) {
  return (
    <ul aria-label="Ready for approval?" className="space-y-1.5 text-sm">
      {items.map((i) => (
        <li key={i.id} className="flex items-start gap-2">
          <span
            aria-hidden="true"
            className={`mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${i.ok ? "bg-success-soft text-success" : "bg-warning-soft text-warning"}`}
          >
            {i.ok ? "✓" : "!"}
          </span>
          <span className="min-w-0">
            <span className={i.ok ? "text-text" : "font-medium text-text"}>{i.label}</span>
            <span className="sr-only">{i.ok ? " (done)" : " (to do)"}</span>
            {i.detail && <span className="block text-xs text-text-muted">{i.detail}</span>}
            {i.sectionKey && (
              <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => gotoSection(i.sectionKey!, { missing: true })}>
                Go to the first empty field
              </button>
            )}
            {i.href && (
              <Link href={i.href} className="text-xs font-medium text-primary hover:underline">
                See the field tasks
              </Link>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The card's slim form (docs/17): one line while required fields are empty and nothing was generated yet. Generate
 * waits for the required fields; the bar opens into the full card once they are filled.
 */
function SlimBar({ items, reason, editable }: { items: SlimItem[]; reason: string; editable: boolean }) {
  return (
    <section id="approval" aria-labelledby="approval-h" className="dash-card mb-6 flex scroll-mt-20 flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5">
      <h2 id="approval-h" className="sr-only">
        Report versions and approval
      </h2>
      <ul className="flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-1 text-sm">
        {items.map((i) => (
          <li key={i.id} className="flex min-h-9 flex-wrap items-center gap-x-2">
            <span aria-hidden="true" className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-warning-soft text-xs font-bold text-warning">
              !
            </span>
            <span className="font-medium text-text">{i.text}</span>
            {i.section && i.actionLabel && (
              <button
                type="button"
                className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline sm:min-h-8"
                onClick={() => gotoSection(i.section!, { missing: true })}
              >
                {i.actionLabel}
              </button>
            )}
            {i.href && i.actionLabel && (
              <Link href={i.href} className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline sm:min-h-8">
                {i.actionLabel}
              </Link>
            )}
          </li>
        ))}
      </ul>
      {editable && (
        <div className="flex items-center gap-3">
          <span id="slim-why" className="text-xs text-text-muted">
            {reason}
          </span>
          <button type="button" disabled aria-describedby="slim-why" className={buttonClass("secondary")}>
            Generate report
          </button>
        </div>
      )}
    </section>
  );
}

/** Versions (7.7 output) and approval (8.1): readiness, the one next step, the version history. */
export function ApprovalCard({
  caseId,
  caseRef,
  model,
  primary,
  readiness,
  slim,
  versions,
  outputFormats,
  editable,
  sections,
  actions,
}: {
  caseId: string;
  caseRef: string;
  model: ApprovalModel;
  primary: PrimaryAction;
  readiness: ReadinessItem[];
  /** Set while required fields are empty and no version exists: the card shows as a slim bar. */
  slim: { items: SlimItem[]; reason: string } | null;
  versions: VersionRow[];
  outputFormats: string[];
  /** The values can be edited (and so a version generated) by this user now. */
  editable: boolean;
  sections: SectionRef[];
  actions: { requestApproval: MessageAction; approveOwnReport: MessageAction; decideApproval: MessageAction };
}) {
  const latest = versions.find((v) => v.id === model.latest?.id) ?? null;
  const detail = latest?.approvalDetail ?? null;
  const [justGenerated, setJustGenerated] = useState<number | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const gen = useGenerate(caseId, caseRef, (version) => {
    setJustGenerated(version);
    setShowVersions(true);
  });
  // D71: AI text nobody reviewed yet only warns (Generate asks once, the approval prompts say it); it never blocks.
  const review = useAiReview();
  const aiOpen = review?.items.length ?? 0;
  const firstAi = review?.items[0] ?? null;
  const confirm = useConfirm();
  const openFirstAi = () => firstAi && gotoSection(firstAi.sectionKey, { field: firstAi.fieldKey });
  const generate = async () => {
    if (aiOpen > 0 && !gen.busy) {
      const ok = await confirm({
        title: "Generate with unreviewed AI text?",
        body: (
          <>
            {aiOpen} AI {aiOpen === 1 ? "box is" : "boxes are"} not reviewed yet. The report prints {aiOpen === 1 ? "it" : "them"} as{" "}
            {aiOpen === 1 ? "it is" : "they are"}.
          </>
        ),
        confirmLabel: "Generate anyway",
        cancelLabel: "Review first",
        tone: "warning",
      });
      if (!ok) {
        openFirstAi();
        return;
      }
    }
    void gen.generate();
  };

  // When the refreshed page shows the new version, say so and offer the next step (toast + focus).
  const arrived = justGenerated !== null && latest?.version === justGenerated;
  const announced = useRef<number | null>(null);
  useEffect(() => {
    if (!arrived || announced.current === justGenerated) return;
    announced.current = justGenerated;
    const t = generatedToast(justGenerated!, primary.kind);
    notify(t.action ? `${t.message} · Next: ${t.action}` : `${t.message}.`, "success", t.action ? { label: t.action, onClick: focusPrimary } : undefined);
    if (t.action) requestAnimationFrame(focusPrimary);
  }, [arrived, justGenerated, primary.kind]);

  // Never while a build runs (the slim state has no version, and Generate is not offered in it).
  if (slim && !gen.busy) return <SlimBar items={slim.items} reason={slim.reason} editable={editable} />;

  const showReadiness = editable || model.state === "not_requested" || model.state === "no_version" || model.state === "changes_requested";
  const genButton = (variant: "primary" | "secondary", label?: string) => (
    <button
      type="button"
      id={variant === "primary" ? PRIMARY_ID : undefined}
      onClick={() => void generate()}
      disabled={gen.button.disabled}
      aria-busy={gen.busy}
      className={buttonClass(variant)}
    >
      {gen.busy || gen.ui.status === "error" ? gen.button.label : (label ?? gen.button.label)}
    </button>
  );

  let main: React.ReactNode = null;
  switch (primary.kind) {
    case "generate":
      main = genButton("primary", primary.label);
      break;
    case "request":
      main = latest && (
        <RequestApprovalButton id={PRIMARY_ID} caseId={caseId} reportId={latest.id} caseRef={caseRef} version={latest.version} action={actions.requestApproval} aiUnreviewed={aiOpen} />
      );
      break;
    case "approve_own":
      main = latest && (
        <ApproveReportButton id={PRIMARY_ID} caseId={caseId} reportId={latest.id} caseRef={caseRef} version={latest.version} action={actions.approveOwnReport} aiUnreviewed={aiOpen} />
      );
      break;
    case "decide":
      main = latest?.approval && <DecideApproval id={PRIMARY_ID} approvalId={latest.approval.id} caseRef={caseRef} version={latest.version} action={actions.decideApproval} />;
      break;
    case "waiting":
      main = (
        <span className="inline-flex h-9 items-center gap-2 rounded-full bg-warning-soft px-4 text-sm font-medium text-warning">
          <span aria-hidden="true" className="size-2 animate-pulse rounded-full bg-warning motion-reduce:animate-none" />
          Waiting for approval
        </span>
      );
      break;
    case "send":
      main = (
        <a id={PRIMARY_ID} href="#send" className={buttonClass("primary")}>
          Send to insurer ↓
        </a>
      );
      break;
    case "blocked":
      main = (
        <button type="button" disabled aria-describedby="primary-why" className={buttonClass("primary")}>
          {primary.label}
        </button>
      );
      break;
  }
  // Regenerating stays possible while the values are editable, next to whatever the main step is.
  const secondaryGenerate = editable && primary.kind !== "generate" ? genButton("secondary", "Generate new version") : null;

  return (
    <section id="approval" aria-labelledby="approval-h" className="dash-card mb-6 scroll-mt-20 overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 p-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="approval-h" className="flex flex-wrap items-center gap-2 text-base font-semibold">
            Report versions and approval
            {latest && <Badge>v{latest.version}</Badge>}
            {latest?.approval && <Badge tone={APPROVAL_DECISIONS[latest.approval.decision].tone}>{APPROVAL_DECISIONS[latest.approval.decision].label}</Badge>}
          </h2>
          <p className="text-sm text-text-muted">
            {STATE_TEXT[model.state]} Formats: {outputFormats.map((f) => f.toUpperCase()).join(", ")}.
          </p>
          {detail && (
            <p className="text-sm text-text-muted">
              Requested {formatDateTime(detail.requested_at)}
              {detail.requester && <> by {detail.requester}</>}
              {detail.decided_at && (
                <>
                  {" "}
                  · decided {formatDateTime(detail.decided_at)}
                  {detail.decider && <> by {detail.decider}</>}
                </>
              )}
            </p>
          )}
        </div>
        <div className="flex w-full flex-col gap-1 sm:w-auto sm:items-end">
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            {secondaryGenerate}
            {main}
          </div>
          {primary.hint && (
            <p id="primary-why" className="max-w-80 text-xs text-text-muted sm:text-right">
              {primary.hint}
            </p>
          )}
          {aiOpen > 0 && editable && (
            <p className="flex flex-wrap items-center gap-x-2 text-xs sm:justify-end">
              <span className="font-medium text-warning">
                {aiOpen} AI {aiOpen === 1 ? "box" : "boxes"} not reviewed
              </span>
              <button type="button" onClick={openFirstAi} className="inline-flex min-h-11 items-center font-medium text-primary hover:underline sm:min-h-7">
                Review
              </button>
            </p>
          )}
        </div>
      </div>

      {(gen.busy || gen.ui.status === "error" || (gen.ui.status === "done" && arrived)) && (
        <div className="space-y-2 border-t border-border px-4 py-3">
          {gen.ui.status === "running" && <BuildProgressView progress={gen.ui.progress} mode="generate" note="Built in this browser: keep this page open." />}
          {gen.ui.status === "done" && (
            <p className="text-sm font-medium text-success" role="status">
              ✓ Version {gen.ui.version} generated.
              {primary.kind === "request" || primary.kind === "approve_own" ? (
                <>
                  {" "}
                  Next:{" "}
                  <button type="button" className="underline hover:no-underline" onClick={focusPrimary}>
                    {primary.label}
                  </button>
                </>
              ) : null}
            </p>
          )}
          {gen.ui.status === "error" && <InlineAlert tone="danger" title="Not generated">{gen.ui.message}</InlineAlert>}
          {(gen.ui.status === "done" || gen.ui.status === "error") && gen.ui.warnings.length > 0 && (
            <BuildWarnings warnings={gen.ui.warnings} sections={sections} onSection={(k) => gotoSection(k)} />
          )}
        </div>
      )}

      {showReadiness && (
        <div className="border-t border-border px-4 py-3">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">Ready for approval?</h3>
          <Readiness items={readiness} />
          <GapItems />
        </div>
      )}

      {detail?.comments && (
        <div className="border-t border-border px-4 py-3">
          <InlineAlert tone={latest?.approval?.decision === "changes_requested" ? "warning" : "info"} title="Orchestrator's comment">
            <span className="whitespace-pre-wrap">{detail.comments}</span>
          </InlineAlert>
        </div>
      )}

      <details open={showVersions} onToggle={(e) => setShowVersions((e.target as HTMLDetailsElement).open)} className="border-t border-border px-4 py-2">
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium sm:min-h-9">Versions ({versions.length})</summary>
        {versions.length === 0 ? (
          <p className="py-2 text-sm text-text-muted">No version yet</p>
        ) : (
          <ul className="divide-y divide-border pb-2">
            {versions.map((v) => (
              <li key={v.id} className={`flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm ${v.version === justGenerated ? "animate-slide-up" : ""}`}>
                <span className="w-10 font-semibold tabular-nums">v{v.version}</span>
                <span className="min-w-0 flex-1 text-text-muted">
                  {formatDateTime(v.created_at)} · {v.origin === "generated" ? "Generated" : "Uploaded"}
                  {v.creator && <> by {v.creator}</>}
                  {v.notes && <span className="block whitespace-pre-wrap break-words text-text">{v.notes}</span>}
                </span>
                <span className="flex gap-3">
                  {v.files.filter((f) => isReportFormat(f.format)).map((f) => (
                    <a key={f.format} href={reportFileHref(v.id, f.format)} className="inline-flex min-h-11 items-center text-primary hover:underline sm:min-h-8">
                      {isReportFormat(f.format) ? FORMAT_LABEL[f.format] : f.format}
                    </a>
                  ))}
                </span>
                {v.approval ? (
                  <Badge tone={APPROVAL_DECISIONS[v.approval.decision].tone}>{APPROVAL_DECISIONS[v.approval.decision].label}</Badge>
                ) : (
                  <span className="text-xs text-text-muted">Not sent for approval</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  );
}
