import { describe, expect, it } from "vitest";
import {
  crosscheckCounts,
  findingForField,
  firstFieldOf,
  gapItems,
  groupMandatoryPending,
  mismatchBySection,
  threadAwaitingReply,
  type CrosscheckFinding,
  type GapData,
} from "./report-workspace";

const f = (over: Partial<CrosscheckFinding>): CrosscheckFinding => ({
  id: "a".repeat(64),
  group: "g",
  kind: "name",
  field_keys: ["insured_name"],
  status: "mismatch",
  values: [],
  reason: "r",
  decided_by: "rule",
  ...over,
});

const noGaps: GapData = { evidence: [], checklist: [], thread: null, judgementMissing: false, aiUnreviewed: [], placeholders: [] };

describe("cross-check helpers", () => {
  it("counts by status and ignores matches", () => {
    const c = crosscheckCounts([f({}), f({ status: "match" }), f({ status: "unconfirmed" }), f({ status: "acknowledged" }), f({})]);
    expect(c).toEqual({ mismatch: 2, unconfirmed: 1, acknowledged: 1 });
  });
  it("shows the worst finding for a field", () => {
    const list = [f({ id: "1", status: "acknowledged" }), f({ id: "2", status: "unconfirmed" }), f({ id: "3", status: "mismatch" })];
    expect(findingForField(list, "insured_name")?.id).toBe("3");
    expect(findingForField(list, "other")).toBeNull();
    expect(findingForField([f({ status: "match" })], "insured_name")).toBeNull();
  });
  it("counts open mismatches per section and finds the first field", () => {
    const sec = { insured_name: "s1", claimant: "s2" };
    const list = [f({ field_keys: ["insured_name", "claimant"] }), f({ status: "acknowledged" })];
    expect(mismatchBySection(list, sec)).toEqual({ s1: 1, s2: 1 });
    expect(firstFieldOf(list[0], sec)).toEqual({ section: "s1", field: "insured_name" });
    expect(firstFieldOf(f({ field_keys: ["nope"] }), sec)).toBeNull();
  });
});

describe("gapItems", () => {
  const base = { casePath: "/cases/INV-1", tasksHref: "/cases/INV-1#tasks-h" };
  it("is empty when nothing is missing", () => {
    expect(gapItems({ ...base, data: noGaps, crosscheck: { counts: { mismatch: 0, unconfirmed: 2, acknowledged: 0 }, first: null } })).toEqual([]);
  });
  it("lists every gap with where it is fixed, mismatches first", () => {
    const data: GapData = {
      evidence: [{ sectionKey: "spot", title: "Spot visit", categories: ["Spot photo", "Garage", "Other"] }],
      checklist: [{ taskId: "t1", taskTitle: "Visit", count: 2 }],
      thread: { since: "2026-11-30T10:00:00Z" },
      judgementMissing: true,
      aiUnreviewed: [
        { sectionKey: "claim", fieldKey: "brief" },
        { sectionKey: "concl", fieldKey: "remarks" },
        { sectionKey: "concl", fieldKey: "final" },
      ],
      placeholders: [{ sectionKey: "concl", fieldKey: "remarks", label: "Remarks" }],
    };
    const items = gapItems({ ...base, data, crosscheck: { counts: { mismatch: 1, unconfirmed: 0, acknowledged: 0 }, first: { section: "ins", field: "insured_name" } } });
    expect(items.map((i) => i.id)).toEqual(["crosscheck", "judgement", "draft_review", "evidence", "checklist", "thread", "placeholders"]);
    expect(items[0]).toMatchObject({ sectionKey: "ins", fieldKey: "insured_name" });
    expect(items.find((i) => i.id === "evidence")).toMatchObject({ sectionKey: "spot", label: "Spot visit: no file yet (Spot photo, Garage…)" });
    expect(items.find((i) => i.id === "checklist")).toMatchObject({ href: "/tasks/t1", label: "2 mandatory checklist items not done" });
    expect(items.find((i) => i.id === "thread")?.href).toBe("/cases/INV-1/thread");
    expect(items.find((i) => i.id === "judgement")?.href).toBe("#judgement");
    // D71: one line for the unreviewed AI boxes, jumping to the first of them
    expect(items.find((i) => i.id === "draft_review")).toMatchObject({
      label: "3 AI boxes not reviewed",
      action: "Open the first",
      sectionKey: "claim",
      fieldKey: "brief",
      href: null,
    });
  });
  it("names a single unreviewed AI box and drops the line once all are reviewed", () => {
    const one = gapItems({ ...base, data: { ...noGaps, aiUnreviewed: [{ sectionKey: "s", fieldKey: "f" }] }, crosscheck: null });
    expect(one).toEqual([{ id: "draft_review", label: "1 AI box not reviewed", action: "Open it", sectionKey: "s", fieldKey: "f", href: null }]);
    expect(gapItems({ ...base, data: noGaps, crosscheck: null })).toEqual([]);
  });
  it("sends several tasks to the case's task list and skips the check line until it ran", () => {
    const data = { ...noGaps, checklist: [{ taskId: "a", taskTitle: "A", count: 1 }, { taskId: "b", taskTitle: "B", count: 1 }] };
    const items = gapItems({ ...base, data, crosscheck: null });
    expect(items).toHaveLength(1);
    expect(items[0].href).toBe(base.tasksHref);
  });
});

describe("gap data rules", () => {
  it("groups only pending mandatory items by task", () => {
    const rows = [
      { task_id: "a", is_mandatory: true, status: "pending" },
      { task_id: "a", is_mandatory: true, status: "pending" },
      { task_id: "a", is_mandatory: true, status: "captured" },
      { task_id: "b", is_mandatory: false, status: "pending" },
    ];
    expect(groupMandatoryPending(rows, { a: "Visit" })).toEqual([{ taskId: "a", taskTitle: "Visit", count: 2 }]);
  });
  const m = (t: string, role: string | null, over = {}) => ({ created_at: t, kind: "text", visibility: "all", withdrawn: false, senderRole: role, ...over });
  it("waits for a reply to the last office message the operator can see", () => {
    expect(threadAwaitingReply([m("2026-11-30T10:00:00Z", "office")])).toEqual({ since: "2026-11-30T10:00:00Z" });
    expect(threadAwaitingReply([m("2026-11-30T10:00:00Z", "office"), m("2026-11-30T11:00:00Z", "field")])).toBeNull();
    // a field message before the request does not answer it
    expect(threadAwaitingReply([m("2026-11-30T09:00:00Z", "field"), m("2026-11-30T10:00:00Z", "office")])).not.toBeNull();
    // staff-only, system and withdrawn messages are not requests
    expect(threadAwaitingReply([m("2026-11-30T10:00:00Z", "office", { visibility: "staff" })])).toBeNull();
    expect(threadAwaitingReply([m("2026-11-30T10:00:00Z", null, { kind: "system" })])).toBeNull();
    expect(threadAwaitingReply([m("2026-11-30T10:00:00Z", "office", { withdrawn: true })])).toBeNull();
    expect(threadAwaitingReply([])).toBeNull();
  });
});
