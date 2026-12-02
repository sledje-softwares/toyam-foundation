// D77: the Add / Dismiss server actions, called directly as a public POST endpoint would be. Field users and signed-out
// callers never reach Supabase; bad ids stop before the client; the user's own client calls the RPCs (no service key).
import { beforeEach, describe, expect, it, vi } from "vitest";

type Role = "admin" | "orchestrator" | "office" | "field";
const state = vi.hoisted(() => ({
  role: "office" as Role | null,
  rpc: vi.fn(),
  from: vi.fn(),
  createClient: vi.fn(),
  revalidated: [] as string[],
}));

vi.mock("@/lib/auth", () => ({
  STAFF_ROLES: ["admin", "orchestrator", "office"],
  requireRole: async (roles: string[]) => {
    if (!state.role) throw new Error("NEXT_REDIRECT /login");
    if (!roles.includes(state.role)) throw new Error("NEXT_REDIRECT /forbidden");
    return { id: "44444444-4444-4444-8444-444444444444", role: state.role, full_name: "T" };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => state.revalidated.push(p) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: state.createClient }));

import { addMailSuggestionAction, dismissMailSuggestionAction } from "./actions";

const SUG = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";
const fd = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

beforeEach(() => {
  state.role = "office";
  state.rpc.mockReset();
  state.revalidated = [];
  state.createClient.mockReset();
  state.createClient.mockImplementation(async () => ({
    rpc: state.rpc,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { title: "Garage visit" }, error: null }) }) }) }),
  }));
  state.rpc.mockResolvedValue({ data: "item-id", error: null });
});

const add = () => addMailSuggestionAction(fd({ suggestion_id: SUG, task_id: TASK, case_ref: "INV-2026-000005" }));
const dismiss = () => dismissMailSuggestionAction(fd({ suggestion_id: SUG, case_ref: "INV-2026-000005" }));

describe("mail suggestion actions: role gate", () => {
  it.each([
    ["add", add],
    ["dismiss", dismiss],
  ])("%s: a field user is sent away before any Supabase client exists", async (_n, call) => {
    state.role = "field";
    await expect(call()).rejects.toThrow(/NEXT_REDIRECT \/forbidden/);
    expect(state.createClient).not.toHaveBeenCalled();
  });
  it.each([
    ["add", add],
    ["dismiss", dismiss],
  ])("%s: signed out goes to /login", async (_n, call) => {
    state.role = null;
    await expect(call()).rejects.toThrow(/NEXT_REDIRECT \/login/);
    expect(state.createClient).not.toHaveBeenCalled();
  });
});

describe("addMailSuggestionAction", () => {
  it("adds through add_mail_suggestion_to_task and refreshes the case and the task", async () => {
    const res = await add();
    expect(state.rpc).toHaveBeenCalledWith("add_mail_suggestion_to_task", { p_suggestion_id: SUG, p_task_id: TASK });
    expect(res).toMatchObject({ error: null, message: "Added to Garage visit. The operator is notified.", action: { href: `/tasks/${TASK}` } });
    expect(state.revalidated).toEqual(expect.arrayContaining(["/tasks", `/tasks/${TASK}`, "/cases/INV-2026-000005"]));
  });
  it("refuses bad ids before any client", async () => {
    const res = await addMailSuggestionAction(fd({ suggestion_id: "nope", task_id: TASK }));
    expect(res.error).toMatch(/Reload/);
    expect(state.createClient).not.toHaveBeenCalled();
  });
  it("shows the database's message (already on the task)", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "This item is already on the task" } });
    expect((await add()).error).toBe("This item is already on the task");
  });
  it("does not refresh a page named by a bad case ref", async () => {
    await addMailSuggestionAction(fd({ suggestion_id: SUG, task_id: TASK, case_ref: "../admin" }));
    expect(state.revalidated.some((p) => p.includes("admin"))).toBe(false);
  });
});

describe("dismissMailSuggestionAction", () => {
  it("dismisses through dismiss_mail_suggestion", async () => {
    const res = await dismiss();
    expect(state.rpc).toHaveBeenCalledWith("dismiss_mail_suggestion", { p_suggestion_id: SUG });
    expect(res).toMatchObject({ error: null, message: "Suggestion dismissed." });
  });
  it("shows already-decided as the database says it", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: "55000", message: "This suggestion was already added" } });
    expect((await dismiss()).error).toBe("This suggestion was already added");
  });
});
