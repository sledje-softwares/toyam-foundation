import type { Enums } from "@/lib/database.types";
import { caseStepper, stepCountLabel } from "@/lib/case-flow";

/**
 * Where the case is in the flow: Received → Assigned → In the field → Office review → Awaiting approval → Approved →
 * Submitted. Phones get the compact form (current step, "3 of 7" and a segmented bar).
 */
export function StatusStepper({
  status,
  latestDecision,
}: {
  status: Enums<"case_status">;
  latestDecision: Enums<"approval_decision"> | null;
}) {
  const s = caseStepper(status, latestDecision);

  if (s.ended === "cancelled") {
    return (
      <p className="mb-4 rounded border border-border bg-surface px-3 py-2 text-sm text-text-muted">
        <span className="font-medium text-danger">Cancelled.</span> This case left the normal flow.
      </p>
    );
  }

  const current = s.steps[s.current];
  return (
    <nav aria-label="Case progress" className="mb-4">
      {/* Phones: one line and a bar. */}
      <div className="lg:hidden">
        <p className="flex items-baseline justify-between gap-2 text-sm">
          <span>
            <span className="font-semibold">{s.ended === "closed" ? "Closed" : current?.label}</span>
            {s.ended !== "closed" && <span className="text-text-muted"> · step {stepCountLabel(s)}</span>}
          </span>
          {s.current + 1 < s.steps.length && s.ended === null && (
            <span className="truncate text-xs text-text-muted">Next: {s.steps[s.current + 1].label}</span>
          )}
        </p>
        <div className="mt-1.5 flex gap-1" aria-hidden="true">
          {s.steps.map((st) => (
            <span
              key={st.key}
              className={`h-1.5 flex-1 rounded-full ${st.state === "done" ? "bg-primary" : st.state === "current" ? "bg-primary/60" : "bg-slate-200"}`}
            />
          ))}
        </div>
      </div>

      {/* Tablets and up: every step. */}
      <ol className="hidden items-center lg:flex">
        {s.steps.map((st, i) => (
          <li key={st.key} className={`flex items-center ${i < s.steps.length - 1 ? "flex-1" : ""}`} aria-current={st.state === "current" ? "step" : undefined}>
            <span className="flex items-center gap-1.5 whitespace-nowrap text-xs">
              <span
                aria-hidden="true"
                className={`grid size-5 shrink-0 place-items-center rounded-full text-[10px] font-semibold ${
                  st.state === "done"
                    ? "bg-primary text-white"
                    : st.state === "current"
                      ? "bg-surface text-primary ring-2 ring-primary"
                      : "bg-slate-100 text-text-muted"
                }`}
              >
                {st.state === "done" ? "✓" : i + 1}
              </span>
              <span className={st.state === "current" ? "font-semibold text-primary" : st.state === "done" ? "text-text" : "text-text-muted"}>
                {st.label}
              </span>
              <span className="sr-only">{st.state === "done" ? " (done)" : st.state === "current" ? " (current step)" : ""}</span>
            </span>
            {i < s.steps.length - 1 && (
              <span aria-hidden="true" className={`mx-2 h-0.5 min-w-3 flex-1 rounded ${st.state === "done" ? "bg-primary" : "bg-slate-200"}`} />
            )}
          </li>
        ))}
      </ol>
      {s.ended === "closed" && <p className="mt-1 hidden text-xs text-text-muted lg:block">Closed after submission.</p>}
    </nav>
  );
}
