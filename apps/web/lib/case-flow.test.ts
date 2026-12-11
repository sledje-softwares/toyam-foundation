import { describe, expect, it } from "vitest";
import {
  cardActions,
  caseMenuItems,
  caseStepper,
  defaultOperator,
  headerAction,
  nextStep,
  regionMatches,
  searchOperators,
  showNextStepCard,
  splitByPlace,
  stepCountLabel,
  stepIndex,
  suggestionReason,
  type FlowTask,
  type NextStepInput,
  type OperatorChoice,
} from "./case-flow";

const NOW = new Date("2026-11-28T06:00:00Z");

describe("stepper", () => {
  it("maps every case status onto the seven steps", () => {
    expect(stepIndex("received", null)).toBe(0);
    expect(stepIndex("intake_confirmed", null)).toBe(0);
    expect(stepIndex("assigned", null)).toBe(1);
    expect(stepIndex("field_in_progress", null)).toBe(2);
    expect(stepIndex("office_review", null)).toBe(3);
    expect(stepIndex("orchestrator_review", "pending")).toBe(4);
    expect(stepIndex("orchestrator_review", "changes_requested")).toBe(4);
    expect(stepIndex("orchestrator_review", "approved")).toBe(5);
    expect(stepIndex("submitted", "approved")).toBe(6);
    expect(stepIndex("closed", null)).toBe(6);
    expect(stepIndex("cancelled", null)).toBe(-1);
  });

  it("marks earlier steps done, the current one current and the rest upcoming", () => {
    const s = caseStepper("field_in_progress");
    expect(s.steps.map((x) => x.state)).toEqual(["done", "done", "current", "upcoming", "upcoming", "upcoming", "upcoming"]);
    expect(s.ended).toBeNull();
    expect(stepCountLabel(s)).toBe("3 of 7");
  });

  it("shows a closed case as all done and a cancelled one as ended", () => {
    const closed = caseStepper("closed");
    expect(closed.steps.every((x) => x.state === "done")).toBe(true);
    expect(closed.ended).toBe("closed");
    const cancelled = caseStepper("cancelled");
    expect(cancelled.ended).toBe("cancelled");
    expect(cancelled.steps.every((x) => x.state === "upcoming")).toBe(true);
    expect(stepCountLabel(cancelled)).toBe("");
  });
});

const task = (over: Partial<FlowTask> = {}): FlowTask => ({
  id: "t1",
  title: "Garage visit",
  status: "in_progress",
  due_at: null,
  assignee: "Ravi",
  checklist: { done: 2, total: 5, mandatoryMissing: 1 },
  files: 4,
  ...over,
});

const input = (over: Partial<NextStepInput> = {}): NextStepInput => ({
  caseRef: "INV-2026-000007",
  status: "assigned",
  role: "office",
  hasOwner: true,
  isOwner: true,
  latestDecision: null,
  tasks: [],
  filesOnPhones: 0,
  due: { kind: "on_track", label: "Due in 10 d" },
  now: NOW,
  ...over,
});

describe("next step", () => {
  it("asks for field work on an assigned case with no task", () => {
    const n = nextStep(input());
    expect(n.title).toBe("Assign field work");
    expect(n.actions[0]).toMatchObject({ kind: "link", label: "Assign field work", href: "/tasks/new?case=INV-2026-000007", variant: "primary" });
  });

  it("offers no actions to someone who cannot act on the case", () => {
    const n = nextStep(input({ isOwner: false }));
    expect(n.actions).toEqual([]);
  });

  it("shows task progress, files and a complete action while field work is open", () => {
    const n = nextStep(input({ status: "field_in_progress", tasks: [task()] }));
    expect(n.title).toBe("Ravi is collecting evidence");
    expect(n.progress).toEqual([{ label: "Checklist", done: 2, total: 5 }]);
    expect(n.description).toContain("4 files received");
    expect(n.actions.map((a) => a.kind)).toEqual(["link", "complete_task"]);
    expect(n.actions[1]).toMatchObject({ taskId: "t1", mandatoryMissing: 1 });
    expect(n.warnings).toContain("1 required checklist item not collected yet.");
  });

  it("picks the open task due first and counts the others", () => {
    const n = nextStep(
      input({
        status: "field_in_progress",
        tasks: [task({ id: "a", title: "Late", due_at: "2026-12-05T00:00:00Z" }), task({ id: "b", title: "Soon", due_at: "2026-11-29T00:00:00Z", status: "pending" })],
      }),
    );
    expect(n.title).toBe("Waiting for Ravi to start");
    expect(n.description).toContain("“Soon”");
    expect(n.description).toContain("+1 more open task");
  });

  it("warns about an overdue task, an overdue case and files on phones", () => {
    const n = nextStep(
      input({
        status: "field_in_progress",
        tasks: [task({ due_at: "2026-11-27T00:00:00Z", checklist: null })],
        due: { kind: "overdue", label: "Overdue 2 d" },
        filesOnPhones: 3,
      }),
    );
    expect(n.warnings).toEqual([
      "Overdue 2 d against the insurer's turnaround time.",
      "3 files still on an operator's phone; they arrive when the phone is online.",
      "The field task “Garage visit” is past its due time.",
    ]);
  });

  it("points to the report in office review", () => {
    const n = nextStep(input({ status: "office_review", tasks: [task({ status: "completed" })] }));
    expect(n.title).toBe("Write the report");
    expect(n.actions[0]).toMatchObject({ href: "/reports/INV-2026-000007", label: "Open the report" });
    expect(n.actions[1]).toMatchObject({ label: "Request re-investigation" });
  });

  it("waits for the orchestrator, who sees review and approve", () => {
    expect(nextStep(input({ status: "orchestrator_review", latestDecision: "pending" })).title).toBe("Waiting for the orchestrator");
    const o = nextStep(input({ status: "orchestrator_review", latestDecision: "pending", role: "orchestrator", isOwner: false }));
    expect(o.title).toBe("Review and approve the report");
    expect(o.actions[0]).toMatchObject({ label: "Review and approve", variant: "primary" });
  });

  it("sends an approved report and handles requested changes", () => {
    expect(nextStep(input({ status: "orchestrator_review", latestDecision: "approved" })).actions[0]).toMatchObject({ label: "Send to insurer" });
    expect(nextStep(input({ status: "orchestrator_review", latestDecision: "changes_requested" })).title).toBe("Make the requested changes");
  });

  it("covers submitted, closed, cancelled and unowned cases", () => {
    expect(nextStep(input({ status: "submitted" })).actions[0]).toMatchObject({ href: "/submissions" });
    expect(nextStep(input({ status: "closed" })).title).toBe("Case closed");
    expect(nextStep(input({ status: "cancelled", due: { kind: "overdue", label: "Overdue 1 d" } })).warnings).toEqual([]);
    const un = nextStep(input({ status: "received", hasOwner: false, isOwner: false, role: "admin" }));
    expect(un.actions[0]).toMatchObject({ href: "/cases/INV-2026-000007#assignment" });
    expect(un.title).toBe("Assign an owner");
    expect(nextStep(input({ status: "received", hasOwner: false, isOwner: false })).actions).toEqual([]);
  });
});

describe("case header actions", () => {
  const menu = (over: Partial<NextStepInput> = {}, hasTasks = true) => {
    const i = input(over);
    const primary = headerAction(nextStep(i));
    return { primary, items: caseMenuItems({ ...i, hasTasks }, primary) };
  };

  it("puts the stage's action in the header", () => {
    expect(headerAction(nextStep(input()))).toMatchObject({ label: "Assign field work", variant: "primary" });
    expect(headerAction(nextStep(input({ status: "field_in_progress", tasks: [task()] })))).toMatchObject({ label: "View task", href: "/tasks/t1" });
    expect(headerAction(nextStep(input({ status: "office_review", tasks: [task({ status: "completed" })] })))).toMatchObject({ label: "Open the report" });
    expect(headerAction(nextStep(input({ status: "orchestrator_review", latestDecision: "pending" })))).toMatchObject({ label: "View report", variant: "secondary" });
    expect(headerAction(nextStep(input({ status: "orchestrator_review", latestDecision: "pending", role: "orchestrator", isOwner: false })))).toMatchObject({
      label: "Review and approve",
      variant: "primary",
    });
    expect(headerAction(nextStep(input({ status: "orchestrator_review", latestDecision: "approved" })))).toMatchObject({ label: "Send to insurer" });
    expect(headerAction(nextStep(input({ status: "cancelled" })))).toBeNull();
  });

  it("moves secondary case actions into the menu without repeating the header button", () => {
    // Assigned, no task yet: the header assigns field work, so the menu does not.
    expect(menu({}, false).items).toEqual([]);
    expect(menu({ status: "office_review", tasks: [task({ status: "completed" })] }).items.map((i) => i.label)).toEqual([
      "Assign another field task",
      "Request re-investigation",
    ]);
    expect(menu({ status: "office_review", role: "orchestrator", isOwner: false, tasks: [task({ status: "completed" })] }).items.map((i) => i.label)).toEqual([
      "Assign another field task",
      "Request re-investigation",
      "Reassign owner",
    ]);
    // Unowned: the header button already goes to the assignment.
    expect(menu({ status: "received", hasOwner: false, isOwner: false, role: "admin" }, false).items.map((i) => i.label)).toEqual(["Assign field task"]);
    expect(menu({ status: "submitted", role: "admin" }).items).toEqual([]);
    expect(menu({ isOwner: false }).items).toEqual([]);
  });

  it("keeps only the card's own buttons", () => {
    const step = nextStep(input({ status: "office_review", tasks: [task({ status: "completed" })] }));
    const primary = headerAction(step);
    const items = caseMenuItems({ ...input({ status: "office_review" }), hasTasks: true }, primary);
    expect(cardActions(step, primary, items)).toEqual([]);
    const field = nextStep(input({ status: "field_in_progress", tasks: [task()] }));
    expect(cardActions(field, headerAction(field), []).map((a) => a.kind)).toEqual(["complete_task"]);
  });
});

describe("next step card on the overview", () => {
  // What the case page computes: the card's own buttons after the header button and the ⋮ menu took theirs.
  const card = (over: Partial<NextStepInput> = {}, hasTasks = true) => {
    const i = input(over);
    const step = nextStep(i);
    const primary = headerAction(step);
    const actions = cardActions(step, primary, caseMenuItems({ ...i, hasTasks }, primary));
    return { step, actions, show: showNextStepCard(step, actions, primary, i.status) };
  };
  const done = [task({ status: "completed" })];

  it("is omitted when it only repeats the header button", () => {
    expect(card({ status: "office_review", tasks: done }).show).toBe(false);
    expect(card({ status: "orchestrator_review", latestDecision: "pending", tasks: done }).show).toBe(false);
    expect(card({ status: "orchestrator_review", latestDecision: "pending", role: "orchestrator", isOwner: false, tasks: done }).show).toBe(false);
    expect(card({ status: "orchestrator_review", latestDecision: "approved", tasks: done }).show).toBe(false);
    expect(card({ status: "orchestrator_review", latestDecision: "changes_requested", tasks: done }).show).toBe(false);
    expect(card({ status: "closed", tasks: done }).show).toBe(false);
    expect(card({ status: "cancelled" }).show).toBe(false);
  });

  it("shows field progress and the Mark complete button while field work is open", () => {
    const c = card({ status: "field_in_progress", tasks: [task({ checklist: { done: 2, total: 5, mandatoryMissing: 0 } })] });
    expect(c.show).toBe(true);
    expect(c.step.progress).toHaveLength(1);
    expect(c.actions.map((a) => a.kind)).toEqual(["complete_task"]);
    // A viewer who cannot act still sees the progress.
    expect(card({ status: "field_in_progress", isOwner: false, tasks: [task()] }).show).toBe(true);
  });

  it("shows warnings: overdue, files on phones, the reason changes were requested", () => {
    expect(card({ status: "office_review", tasks: done, due: { kind: "overdue", label: "Overdue 2 d" } }).show).toBe(true);
    expect(card({ status: "office_review", tasks: done, filesOnPhones: 2 }).show).toBe(true);
    const ch = card({ status: "orchestrator_review", latestDecision: "changes_requested", changesReason: " Add the garage photos. ", tasks: done });
    expect(ch.show).toBe(true);
    expect(ch.step.warnings).toEqual(["Changes requested: “Add the garage photos.”"]);
    expect(card({ status: "orchestrator_review", latestDecision: "changes_requested", changesReason: "  ", tasks: done }).step.warnings).toEqual([]);
  });

  it("shows an action of its own: Start the report beside Assign field work", () => {
    const c = card({}, false);
    expect(c.show).toBe(true);
    expect(c.actions.map((a) => a.kind === "link" && a.label)).toEqual(["Start the report"]);
  });

  it("stays when the header has no button: the card is the only guidance", () => {
    expect(card({ status: "received", hasOwner: false, isOwner: false }, false).show).toBe(true);
  });
});

describe("default operator", () => {
  const op = (over: Partial<OperatorChoice>): OperatorChoice => ({ id: "x", full_name: "X", region: null, open_tasks: 0, availability: null, ...over });

  it("matches a region as a whole word in any case", () => {
    expect(regionMatches("Pune", "Test Garage, pune 411001")).toBe(true);
    expect(regionMatches("Pune", "Punekar Road")).toBe(false);
    expect(regionMatches(null, "Pune")).toBe(false);
    expect(regionMatches("Navi Mumbai", "Vashi, Navi Mumbai")).toBe(true);
  });

  it("matches an operator's state by name or PIN code in the case's address", () => {
    expect(regionMatches("Maharashtra", "Flat 4, Hadapsar, Pune, Maharashtra 411028")).toBe(true);
    expect(regionMatches("Maharashtra", "Garage, Hadapsar, Pune 411028")).toBe(true);
    expect(regionMatches("Madhya Pradesh", "Garage, Hadapsar, Pune 411028")).toBe(false);
    expect(regionMatches("Madhya Pradesh", "MP Nagar, Bhopal 462011")).toBe(true);
    expect(regionMatches("Odisha", "Cuttack, Orissa")).toBe(true);
    expect(regionMatches("Maharashtra", "")).toBe(false);
  });

  it("prefers available, then the region named in the case, then fewest open tasks", () => {
    const ops = [
      op({ id: "busy-pune", full_name: "A", region: "Pune", open_tasks: 4 }),
      op({ id: "free-bhopal", full_name: "B", region: "Bhopal", open_tasks: 0 }),
      op({ id: "away", full_name: "C", region: "Pune", open_tasks: 0, availability: "On leave" }),
    ];
    expect(defaultOperator(ops, "Garage in Pune")).toBe("busy-pune");
    expect(defaultOperator(ops, "")).toBe("free-bhopal");
    expect(suggestionReason(ops[0], ops, "Garage in Pune")).toBe("Suggested · in Pune");
    expect(suggestionReason(ops[1], ops, "")).toBe("Suggested · fewest open tasks");
  });

  it("falls back to name order and to nobody", () => {
    expect(defaultOperator([op({ id: "b", full_name: "Bina" }), op({ id: "a", full_name: "Anil" })])).toBe("a");
    expect(defaultOperator([])).toBe("");
  });
});

describe("operators split by the case's location", () => {
  it("heads the group with the canonical state", () => {
    const s = splitByPlace(
      [
        { id: "a", region: "maharashtra" },
        { id: "b", region: "Gujarat" },
      ],
      "Nashik 422001",
    );
    expect(s.near.map((o) => o.id)).toEqual(["a"]);
    expect(s.regions).toEqual(["Maharashtra"]);
  });

  const op = (id: string, region: string | null): OperatorChoice => ({ id, full_name: id, region, open_tasks: 0, availability: null });
  const ops = [op("a", "Pune"), op("b", "Jaipur"), op("c", "pune"), op("d", null), op("e", "Nagpur")];
  const ids = (xs: OperatorChoice[]) => xs.map((o) => o.id);

  it("lists operators of the named region first and the rest under more", () => {
    const s = splitByPlace(ops, "Garage, Shivaji Nagar, Pune 411005");
    expect(ids(s.near)).toEqual(["a", "c"]);
    expect(ids(s.others)).toEqual(["b", "d", "e"]);
    expect(s.regions).toEqual(["Pune"]);
  });

  it("keeps the chosen / suggested operator in the first group", () => {
    const s = splitByPlace(ops, "Pune", ["e", ""]);
    expect(ids(s.near)).toEqual(["a", "c", "e"]);
    expect(ids(s.others)).toEqual(["b", "d"]);
  });

  it("hides nobody when no region matches", () => {
    const s = splitByPlace(ops, "Bhopal", ["b"]);
    expect(s.near).toBe(ops);
    expect(s.others).toEqual([]);
    expect(s.regions).toEqual([]);
    expect(splitByPlace(ops, "").others).toEqual([]);
  });

  it("names every matched region once", () => {
    expect(splitByPlace(ops, "Pune to Nagpur").regions).toEqual(["Pune", "Nagpur"]);
  });
});

describe("operator search", () => {
  const op = (id: string, full_name: string, region: string | null = null): OperatorChoice => ({ id, full_name, region, open_tasks: 0, availability: null });
  const ops = [
    op("a", "Anil Verma", "Pune"),
    op("b", "Ramesh Kumar", "Jaipur"),
    op("c", "Vikram Singh", "Jaipur"),
    op("d", "Sonali Pāṭil", null),
  ];
  const ids = (q: string) => searchOperators(ops, q).map((o) => o.id);

  it("returns the list unchanged for an empty search", () => {
    expect(searchOperators(ops, "  ")).toBe(ops);
  });

  it("matches name or region, any case, every word", () => {
    expect(ids("JAIPUR")).toEqual(["b", "c"]);
    expect(ids("ram jai")).toEqual(["b", "c"]);
    expect(ids("ram pune")).toEqual([]);
  });

  it("puts word-start matches first, otherwise keeps the order", () => {
    // "ram" starts "Ramesh" but sits inside "Vikram".
    expect(ids("ram")).toEqual(["b", "c"]);
    expect(ids("kram")).toEqual(["c"]);
    expect(ids("si")).toEqual(["c"]);
    expect(searchOperators([op("x", "Kasim"), op("y", "Sita")], "si").map((o) => o.id)).toEqual(["y", "x"]);
  });

  it("ignores accents", () => {
    expect(ids("patil")).toEqual(["d"]);
  });
});
