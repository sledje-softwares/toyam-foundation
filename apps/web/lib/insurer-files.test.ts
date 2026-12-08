import { describe, expect, it } from "vitest";
import { chosenSummary, isShareableMime, kindName, parseShareIds, splitShares, unshareableNote, type InsurerFile, type TaskShare } from "./insurer-files";

const f = (id: string, mime: string | null, shareable = isShareableMime(mime), name = "x"): InsurerFile => ({
  id, name, mime, type: "document", size: 1, category: null, mailSubject: null, mailReceivedAt: null, file: null, shareable,
});
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

describe("insurer files (D81)", () => {
  it("shares images and PDFs only (as the database)", () => {
    expect(isShareableMime("image/jpeg")).toBe(true);
    expect(isShareableMime("application/pdf")).toBe(true);
    expect(isShareableMime("image/svg+xml")).toBe(false);
    expect(isShareableMime("text/html")).toBe(false);
    expect(isShareableMime(null)).toBe(false);
  });

  it("keeps only ticked, shareable files of the case, in page order", () => {
    const files = [f(A, "image/jpeg"), f(B, "application/msword"), f(C, "application/pdf")];
    expect(parseShareIds([C, A, B, "nope", C], files)).toEqual([A, C]);
    expect(parseShareIds([], files)).toEqual([]);
  });

  it("names the files that stay with the office", () => {
    expect(unshareableNote([f(A, "image/jpeg")])).toBeNull();
    expect(unshareableNote([f(A, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", false, "a.docx"), f(B, "text/html", false, "b.html")]))
      .toBe("2 other files (Word, HTML) cannot be opened on the phone and stay with the office.");
    expect(kindName(null, "scan.tiff")).toBe("TIFF");
  });

  it("splits active shares from the history", () => {
    const s = (id: string, ev: string, un: string | null): TaskShare => ({ id, evidenceId: ev, sharedAt: "2026-12-01", sharedBy: null, unsharedAt: un, unsharedBy: null });
    const { active, stopped } = splitShares([s("1", A, "2026-12-02"), s("2", A, null), s("3", B, "2026-12-03")]);
    expect([...active.keys()]).toEqual([A]);
    expect(stopped.map((x) => x.id)).toEqual(["3", "1"]);
    expect(chosenSummary(0)).toBe("none chosen");
    expect(chosenSummary(2)).toBe("2 chosen");
  });
});
