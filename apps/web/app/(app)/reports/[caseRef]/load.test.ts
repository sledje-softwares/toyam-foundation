import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import { unreviewedItems } from "./load";

describe("unreviewedItems (D71 gap list and markers)", () => {
  const rows = [
    { field_key: "brief", section_key: "claim", draft_id: "d1" },
    { field_key: "gone", section_key: "claim", draft_id: "d1" },
    { field_key: "concl", section_key: "conclusion", draft_id: "d1" },
  ];
  it("keeps the server's order, drops fields the page does not show and adds the cited evidence", () => {
    const refs = { brief: { assist: { id: "d1", action: "draft", refs: ["e1", "e2", 3] } }, concl: null };
    expect(unreviewedItems(rows, refs, new Set(["brief", "concl"]))).toEqual([
      { fieldKey: "brief", sectionKey: "claim", draftId: "d1", refs: ["e1", "e2"] },
      { fieldKey: "concl", sectionKey: "conclusion", draftId: "d1", refs: [] },
    ]);
  });
  it("is empty without rows (RPC refused or nothing unreviewed)", () => {
    expect(unreviewedItems(null, {}, new Set(["brief"]))).toEqual([]);
    expect(unreviewedItems([], {}, new Set())).toEqual([]);
  });
});
