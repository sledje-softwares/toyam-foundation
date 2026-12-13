import { farText, MOCKED_TEXT, MOCKED_TITLE, FAR_TITLE, flagsSummary, type LocationCheck, type LocationFlags } from "@/lib/location-checks";

/** D88: staff-only warnings under the location line of a camera file (fake GPS, network far away). Nothing when clean. */
export function LocationCheckBlock({ check }: { check: LocationCheck | null | undefined }) {
  if (!check || (!check.mocked && !check.networkFar)) return null;
  return (
    <div data-testid="location-check" className="mt-2 space-y-1.5">
      {check.mocked && (
        <p className="rounded-md border border-red-200 bg-danger-soft px-2.5 py-1.5 text-sm leading-snug text-danger">
          <span aria-hidden="true">⚠ </span>
          <strong className="font-medium">{MOCKED_TITLE}</strong> · {MOCKED_TEXT}
        </p>
      )}
      {check.networkFar && (
        <p className="rounded-md border border-amber-200 bg-warning-soft px-2.5 py-1.5 text-sm leading-snug text-warning">
          <span aria-hidden="true">⚠ </span>
          <strong className="font-medium">{FAR_TITLE}</strong> · {farText(check)}
        </p>
      )}
    </div>
  );
}

/**
 * One line at the top of the evidence board / report files panel when files carry a location check. "Show these files"
 * toggles the list down to them. Renders nothing when both counts are 0.
 */
export function LocationFlagsSummary({ flags, active, onToggle }: { flags: LocationFlags | null | undefined; active: boolean; onToggle: () => void }) {
  const text = flags ? flagsSummary(flags) : null;
  if (!text) return null;
  return (
    <div data-testid="location-flags" role="note" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-amber-200 bg-warning-soft px-3 py-2 text-sm text-warning">
      <span className="min-w-0 flex-1 font-medium">{text}</span>
      <button
        type="button"
        aria-pressed={active}
        onClick={onToggle}
        className="inline-flex min-h-11 items-center font-medium underline underline-offset-2 hover:no-underline sm:min-h-8"
      >
        {active ? "Show all files" : "Show these files"}
      </button>
    </div>
  );
}
