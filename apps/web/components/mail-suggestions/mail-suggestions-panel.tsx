"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { Button, Select, toast } from "@/components/ui";
import { AiIcon } from "@/components/reports/assist/rich-text";
import { formatDate } from "@/lib/format";
import type { MailJobState, MailSuggestion, OpenRow } from "@/lib/mail-suggestions";
import type { TaskActionResult } from "@/lib/tasks-actions";
import { addMailSuggestionAction, dismissMailSuggestionAction } from "./actions";

/** "AI" mark: the same sparkle as the report workspace, small, beside the section title. */
export function AiChip() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200 ring-inset">
      <AiIcon className="size-3" />
      AI
    </span>
  );
}

export function CategoryTag({ name }: { name: string }) {
  return <span className="shrink-0 rounded bg-slate-100 px-2 py-0.5 text-xs text-text-muted">{name}</span>;
}

/** Why the AI suggests it (quoted from the mail), and which mail when the case has several. */
export function SuggestionReason({ s, showMail }: { s: MailSuggestion; showMail: boolean }) {
  return (
    <>
      <p className="mt-0.5 text-xs text-text-muted">{s.reason}</p>
      {showMail && (
        <p className="mt-0.5 text-xs text-text-muted">
          From “{s.email_subject ?? "insurer mail"}”{s.email_received_at ? `, ${formatDate(s.email_received_at)}` : ""}
        </p>
      )}
    </>
  );
}

export const PENDING_TEXT = "AI suggestions from the insurer's mail will appear here once it has been read.";

export type PanelTask = { id: string; label: string };

function fd(o: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
}

function Decided({ suggestions, summary }: { suggestions: MailSuggestion[]; summary: string }) {
  const decided = suggestions.filter((s) => s.decision !== null);
  if (!summary) return null;
  return (
    <details className="details-animated mt-2 text-sm">
      <summary className="flex min-h-11 cursor-pointer items-center text-text-muted sm:min-h-8">{summary}</summary>
      <ul className="space-y-1 pb-1">
        {decided.map((s) => (
          <li key={s.id} className="text-text-muted">
            <span className="text-text">{s.action}</span>
            {" · "}
            {s.decision === "added" && s.task_id ? (
              <>
                added to{" "}
                <Link href={`/tasks/${s.task_id}`} className="text-primary underline hover:no-underline">
                  {s.task_title ?? "a task"}
                </Link>
              </>
            ) : (
              "dismissed"
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * D77 on the case page (`variant="case"`, its own card) and on /tasks/[id] (`variant="task"`, under the checklist):
 * the open suggestions with Add (to the chosen open task) and Dismiss, nothing ticked or added by itself (rule 5, D70).
 * `tasks` empty: no Add; on the case page the card points to Assign field work, where the suggestions are offered.
 */
export function MailSuggestionsPanel({
  variant,
  caseRef,
  rows,
  suggestions,
  decided,
  job,
  tasks,
  assignHref,
}: {
  variant: "case" | "task";
  caseRef: string;
  /** Open suggestions, offered first (lib/mail-suggestions openRows). */
  rows: OpenRow[];
  /** All suggestions of the case (decided ones for the summary, mails for "From …"). */
  suggestions: MailSuggestion[];
  /** "2 added · 1 dismissed" */
  decided: string;
  job: MailJobState;
  /** Open tasks the user may add items to (one on /tasks/[id]). */
  tasks: PanelTask[];
  /** Case page without an open task: where field work is assigned. */
  assignHref?: string;
}) {
  const [taskId, setTaskId] = useState(tasks[0]?.id ?? "");
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [, start] = useTransition();
  const showMail = new Set(suggestions.map((s) => s.email_id)).size > 1;
  const visible = rows.filter((r) => !gone.has(r.s.id));
  const target = tasks.find((t) => t.id === taskId) ?? tasks[0];

  const run = (id: string, call: () => Promise<TaskActionResult>, failTitle: string) => {
    setBusy(id);
    start(async () => {
      const res = await call();
      setBusy(null);
      if (res.error) {
        toast({ kind: "error", title: failTitle, message: res.error });
        return;
      }
      setGone((g) => new Set(g).add(id));
      toast({ kind: "success", message: res.message ?? "Done.", ...(res.action && variant === "case" && { action: res.action }) });
    });
  };
  const add = (s: MailSuggestion) =>
    target && run(s.id, () => addMailSuggestionAction(fd({ suggestion_id: s.id, task_id: target.id, case_ref: caseRef })), "The item was not added");
  const dismiss = (s: MailSuggestion) =>
    run(s.id, () => dismissMailSuggestionAction(fd({ suggestion_id: s.id, case_ref: caseRef })), "The suggestion was not dismissed");

  const Title = variant === "case" ? "h2" : "h3";
  const heading = (
    <div className="flex flex-wrap items-center gap-2">
      <Title id={`mail-sugg-${variant}`} className={variant === "case" ? "text-base font-semibold" : "text-sm font-semibold"}>
        Suggested from the insurer&apos;s mail
      </Title>
      <AiChip />
    </div>
  );

  let body: React.ReactNode;
  if (visible.length === 0) {
    const line =
      job === "pending"
        ? PENDING_TEXT
        : job === "failed" && variant === "case" && !decided
          ? "The AI could not read the insurer's mail. Plan the field work from the mail itself."
          : job === "done" && variant === "case" && suggestions.length === 0
            ? "The AI suggested no extra field work from the insurer's mail."
            : null;
    body = line ? <p className="mt-1 text-sm text-text-muted">{line}</p> : null;
  } else {
    body = (
      <>
        {variant === "case" &&
          (tasks.length > 1 ? (
            <label className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-text-muted">Add to</span>
              <Select className="w-auto max-w-full sm:min-w-64" value={target?.id ?? ""} onChange={(e) => setTaskId(e.target.value)} options={tasks.map((t) => ({ value: t.id, label: t.label }))} />
            </label>
          ) : tasks.length === 1 ? (
            <p className="mt-1 text-sm text-text-muted">Add puts the item on the checklist of {tasks[0].label}.</p>
          ) : assignHref ? (
            <p className="mt-1 text-sm text-text-muted">
              Choose them when you{" "}
              <Link href={assignHref} className="font-medium text-primary underline hover:no-underline">
                assign field work
              </Link>
              .
            </p>
          ) : null)}
        <ul className="mt-2 divide-y divide-border">
          {visible.map(({ s, covered }) => (
            <li key={s.id} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-start sm:gap-3">
              <div className="min-w-0 flex-1">
                <p className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-sm ${covered ? "text-text-muted" : "font-medium"}`}>
                  <span className="min-w-0 break-words">{s.action}</span>
                  {s.category_name && <CategoryTag name={s.category_name} />}
                </p>
                <SuggestionReason s={s} showMail={showMail} />
                {covered && (
                  <p className="mt-0.5 text-xs">
                    Already on {variant === "task" ? "this task" : covered.task_title}: “{covered.description}”
                  </p>
                )}
              </div>
              <div className="flex shrink-0 gap-1">
                {!covered && target && (
                  <Button variant="secondary" className="min-h-11 sm:min-h-8" disabled={busy !== null} onClick={() => add(s)} aria-label={`Add “${s.action}” to the task`}>
                    {busy === s.id ? "Adding…" : "Add"}
                  </Button>
                )}
                <Button variant="ghost" className="min-h-11 sm:min-h-8" disabled={busy !== null} onClick={() => dismiss(s)} aria-label={`Dismiss “${s.action}”`}>
                  Dismiss
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </>
    );
  }

  if (!body && !decided) return null;
  const content = (
    <>
      {heading}
      {body}
      <Decided suggestions={suggestions} summary={decided} />
    </>
  );
  return variant === "case" ? (
    <section aria-labelledby="mail-sugg-case" className="dash-card p-4 sm:p-5">
      {content}
    </section>
  ) : (
    <div aria-labelledby="mail-sugg-task" className="mt-4 border-t border-border pt-4" role="group">
      {content}
    </div>
  );
}
