import { STEP_TITLES, STEPS, stepStates, type Step } from "@/lib/fe-agreement/status";

/** The four steps of a joining agreement; only the current one is open on the page. */
export function Stepper({ current }: { current: Step }) {
  const states = stepStates(current);
  return (
    <ol aria-label="Steps" className="grid grid-cols-4 gap-1 sm:gap-2">
      {STEPS.map((s, i) => {
        const st = states[s];
        return (
          <li
            key={s}
            aria-current={st === "current" ? "step" : undefined}
            className={`border-t-4 pt-2 text-xs sm:text-sm ${
              st === "current" ? "border-primary font-medium text-text" : st === "done" ? "border-green-600 text-text-muted" : "border-slate-200 text-text-muted"
            }`}
          >
            <span className="hidden sm:inline">{i + 1}. </span>
            {STEP_TITLES[s]}
            {st === "done" && <span className="sr-only"> (done)</span>}
          </li>
        );
      })}
    </ol>
  );
}
