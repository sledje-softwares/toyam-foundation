// WP7c (2026-11-30): Phase 2 server actions called directly, as a public POST endpoint would be. Field users and
// signed-out callers never reach Supabase; office input is size-checked before the edge function; upstream error text
// (which may name the case or the insured) never comes back; the user's own client is used (no service key).
// Findings: docs/15-security-findings/I-phase2-web.md.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Role = "admin" | "orchestrator" | "office" | "field";
const state = vi.hoisted(() => ({
  role: "office" as Role | null,
  invoke: vi.fn(),
  rpc: vi.fn(),
  createClient: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  STAFF_ROLES: ["admin", "orchestrator", "office"],
  requireRole: async (roles: string[]) => {
    if (!state.role) throw new Error("NEXT_REDIRECT /login");
    if (!roles.includes(state.role)) throw new Error("NEXT_REDIRECT /forbidden");
    return { id: "44444444-4444-4444-8444-444444444444", role: state.role, full_name: "T" };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/evidence-view", () => ({ getFileLinks: vi.fn(), linkErrorMessage: () => "", linkKey: () => "" }));
vi.mock("@/lib/supabase/env", () => ({ supabaseEnv: () => ({ url: "https://db.example", anonKey: "anon-public" }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: state.createClient }));

import { formatText, recordJudgement, setPhotoChoices, startDraft } from "@/app/(app)/reports/[caseRef]/actions";
import { acknowledgeFinding, runCrosscheck } from "@/components/reports/crosscheck/actions";

const CASE = "11111111-1111-4111-8111-111111111111";
const JUD = "22222222-2222-4222-8222-222222222222";
const EV = "33333333-3333-4333-8333-333333333333";
const FP = "b".repeat(64);
const fd = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

const calls = {
  format: () => formatText({ case_id: CASE, field_key: "conclusion", text: "notes", source: "field" }),
  draft: () => startDraft({ case_id: CASE, judgement_id: JUD, case_ref: "INV-2026-000008" }),
  judgement: () => recordJudgement(fd({ case_id: CASE, case_ref: "INV-2026-000008", outcome_key: "repudiate", notes: "Licence expired." })),
  photos: () => setPhotoChoices({ case_id: CASE, case_ref: "INV-2026-000008", section_key: "spot", draft_id: null, photos: [{ evidence_id: EV, position: 1, caption: null }] }),
  crosscheck: () => runCrosscheck(CASE),
  ack: () => acknowledgeFinding(CASE, FP, "Same car, typo in mail."),
};

beforeEach(() => {
  state.role = "office";
  state.invoke.mockReset();
  state.rpc.mockReset();
  state.createClient.mockReset();
  state.createClient.mockImplementation(async () => ({
    functions: { invoke: state.invoke },
    rpc: state.rpc,
    auth: { getSession: async () => ({ data: { session: { access_token: "user-jwt" } } }) },
  }));
  state.rpc.mockResolvedValue({ data: null, error: null });
  vi.unstubAllGlobals();
});

describe("SEC-P2W role gates (field users and signed-out callers)", () => {
  it.each(Object.entries(calls))("%s: a field user is sent away before any Supabase client exists", async (_n, call) => {
    state.role = "field";
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(call()).rejects.toThrow(/NEXT_REDIRECT \/forbidden/);
    expect(state.createClient).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it.each(Object.entries(calls))("%s: signed out goes to /login", async (_n, call) => {
    state.role = null;
    await expect(call()).rejects.toThrow(/NEXT_REDIRECT \/login/);
    expect(state.createClient).not.toHaveBeenCalled();
  });
});

describe("SEC-P2W input checks before the edge function / RPC", () => {
  it("Format: over 8 000 characters is refused without a call", async () => {
    const r = await formatText({ case_id: CASE, field_key: "conclusion", text: "x".repeat(8001), source: "field" });
    expect(r).toMatchObject({ ok: false, code: "too_large" });
    expect(state.invoke).not.toHaveBeenCalled();
  });
  it("Format / Draft: hostile shapes are refused without a call", async () => {
    for (const bad of [null, "x", [], { case_id: "../x", field_key: "conclusion", text: "a", source: "field" }, { case_id: CASE, field_key: "a b", text: "a", source: "field" }, { case_id: CASE, field_key: null, text: "a", source: "field" }, { case_id: CASE, field_key: null, text: { a: 1 }, source: "box" }])
      expect((await formatText(bad as never)).ok).toBe(false);
    expect((await startDraft({ case_id: CASE, judgement_id: "x", case_ref: "INV" } as never)).ok).toBe(false);
    expect(state.invoke).not.toHaveBeenCalled();
  });
  it("Format forwards the user's own client and returns only fixed text for upstream errors", async () => {
    state.invoke.mockResolvedValue({
      data: null,
      error: { context: new Response(JSON.stringify({ ok: false, error: { code: "forbidden", message: "Case INV-2026-000002 of Ramesh Kumar is not yours" } }), { status: 403 }) },
      response: undefined,
    });
    const r = await calls.format();
    expect(state.createClient).toHaveBeenCalled();
    expect(state.invoke).toHaveBeenCalledWith("report-assist", expect.objectContaining({ body: expect.objectContaining({ action: "format", case_id: CASE }) }));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/Ramesh|INV-2026/);
  });
  it("Judgement: padded notes are refused before the RPC", async () => {
    const r = await recordJudgement(fd({ case_id: CASE, case_ref: "INV-2026-000008", outcome_key: "repudiate", notes: `ok${" ".repeat(9000)}` }));
    expect(r.fieldErrors.notes).toMatch(/4 000/);
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("Photos: more than 60, long captions or non-uuid ids are refused before the RPC", async () => {
    const many = Array.from({ length: 61 }, (_, i) => ({ evidence_id: EV, position: i + 1, caption: null }));
    for (const photos of [many, [{ evidence_id: EV, position: 1, caption: "c".repeat(301) }], [{ evidence_id: "javascript:1", position: 1, caption: null }]])
      expect((await setPhotoChoices({ case_id: CASE, case_ref: "INV-2026-000008", section_key: "spot", draft_id: null, photos })).error).toBeTruthy();
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("Acknowledge: non-string arguments are refused, not a 500", async () => {
    expect(await acknowledgeFinding(CASE, FP, { trim: 1 } as never)).toEqual({ ok: false, message: expect.any(String) });
    expect(await acknowledgeFinding(CASE, "not-a-fingerprint", "note")).toMatchObject({ ok: false });
    expect(state.rpc).not.toHaveBeenCalled();
  });
});

describe("SEC-P2W-1 cross-check reply", () => {
  it("sends the user's JWT (not a service key) and drops malformed findings", async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          checked_at: "2026-11-30T09:00:00Z",
          findings: [{ id: FP, group: "g", kind: "reg_no", field_keys: ["registration_no"], status: "mismatch", values: [], reason: { html: "<b>" }, decided_by: "rule" }, { id: "x" }],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const r = await runCrosscheck(CASE);
    const init = (fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer user-jwt");
    expect(r).toMatchObject({ ok: true, findings: [{ id: FP, reason: "" }] });
    if (r.ok) expect(r.findings).toHaveLength(1);
  });
  it("an upstream error message is never passed on", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ok: false, error: { code: "Ramesh Kumar <script>", message: "INV-2026-000002" } }), { status: 500 }));
    const r = await runCrosscheck(CASE);
    expect(r).toMatchObject({ ok: false, code: "internal" });
    expect(JSON.stringify(r)).not.toMatch(/Ramesh|INV-2026|script/);
  });
});
