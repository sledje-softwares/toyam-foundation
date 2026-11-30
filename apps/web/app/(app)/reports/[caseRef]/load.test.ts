import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import { draftFields } from "./load";

describe("draftFields", () => {
  it("reads the fields list of a stored draft output", () => {
    const f = [{ key: "a", value: "x", kind: "fill" }];
    expect(draftFields({ fields: f })).toEqual(f);
  });
  it("gives null for anything else", () => {
    expect(draftFields(null)).toBeNull();
    expect(draftFields("x")).toBeNull();
    expect(draftFields([])).toBeNull();
    expect(draftFields({ fields: "no" })).toBeNull();
  });
});
