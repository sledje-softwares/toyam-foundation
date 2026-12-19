import { beforeEach, describe, expect, it, vi } from "vitest";

const getCurrentProfile = vi.fn();
const maybeSingle = vi.fn();
const createSignedUrl = vi.fn();
const from = vi.fn();
const storageFrom = vi.fn();

vi.mock("@/lib/auth", () => ({ getCurrentProfile: () => getCurrentProfile(), ACCOUNTS_ROLES: ["admin", "orchestrator"] }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from, storage: { from: storageFrom } }) }));

import { GET } from "./route";

const ID = "3e700000-0000-4000-8000-000000000001";
const call = (kind: string, id: string) => GET(new Request(`http://localhost/files/payment-proof/${kind}/${id}`) as never, { params: Promise.resolve({ kind, id }) });

beforeEach(() => {
  vi.resetAllMocks();
  const q = { select: () => q, eq: () => q, maybeSingle };
  from.mockReturnValue(q);
  storageFrom.mockReturnValue({ createSignedUrl });
});

describe("GET /files/payment-proof/[kind]/[id]", () => {
  it("rejects a bad kind or id before touching anything", async () => {
    expect((await call("evidence", ID)).status).toBe(404);
    expect((await call("fe", "nope")).status).toBe(404);
    expect(getCurrentProfile).not.toHaveBeenCalled();
  });
  it("refuses office and field users without reading the database", async () => {
    for (const role of ["office", "field"]) {
      getCurrentProfile.mockResolvedValue({ id: "u", role, full_name: "X" });
      expect((await call("fe", ID)).status).toBe(403);
    }
    expect(from).not.toHaveBeenCalled();
  });
  it("redirects an orchestrator to a 60-second signed URL of the recorded path", async () => {
    getCurrentProfile.mockResolvedValue({ id: "u", role: "orchestrator", full_name: "O" });
    maybeSingle.mockResolvedValue({ data: { proof_path: `fe/a/${ID}/proof-1.png` }, error: null });
    createSignedUrl.mockResolvedValue({ data: { signedUrl: "https://storage.example/s?t=1" }, error: null });
    const r = await call("fe", ID);
    expect(from).toHaveBeenCalledWith("fe_payments");
    expect(storageFrom).toHaveBeenCalledWith("payment-proofs");
    expect(createSignedUrl).toHaveBeenCalledWith(`fe/a/${ID}/proof-1.png`, 60);
    expect(r.status).toBe(302);
    expect(r.headers.get("cache-control")).toContain("no-store");
  });
  it("reads receipts from insurer_receipts and 404s without a proof", async () => {
    getCurrentProfile.mockResolvedValue({ id: "u", role: "admin", full_name: "A" });
    maybeSingle.mockResolvedValue({ data: { proof_path: null }, error: null });
    expect((await call("receipt", ID)).status).toBe(404);
    expect(from).toHaveBeenCalledWith("insurer_receipts");
    expect(createSignedUrl).not.toHaveBeenCalled();
  });
});
