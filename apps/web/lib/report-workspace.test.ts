import { describe, expect, it } from "vitest";
import type { ApprovalModel } from "./reports";
import {
  adjacentSectionKey,
  approvalCardMode,
  buildStages,
  generatedToast,
  initialSectionKey,
  isStale,
  lastChange,
  lockBanner,
  nextMissingRequired,
  overallProgress,
  primaryAction,
  readinessChecklist,
  sectionNavMeta,
  sectionSearch,
  sectionStatus,
  slimBarItems,
  slimGenerateReason,
  warningSection,
} from "./report-workspace";

const counts = (filled: number, total: number, requiredFilled: number, requiredTotal: number) => ({ filled, total, requiredFilled, requiredTotal });

describe("sectionStatus", () => {
  it("flags missing required fields", () => {
    expect(sectionStatus(counts(1, 4, 1, 3))).toEqual({ state: "missing", missing: 2, label: "2 required fields empty" });
    expect(sectionStatus(counts(0, 1, 0, 1)).label).toBe("1 required field empty");
  });
  it("is complete when every required field is filled", () => {
    expect(sectionStatus(counts(2, 4, 2, 2)).state).toBe("complete");
    expect(sectionStatus(counts(3, 3, 0, 0)).state).toBe("complete");
  });
  it("separates partly filled optional sections and empty ones", () => {
    expect(sectionStatus(counts(1, 3, 0, 0)).state).toBe("partial");
    expect(sectionStatus(counts(0, 3, 0, 0)).state).toBe("empty");
    expect(sectionStatus(counts(0, 0, 0, 0)).state).toBe("empty");
  });
});

describe("overallProgress", () => {
  it("counts required fields when there are any", () => {
    const p = overallProgress([counts(2, 4, 1, 2), counts(3, 3, 2, 2)]);
    expect(p).toMatchObject({ requiredFilled: 3, requiredTotal: 4, filled: 5, total: 7, percent: 75, text: "3 of 4 required filled" });
  });
  it("falls back to all fields, and to 100 % with nothing to fill", () => {
    expect(overallProgress([counts(1, 4, 0, 0)])).toMatchObject({ percent: 25, text: "1 of 4 fields filled" });
    expect(overallProgress([]).percent).toBe(100);
  });
});

describe("section navigation", () => {
  const secs = [
    { key: "a", fields: [{ key: "a1", required: true, value: "x" }, { key: "a2", required: true, value: "" }] },
    { key: "b", fields: [{ key: "b1", required: false, value: "" }] },
    { key: "c", fields: [{ key: "c1", required: true, value: " " }, { key: "c2", required: true, value: "" }] },
  ];

  it("moves to the previous / next section without wrapping", () => {
    expect(adjacentSectionKey(secs, "a", 1)).toBe("b");
    expect(adjacentSectionKey(secs, "c", 1)).toBeNull();
    expect(adjacentSectionKey(secs, "a", -1)).toBeNull();
    expect(adjacentSectionKey(secs, "c", -1)).toBe("b");
    expect(adjacentSectionKey(secs, "zz", 1)).toBe("a");
  });

  it("finds the next empty required field, wrapping around", () => {
    expect(nextMissingRequired(secs, "a")).toEqual({ sectionKey: "a", fieldKey: "a2" });
    expect(nextMissingRequired(secs, "a", "a2")).toEqual({ sectionKey: "c", fieldKey: "c1" });
    expect(nextMissingRequired(secs, "b")).toEqual({ sectionKey: "c", fieldKey: "c1" });
    expect(nextMissingRequired(secs, "c", "c1")).toEqual({ sectionKey: "c", fieldKey: "c2" });
    expect(nextMissingRequired(secs, "c", "c2")).toEqual({ sectionKey: "a", fieldKey: "a2" });
    expect(nextMissingRequired(secs, null)).toEqual({ sectionKey: "a", fieldKey: "a2" });
  });

  it("returns null when everything required is filled", () => {
    expect(nextMissingRequired([{ key: "a", fields: [{ key: "x", required: true, value: "1" }] }], "a")).toBeNull();
  });

  it("opens the requested section, else the first with something missing", () => {
    const s = [
      { key: "a", ...counts(1, 1, 1, 1) },
      { key: "b", ...counts(0, 1, 0, 1) },
    ];
    expect(initialSectionKey(s, "a")).toBe("a");
    expect(initialSectionKey(s, "nope")).toBe("b");
    expect(initialSectionKey(s, null)).toBe("b");
    expect(initialSectionKey([], null)).toBeNull();
  });

  it("builds the ?section= query keeping other params", () => {
    expect(sectionSearch("", "loss")).toBe("?section=loss");
    expect(sectionSearch("?section=a&x=1", "b")).toBe("?section=b&x=1");
  });
});

describe("readiness", () => {
  const base = { requiredMissing: 0, firstMissingSection: null, openTasks: 0, tasksHref: "/tasks?case=X", latest: { version: 2, created_at: "2026-11-20T10:00:00Z" }, lastValueChangeAt: "2026-11-20T09:00:00Z" };

  it("is all green when filled, no open task and generated after the last change", () => {
    expect(readinessChecklist(base).map((i) => i.ok)).toEqual([true, true, true]);
    expect(readinessChecklist(base)[2].label).toBe("Version 2 generated after the last change");
  });

  it("explains each problem with a way to fix it", () => {
    const items = readinessChecklist({ ...base, requiredMissing: 3, firstMissingSection: "loss", openTasks: 1, lastValueChangeAt: "2026-11-20T11:00:00Z" });
    expect(items[0]).toMatchObject({ ok: false, label: "3 required fields are empty", sectionKey: "loss" });
    expect(items[1]).toMatchObject({ ok: false, label: "1 field task is still open", href: "/tasks?case=X" });
    expect(items[2]).toMatchObject({ ok: false, label: "Values changed after version 2 was generated" });
    expect(readinessChecklist({ ...base, latest: null })[2]).toMatchObject({ ok: false, label: "No version generated yet" });
  });

  it("compares timestamps by time, not text", () => {
    expect(isStale({ version: 1, created_at: "2026-11-20T10:00:00+05:30" }, "2026-11-20T05:00:00Z")).toBe(true);
    expect(isStale({ version: 1, created_at: "2026-11-20T10:00:00Z" }, null)).toBe(false);
    expect(isStale(null, null)).toBe(true);
    expect(lastChange([null, "2026-11-20T10:00:00Z", "2026-11-20T15:00:00+05:30", undefined])).toBe("2026-11-20T10:00:00Z");
    expect(lastChange([])).toBeNull();
  });
});

describe("primaryAction", () => {
  const model = (over: Partial<ApprovalModel>): ApprovalModel => ({
    state: "not_requested",
    latest: { id: "r1", version: 1, approval: null },
    canRequest: true,
    oneStep: false,
    requestBlocked: null,
    canDecide: false,
    ...over,
  });

  it("starts with Generate", () => {
    expect(primaryAction({ editable: true, stale: true, approval: model({ state: "no_version", latest: null, canRequest: false, requestBlocked: "x" }) }).kind).toBe("generate");
  });
  it("asks to generate again after a change or a change request", () => {
    expect(primaryAction({ editable: true, stale: true, approval: model({}) })).toMatchObject({ kind: "generate", label: "Generate new version" });
    expect(primaryAction({ editable: true, stale: false, approval: model({ state: "changes_requested", canRequest: false, requestBlocked: "x" }) }).kind).toBe("generate");
  });
  it("then offers Request approval, or one-step approval for orchestrators", () => {
    expect(primaryAction({ editable: true, stale: false, approval: model({}) }).kind).toBe("request");
    expect(primaryAction({ editable: true, stale: false, approval: model({ oneStep: true }) }).kind).toBe("approve_own");
  });
  it("shows why a request is blocked", () => {
    expect(primaryAction({ editable: true, stale: false, approval: model({ canRequest: false, requestBlocked: "2 required fields are empty." }) })).toMatchObject({
      kind: "blocked",
      hint: "2 required fields are empty.",
    });
  });
  it("waits, decides, sends", () => {
    expect(primaryAction({ editable: false, stale: false, approval: model({ state: "pending", canRequest: false }) }).kind).toBe("waiting");
    expect(primaryAction({ editable: false, stale: false, approval: model({ state: "pending", canRequest: false, canDecide: true }) }).kind).toBe("decide");
    expect(primaryAction({ editable: false, stale: false, approval: model({ state: "approved", canRequest: false }) }).kind).toBe("send");
    expect(primaryAction({ editable: true, stale: false, approval: model({ state: "not_required", canRequest: false }) }).kind).toBe("send");
    expect(primaryAction({ editable: true, stale: true, approval: model({ state: "not_required", canRequest: false }) }).kind).toBe("generate");
  });
  it("words the toast after Generate by the next step", () => {
    expect(generatedToast(3, "request")).toEqual({ message: "Version 3 generated", action: "Request approval" });
    expect(generatedToast(3, "blocked").action).toBeNull();
  });
});

describe("lockBanner", () => {
  const base = { role: "office" as const, ownsCase: true, status: "office_review" as const, approvalState: "not_requested" as const, latestVersion: 2, owner: "Asha" };
  it("is empty while editable", () => {
    expect(lockBanner(base)).toBeNull();
  });
  it("explains the lock and what unlocks it", () => {
    expect(lockBanner({ ...base, status: "orchestrator_review", approvalState: "pending" })).toMatchObject({
      title: "Values locked: waiting for approval",
      unlock: "They unlock when the orchestrator requests changes.",
    });
    expect(lockBanner({ ...base, status: "orchestrator_review", approvalState: "approved" })?.title).toBe("Values locked: approved");
    expect(lockBanner({ ...base, status: "submitted" })?.unlock).toMatch(/Submissions/);
    expect(lockBanner({ ...base, ownsCase: false })?.body).toBe("This case belongs to Asha.");
    expect(lockBanner({ ...base, status: "closed" })?.unlock).toBeNull();
  });
});

describe("buildStages", () => {
  it("walks the preview stages with a rising percentage", () => {
    const a = buildStages({ phase: "preparing" }, "preview");
    expect(a.stages.map((s) => s.state)).toEqual(["active", "pending", "pending"]);
    const b = buildStages({ phase: "photos", done: 3, total: 6 }, "preview");
    expect(b.stages[1]).toMatchObject({ state: "active", detail: "3/6", label: "Fetching images" });
    const c = buildStages({ phase: "pdf" }, "preview");
    expect(c.stages.map((s) => s.state)).toEqual(["done", "done", "active"]);
    expect(a.percent).toBeLessThan(b.percent);
    expect(b.percent).toBeLessThan(c.percent);
    expect(c.percent).toBeLessThan(100);
    expect(buildStages("done", "preview").percent).toBe(100);
    expect(buildStages("done", "preview").stages.every((s) => s.state === "done")).toBe(true);
  });
  it("adds the Word file and the upload when generating", () => {
    const g = buildStages({ phase: "uploading" }, "generate");
    expect(g.stages.map((s) => s.key)).toEqual(["values", "images", "pdf", "docx", "upload"]);
    expect(g.stages[4].state).toBe("active");
    expect(g.percent).toBeGreaterThan(90);
  });
});

describe("warningSection", () => {
  const sections = [
    { key: "spot", title: "Spot", fields: [{ key: "spot_notes" }] },
    { key: "spot_visit", title: "Spot visit", fields: [{ key: "visit_date" }] },
    { key: "garage", title: "Garage", fields: [] },
  ];
  it("finds the section from a photo or masking warning", () => {
    expect(warningSection('Photo "Front" (Spot visit): the file could not be read; an empty box…', sections)).toBe("spot_visit");
    expect(warningSection('Photo "Front" (Spot): not available', sections)).toBe("spot");
    expect(warningSection('Aadhaar masking: Photo "ID" (Garage) could not be masked', sections)).toBe("garage");
  });
  it("finds the section from a field key", () => {
    expect(warningSection('field "visit_date" is not in the case data', sections)).toBe("spot_visit");
  });
  it("returns null when it cannot tell", () => {
    expect(warningSection('asset "logo" was not supplied', sections)).toBeNull();
  });
});

describe("section list line", () => {
  it("is empty for an untouched section with nothing required left", () => {
    expect(sectionNavMeta(counts(0, 4, 0, 0))).toBeNull();
    expect(sectionNavMeta(counts(0, 0, 0, 0))).toBeNull();
  });
  it("shows the filled count once something is entered, and the required fields left", () => {
    expect(sectionNavMeta(counts(2, 4, 0, 0))).toEqual({ filled: "2/4 filled", missing: 0 });
    expect(sectionNavMeta(counts(0, 5, 0, 1))).toEqual({ filled: "0/5 filled", missing: 1 });
    expect(sectionNavMeta(counts(10, 11, 2, 2))).toEqual({ filled: "10/11 filled", missing: 0 });
  });
});

describe("approval card mode and slim bar", () => {
  it("is slim only while required fields are empty and no version exists", () => {
    expect(approvalCardMode({ requiredMissing: 5, versions: 0 })).toBe("slim");
    expect(approvalCardMode({ requiredMissing: 0, versions: 0 })).toBe("full");
    expect(approvalCardMode({ requiredMissing: 5, versions: 1 })).toBe("full");
  });

  it("lists the required fields left and open field work", () => {
    const base = { tasksHref: "/cases/X#tasks-h" };
    expect(slimBarItems({ ...base, requiredMissing: 5, firstMissingSection: "basic", openTasks: 0 })).toEqual([
      { id: "required", text: "5 required fields left", section: "basic", href: null, actionLabel: "Go to first" },
    ]);
    const two = slimBarItems({ ...base, requiredMissing: 1, firstMissingSection: null, openTasks: 1 });
    expect(two.map((i) => i.text)).toEqual(["1 required field left", "1 field task open"]);
    expect(two[0].actionLabel).toBeNull();
    expect(two[1]).toMatchObject({ href: "/cases/X#tasks-h", actionLabel: "See tasks" });
    expect(slimBarItems({ ...base, requiredMissing: 0, firstMissingSection: null, openTasks: 2 }).map((i) => i.text)).toEqual(["2 field tasks open"]);
  });

  it("says why Generate waits", () => {
    expect(slimGenerateReason(1)).toBe("Fill the required field first.");
    expect(slimGenerateReason(5)).toBe("Fill the required fields first.");
  });
});
