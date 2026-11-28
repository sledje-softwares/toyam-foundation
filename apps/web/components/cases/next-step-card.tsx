import { ButtonLink } from "@/components/ui";
import type { NextStep } from "@/lib/case-flow";
import { CompleteTaskButton } from "@/components/tasks/complete-task-button";

const TONES: Record<NextStep["tone"], { box: string; eyebrow: string }> = {
  primary: { box: "border-primary/40 bg-primary-soft", eyebrow: "text-primary" },
  info: { box: "border-blue-200 bg-surface", eyebrow: "text-primary" },
  success: { box: "border-green-300 bg-success-soft", eyebrow: "text-success" },
  warning: { box: "border-amber-300 bg-warning-soft", eyebrow: "text-warning" },
  neutral: { box: "border-border bg-surface", eyebrow: "text-text-muted" },
};

/**
 * "Next step" on a case: what to do now and the button for it, with progress and warnings (overdue, required
 * checklist items, files on phones). Derived by lib/case-flow.ts nextStep(); fades in on load.
 */
export function NextStepCard({ step, className = "" }: { step: NextStep; className?: string }) {
  const t = TONES[step.tone];
  return (
    <section
      aria-labelledby="next-step-h"
      className={`rounded-lg border p-4 shadow-sm transition duration-300 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none sm:p-5 ${t.box} ${className}`}
    >
      <p className={`text-xs font-semibold uppercase tracking-wide ${t.eyebrow}`}>Next step</p>
      <h2 id="next-step-h" className="mt-0.5 text-lg font-semibold">
        {step.title}
      </h2>
      <p className="mt-1 text-sm text-text-muted">{step.description}</p>

      {step.progress.length > 0 && (
        <ul className="mt-3 space-y-2">
          {step.progress.map((p) => {
            const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
            return (
              <li key={p.label} className="text-sm">
                <div className="flex justify-between">
                  <span>{p.label}</span>
                  <span className="tabular-nums text-text-muted">
                    {p.done}/{p.total}
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-label={p.label}
                  aria-valuemin={0}
                  aria-valuemax={p.total}
                  aria-valuenow={p.done}
                  className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200"
                >
                  <div className="h-full rounded-full bg-primary transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {step.warnings.length > 0 && (
        <ul className="mt-3 space-y-1 rounded border border-amber-300 bg-warning-soft px-3 py-2 text-sm text-warning">
          {step.warnings.map((w) => (
            <li key={w} className="flex gap-2">
              <span aria-hidden="true">!</span>
              <span>{w}</span>
            </li>
          ))}
        </ul>
      )}

      {step.actions.length > 0 && (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {step.actions.map((a) =>
            a.kind === "link" ? (
              <ButtonLink key={a.label} href={a.href} variant={a.variant} className="min-h-11 sm:min-h-9">
                {a.label}
              </ButtonLink>
            ) : (
              <CompleteTaskButton
                key={a.label}
                taskId={a.taskId}
                title={a.taskTitle}
                missingCount={a.mandatoryMissing}
                variant={a.variant}
              />
            ),
          )}
        </div>
      )}
    </section>
  );
}
