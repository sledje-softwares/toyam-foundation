import { describe, expect, it } from "vitest";
import {
  decidedSummary,
  fromSeveralMails,
  linkRefs,
  mailJobState,
  newTaskRows,
  openRows,
  parseLinkRefs,
  resolveLinks,
  suggestionRowKey,
  taskOptionLabel,
  type MailSuggestion,
  type PickedItem,
} from "./mail-suggestions";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const sugg = (n: number, over: Partial<MailSuggestion> = {}): MailSuggestion => ({
  id: ID(n),
  action: `Action ${n}`,
  reason: `The mail says ${n}`,
  category_id: null,
  category_name: null,
  duplicate_of: null,
  decision: null,
  task_id: null,
  task_title: null,
  email_id: "mail-1",
  email_subject: "Claim 123",
  email_received_at: "2026-12-01T10:00:00Z",
  ...over,
});
const dup = (id: string, is_extra: boolean) => ({ id, description: `Item ${id}`, is_extra, checklist_id: "cl-1" });
const item = (id: string, is_extra: boolean, checked: boolean): PickedItem => ({ id, description: `Item ${id}`, is_extra, checked });

describe("mailJobState", () => {
  it("is pending while any job is queued or running (no time promised)", () => {
    expect(mailJobState([{ status: "done" }, { status: "queued" }])).toBe("pending");
    expect(mailJobState([{ status: "running" }])).toBe("pending");
  });
  it("done beats failed; failed alone; skipped or nothing is none", () => {
    expect(mailJobState([{ status: "failed" }, { status: "done" }])).toBe("done");
    expect(mailJobState([{ status: "failed" }])).toBe("failed");
    expect(mailJobState([{ status: "skipped" }])).toBe("none");
    expect(mailJobState([])).toBe("none");
  });
});

describe("decidedSummary / fromSeveralMails", () => {
  it("counts added and dismissed, empty when nothing was decided", () => {
    expect(decidedSummary([sugg(1), sugg(2)])).toBe("");
    expect(decidedSummary([sugg(1, { decision: "added" }), sugg(2, { decision: "added" }), sugg(3, { decision: "dismissed" }), sugg(4)])).toBe(
      "2 added · 1 dismissed",
    );
    expect(decidedSummary([sugg(1, { decision: "dismissed" })])).toBe("1 dismissed");
  });
  it("names the mail only when there are several", () => {
    expect(fromSeveralMails([sugg(1), sugg(2)])).toBe(false);
    expect(fromSeveralMails([sugg(1), sugg(2, { email_id: "mail-2" })])).toBe(true);
  });
});

describe("openRows (case page, /tasks/[id])", () => {
  const onTasks = [{ task_id: "t1", task_title: "Garage visit", source_template_item_id: "std-1", description: "RC book" }];
  it("leaves out decided suggestions, offers the rest, covered ones last", () => {
    const rows = openRows(
      [sugg(1, { duplicate_of: dup("std-1", false) }), sugg(2), sugg(3, { decision: "dismissed" }), sugg(4, { duplicate_of: dup("ex-9", true) })],
      onTasks,
    );
    expect(rows.map((r) => [r.s.id, r.covered?.task_title ?? null])).toEqual([
      [ID(2), null],
      [ID(4), null],
      [ID(1), "Garage visit"],
    ]);
    expect(rows[2].covered).toEqual({ task_id: "t1", task_title: "Garage visit", description: "RC book" });
  });
});

describe("newTaskRows (/tasks/new)", () => {
  const chosen = [item("std-1", false, true), item("std-2", false, false), item("ex-1", true, false)];
  it("a suggestion repeating a ticked standard item is already on the checklist", () => {
    expect(newTaskRows([sugg(1, { duplicate_of: dup("std-1", false) })], chosen)[0]).toMatchObject({ kind: "on_checklist", item: { id: "std-1" } });
  });
  it("one repeating an unticked standard item or an extra item ticks that item (never offered twice)", () => {
    const rows = newTaskRows([sugg(1, { duplicate_of: dup("std-2", false) }), sugg(2, { duplicate_of: dup("ex-1", true) })], chosen);
    expect(rows.map((r) => [r.kind, r.kind === "custom" ? null : r.item.id])).toEqual([
      ["item", "std-2"],
      ["item", "ex-1"],
    ]);
  });
  it("one with no duplicate, or repeating an item of another checklist, is its own item", () => {
    const rows = newTaskRows([sugg(1), sugg(2, { duplicate_of: dup("other", true) })], chosen);
    expect(rows.map((r) => r.kind)).toEqual(["custom", "custom"]);
  });
  it("decided suggestions are not offered", () => {
    expect(newTaskRows([sugg(1, { decision: "added" })], chosen)).toEqual([]);
  });
});

describe("linkRefs", () => {
  it("links a ticked suggestion's own entry and the extra item a suggestion maps to, never a standard item", () => {
    const rows = newTaskRows(
      [sugg(1), sugg(2, { duplicate_of: dup("ex-1", true) }), sugg(3, { duplicate_of: dup("std-2", false) }), sugg(4)],
      [item("std-1", false, true), item("std-2", false, true), item("ex-1", true, true)],
    );
    // sugg 3 now repeats a ticked standard item: on_checklist, not linked.
    const entries = [{ rowKey: "std-1" }, { rowKey: "std-2" }, { rowKey: "ex-1" }, { rowKey: suggestionRowKey(ID(1)) }, { rowKey: "custom-0" }];
    expect(linkRefs(entries, rows)).toEqual([
      { suggestion_id: ID(2), index: 2 },
      { suggestion_id: ID(1), index: 3 },
    ]);
  });
  it("links nothing for unticked suggestions", () => {
    const rows = newTaskRows([sugg(1)], []);
    expect(linkRefs([{ rowKey: "custom-0" }], rows)).toEqual([]);
  });
});

describe("parseLinkRefs", () => {
  it("keeps valid entries within the item count", () => {
    const raw = JSON.stringify([
      { suggestion_id: ID(1), index: 0 },
      { suggestion_id: ID(2), index: 5 },
      { suggestion_id: "x", index: 1 },
      { suggestion_id: ID(1), index: 1 },
      { suggestion_id: ID(3), index: 1.5 },
      { suggestion_id: ID(4), index: 2 },
    ]);
    expect(parseLinkRefs(raw, 3)).toEqual([
      { suggestion_id: ID(1), index: 0 },
      { suggestion_id: ID(4), index: 2 },
    ]);
  });
  it("yields nothing for absent, malformed or oversized input", () => {
    expect(parseLinkRefs(null, 3)).toEqual([]);
    expect(parseLinkRefs("", 3)).toEqual([]);
    expect(parseLinkRefs("{", 3)).toEqual([]);
    expect(parseLinkRefs(JSON.stringify({ a: 1 }), 3)).toEqual([]);
    expect(parseLinkRefs(JSON.stringify(Array.from({ length: 61 }, (_, i) => ({ suggestion_id: ID(i), index: 0 }))), 3)).toEqual([]);
  });
});

describe("resolveLinks", () => {
  it("maps payload index i to position i + 1 and drops standard items", () => {
    const items = [
      { id: "a", position: 1, origin: "template" },
      { id: "b", position: 2, origin: "extra" },
      { id: "c", position: 3, origin: "office" },
    ];
    expect(
      resolveLinks(
        [
          { suggestion_id: ID(1), index: 0 },
          { suggestion_id: ID(2), index: 1 },
          { suggestion_id: ID(3), index: 2 },
          { suggestion_id: ID(4), index: 7 },
        ],
        items,
      ),
    ).toEqual([
      { suggestion_id: ID(2), checklist_item_id: "b" },
      { suggestion_id: ID(3), checklist_item_id: "c" },
    ]);
  });
});

describe("taskOptionLabel", () => {
  it("adds the operator when there is one", () => {
    expect(taskOptionLabel({ title: "Garage visit", assignee: "Farid Khan" })).toBe("Garage visit · Farid Khan");
    expect(taskOptionLabel({ title: "Garage visit", assignee: null })).toBe("Garage visit");
  });
});
