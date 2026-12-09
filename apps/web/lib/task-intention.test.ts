import { describe, expect, it } from "vitest";
import {
  checklistIntention,
  INTENTION_MAX,
  intentionError,
  intentionGapLabel,
  intentionGaps,
  joinIntentions,
  normaliseIntention,
  VERDICT_LABEL,
} from "./task-intention";
import { intentionFromLabels } from "./evidence-item";
import { gapItems, type GapData } from "./report-workspace";
import { validateTaskForm, emptyTaskForm, readTaskForm } from "./tasks-form";
import { buildSavePayload, isDirty, validateChecklist, type EditorState } from "./checklists";

describe("task intention (D84): text rules", () => {
  it("normalises like the database: trimmed, LF line ends", () => {
    expect(normaliseIntention("  a\r\nb\rc  ")).toBe("a\nb\nc");
    expect(normaliseIntention(null)).toBe("");
  });
  it("allows empty and up to 1000 characters", () => {
    expect(intentionError("")).toBeNull();
    expect(intentionError("x".repeat(INTENTION_MAX))).toBeNull();
    expect(intentionError("x".repeat(INTENTION_MAX + 1))).toMatch(/at most 1000/);
  });
  it("joins several checklist defaults once each, blank line between, capped", () => {
    expect(joinIntentions(["Look at A.", null, " look at  a. ", "Read B."])).toBe("Look at A.\n\nRead B.");
    expect(joinIntentions([])).toBe("");
    const long = joinIntentions(["a".repeat(700), "b".repeat(700)]);
    expect(long.length).toBeLessThanOrEqual(INTENTION_MAX);
    expect(long).toBe("a".repeat(700));
  });
  it("pre-fills from the chosen checklist", () => {
    const lists = [{ id: "c1", intention: "Check the damage." }, { id: "c2", intention: null }];
    expect(checklistIntention(lists, "c1")).toBe("Check the damage.");
    expect(checklistIntention(lists, "c2")).toBe("");
    expect(checklistIntention(lists, "")).toBe("");
  });
});

describe("task intention (D84): the assign form", () => {
  const ctx = { now: new Date("2026-12-08T10:00:00Z"), operatorIds: new Set(["11111111-1111-4111-8111-111111111111"]), checklistIds: new Set<string>(), parentIds: new Set<string>() };
  const base = { ...emptyTaskForm("task"), case_id: "22222222-2222-4222-8222-222222222222", assignee_id: "11111111-1111-4111-8111-111111111111", kind: "initial", title: "Garage visit" };
  it("sends p_intention only when written", () => {
    expect(validateTaskForm(base, ctx).input).not.toHaveProperty("p_intention");
    expect(validateTaskForm({ ...base, intention: "Read the chassis no." }, ctx).input?.p_intention).toBe("Read the chassis no.");
  });
  it("refuses an over-long intention", () => {
    const r = validateTaskForm({ ...base, intention: "x".repeat(1001) }, ctx);
    expect(r.input).toBeNull();
    expect(r.errors.intention).toMatch(/1000/);
  });
  it("reads the box with its line breaks", () => {
    const fd = new FormData();
    fd.set("intention", "  one\r\ntwo  ");
    expect(readTaskForm(fd).intention).toBe("one\ntwo");
  });
});

describe("task intention (D84): checklist editor", () => {
  const s: EditorState = {
    id: null, version: null, name: "Motor OD", claim_type: "motor", insurer_id: "", intention: "  Check the story. ",
    items: [{ key: "k", id: null, description: "Vehicle photos", required_evidence_type: "photo", is_mandatory: true, camera_only: true, category_id: "", is_extra: false }],
  };
  it("saves the default trimmed ('' clears) and leaves it out when not loaded", () => {
    expect(buildSavePayload(s).default_intention).toBe("Check the story.");
    expect(buildSavePayload({ ...s, intention: "" }).default_intention).toBe("");
    expect(buildSavePayload({ ...s, intention: undefined })).not.toHaveProperty("default_intention");
  });
  it("counts a changed default as unsaved and checks its length", () => {
    expect(isDirty(s, { ...s, intention: "Other" })).toBe(true);
    expect(isDirty(s, { ...s, intention: "Check the story." })).toBe(false);
    expect(validateChecklist({ ...s, intention: "x".repeat(1001) }).fieldErrors.intention).toMatch(/1000/);
  });
});

describe("task intention (D84): AI answer and gap lines", () => {
  it("reads the newest LLM verdict, also from an inactive row, never from other sources", () => {
    expect(
      intentionFromLabels([
        { source: "llm", created_at: "2026-12-08T10:00:00Z", intention_answered: "no", intention_note: "Too dark." },
        { source: "llm", created_at: "2026-12-08T11:00:00Z", intention_answered: "partly", intention_note: " Rear damage fits. " },
        { source: "human", created_at: "2026-12-08T12:00:00Z", intention_answered: "yes" },
      ]),
    ).toEqual({ answered: "partly", note: "Rear damage fits." });
    expect(intentionFromLabels([{ source: "llm", created_at: "x", intention_answered: "maybe" }])).toBeNull();
    expect(VERDICT_LABEL.no.label).toMatch(/Does not show/);
  });

  const tasks = [
    { id: "t1", title: "Garage visit", status: "completed", intention: "Read chassis no." },
    { id: "t2", title: "Spot visit", status: "in_progress", intention: "Skid marks." },
    { id: "t3", title: "Hospital", status: "pending", intention: "Admission dates." },
    { id: "t4", title: "Answered", status: "completed", intention: "X." },
    { id: "t5", title: "Cancelled", status: "cancelled", intention: "X." },
    { id: "t6", title: "No intention", status: "pending", intention: null },
  ];
  const files = [
    { taskId: "t1", hasAiLabel: true, answered: "no" as const, note: "Chassis plate not visible." },
    { taskId: "t1", hasAiLabel: true, answered: "partly" as const, note: "Plate seen, number cut off." },
    { taskId: "t2", hasAiLabel: false, answered: null, note: null },
    { taskId: "t4", hasAiLabel: true, answered: "partly" as const, note: "x" },
    { taskId: "t4", hasAiLabel: true, answered: "yes" as const, note: "y" },
  ];

  it("flags tasks with no yes file: unanswered (partly notes first), waiting for the AI, no file yet", () => {
    const g = intentionGaps(tasks, files);
    expect(g.map((x) => [x.taskId, x.kind])).toEqual([["t1", "unanswered"], ["t2", "waiting"], ["t3", "no_files"]]);
    expect(g[0].notes).toEqual(["Plate seen, number cut off.", "Chassis plate not visible."]);
    expect(intentionGapLabel(g[1])).toBe("Spot visit: 1 file is still being checked by the AI");
    expect(intentionGapLabel(g[2])).toBe("Hospital: no file yet for what the task asked");
  });

  it("shows one advisory gap line per task, linking to the task, with the first note", () => {
    const data: GapData = { evidence: [], checklist: [], thread: null, judgementMissing: false, aiUnreviewed: [], placeholders: [], intention: intentionGaps(tasks, files) };
    const items = gapItems({ data, crosscheck: null, casePath: "/cases/X", tasksHref: "/tasks" }).filter((i) => i.id === "intention");
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ href: "/tasks/t1", action: "Open the task" });
    expect(items[0].label).toBe("Garage visit: no file answers what the task asked. AI: “Plate seen, number cut off.”");
  });
});
