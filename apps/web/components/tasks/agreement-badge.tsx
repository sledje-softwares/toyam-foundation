/**
 * D85 "warn, don't block": a field executive whose joining agreement is not signed yet can still be given a task;
 * this small badge says so wherever one is assigned (operator cards on /tasks/new and in Reassign, /tasks/[id]).
 * Every staff role sees it (v_fe_onboarding_status carries no files or numbers).
 */
export function AgreementNotSigned() {
  return (
    <span
      className="inline-flex items-center rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning ring-1 ring-inset ring-amber-200/80"
      title="This field executive has not signed the joining agreement yet. You can still assign the task."
    >
      Agreement not signed
    </span>
  );
}
