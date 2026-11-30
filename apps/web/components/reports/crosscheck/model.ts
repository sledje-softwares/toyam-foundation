import type { CrosscheckFinding } from "@/lib/report-workspace";

/** What the server action hands the browser (never throws; the page shows the message). */
export type CrosscheckRun =
  | { ok: true; findings: CrosscheckFinding[]; checkedAt: string; namesFailed: number }
  | { ok: false; code: string; message: string; retryAfter?: number };

export type AckResult = { ok: true } | { ok: false; message: string };

export type CrosscheckState =
  | { status: "idle" }
  | { status: "loading"; findings: CrosscheckFinding[]; checkedAt: string | null }
  | { status: "ready"; findings: CrosscheckFinding[]; checkedAt: string; namesFailed: number }
  | { status: "disabled" }
  | { status: "limited"; findings: CrosscheckFinding[]; checkedAt: string | null; retryAt: string | null }
  | { status: "error"; findings: CrosscheckFinding[]; checkedAt: string | null; message: string };

export function stateFindings(s: CrosscheckState): CrosscheckFinding[] {
  return s.status === "ready" || s.status === "loading" || s.status === "limited" || s.status === "error" ? s.findings : [];
}

/** Turns a function reply into the state shown; previous findings stay while a later run fails. */
export function stateAfter(prev: CrosscheckState, run: CrosscheckRun, now: Date = new Date()): CrosscheckState {
  const keep = stateFindings(prev);
  const keptAt = "checkedAt" in prev ? prev.checkedAt : null;
  if (run.ok) return { status: "ready", findings: run.findings, checkedAt: run.checkedAt, namesFailed: run.namesFailed };
  if (run.code === "assist_disabled") return { status: "disabled" };
  if (run.code === "rate_limited") {
    const retryAt = run.retryAfter ? new Date(now.getTime() + run.retryAfter * 1000).toISOString() : null;
    return { status: "limited", findings: keep, checkedAt: keptAt, retryAt };
  }
  return { status: "error", findings: keep, checkedAt: keptAt, message: run.message };
}

const MESSAGES: Record<string, string> = {
  rate_limited: "The fact check was asked too often. Try again in a little while.",
  budget_exhausted: "The fact check budget for this month is used up.",
  forbidden: "You cannot run the fact check on this case.",
  report_locked: "The report is locked.",
  not_found: "The case was not found.",
  unauthorized: "Sign in again to check facts.",
  upstream_error: "The name check did not answer. The rest was checked.",
  upstream_timeout: "The fact check took too long. Try again.",
};

export function runErrorMessage(code: string): string {
  return MESSAGES[code] ?? "The fact check could not run. Try again.";
}

/** "14:05" for a time today, "30 Nov, 14:05" otherwise (24-hour, as the rest of the page). */
export function checkedLabel(iso: string | null, now: Date = new Date()): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const same = d.toDateString() === now.toDateString();
  return same ? hm : `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })}, ${hm}`;
}

/** Kinds whose report value is a plain typed string, so "Use this value" can fill the input as is. */
const COPYABLE = new Set(["reg_no", "chassis_no", "engine_no", "policy_no", "claim_no", "name"]);
export function canUseValue(kind: string): boolean {
  return COPYABLE.has(kind);
}

/** Badge text per status (one strong amber element only for a mismatch). */
export function badgeText(f: Pick<CrosscheckFinding, "status" | "values">): string {
  switch (f.status) {
    case "mismatch":
      return "Check · values differ";
    case "unconfirmed":
      return "Not confirmed";
    default:
      return "Checked · fine";
  }
}
