import { assertPaise } from "./money";

export type AllocationCase = {
  case_id: string;
  /** Bill less what is already allocated; 0 when there is no bill. */
  outstanding_paise: number;
  has_bill: boolean;
};
export type AllocationLine = AllocationCase & { amount_paise: number };

export type LineIssue = { case_id: string; kind: "negative" | "exceeds_outstanding" | "no_bill"; severity: "error" | "warning"; message: string };
export type AllocationResult = {
  total_paise: number; // credited + TDS (gross settled)
  allocated_paise: number;
  on_account_paise: number; // remainder, >= 0
  over_paise: number; // how far allocations exceed the total, 0 when fine
  issues: LineIssue[];
  errors: string[]; // form-level errors
  ok: boolean; // no errors (warnings allowed)
};

export function computeAllocation(input: { credited_paise: number; tds_paise: number; lines: readonly AllocationLine[] }): AllocationResult {
  const total = assertPaise(input.credited_paise) + assertPaise(input.tds_paise);
  let allocated = 0;
  const issues: LineIssue[] = [];
  for (const l of input.lines) {
    assertPaise(l.amount_paise);
    if (l.amount_paise === 0) continue;
    if (l.amount_paise < 0) {
      issues.push({ case_id: l.case_id, kind: "negative", severity: "error", message: "The amount cannot be negative." });
      continue;
    }
    allocated += l.amount_paise;
    if (!l.has_bill) issues.push({ case_id: l.case_id, kind: "no_bill", severity: "warning", message: "This case has no bill yet; the amount is kept against it anyway." });
    else if (l.amount_paise > l.outstanding_paise) issues.push({ case_id: l.case_id, kind: "exceeds_outstanding", severity: "error", message: "More than this case still owes." });
  }
  const errors: string[] = [];
  if (input.credited_paise <= 0) errors.push("Enter the amount credited to the bank.");
  if (input.tds_paise < 0) errors.push("TDS cannot be negative.");
  const over = Math.max(0, allocated - total);
  if (over > 0) errors.push("The cases add up to more than the transfer.");
  for (const i of issues) if (i.severity === "error") errors.push(i.message);
  return {
    total_paise: total,
    allocated_paise: allocated,
    on_account_paise: Math.max(0, total - allocated),
    over_paise: over,
    issues,
    errors: [...new Set(errors)],
    ok: errors.length === 0,
  };
}

/** Fill cases in the given order (oldest first) with min(outstanding, what is left of `total`). Cases with nothing owed get 0. */
export function autoFillOldestFirst(total_paise: number, cases: readonly AllocationCase[]): AllocationLine[] {
  let left = Math.max(0, assertPaise(total_paise));
  return cases.map((c) => {
    const take = Math.min(left, Math.max(0, c.outstanding_paise));
    left -= take;
    return { ...c, amount_paise: take };
  });
}
