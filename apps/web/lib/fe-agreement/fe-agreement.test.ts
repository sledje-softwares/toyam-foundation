import { describe, expect, it } from "vitest";
import { agreementKey, parseFeKey, signedPdfKey } from "@shared/fe-files/logic.ts";
import {
  agreementReportData,
  agreementValues,
  canonicalJson,
  checkCode,
  codeHashInput,
  countPdfPages,
  isPdfBytes,
  maskedAadhaar,
  pageCode,
  shortUserRef,
  type StoredTemplate,
} from "./code";
import { feErrorMessage, feFilesMessage, HINT_MESSAGES } from "./errors";
import { devStoreDirFrom, isLocalSupabaseUrl } from "./files";
import { dragToBox, maskVerdict } from "./mask";
import {
  detailsPayload,
  findAadhaarLast4,
  findAadhaarName,
  findAddress,
  findDob,
  findPan,
  findPanNames,
  FULL_AADHAAR_MESSAGE,
  hasFullAadhaar,
  prefillFromOcr,
  sameDetails,
  validateDetails,
  type Details,
} from "./prefill";
import { cardSlots, cardState, copyReviewState, currentStep, groupRows, stepStates, type CardPhoto, type ListRow } from "./status";

// Fictional data only (numbers are made up and not valid Aadhaar / PAN numbers of anyone).
const UID = "7e5a1b2c-0000-4000-8000-000000000001";
const SHA = "ab".repeat(32);
const NOW = new Date("2026-12-14T06:00:00Z");

const AADHAAR_FRONT = `भारत सरकार
GOVERNMENT OF INDIA
आशा उदाहरण
Asha Example
जन्म तिथि/DOB: 17/05/1994
महिला/ FEMALE
2345 6789 0123
मेरा आधार, मेरी पहचान`;

const AADHAAR_BACK = `Unique Identification Authority of India
Address:
W/O: Ravi Example, 12 Sample Lane,
Near Old Temple, Ranchi,
Jharkhand - 834001
2345 6789 0123
www.uidai.gov.in`;

const PAN = `आयकर विभाग INCOME TAX DEPARTMENT
भारत सरकार GOVT. OF INDIA
स्थायी लेखा संख्या कार्ड
Permanent Account Number Card
ABCDE1234F
नाम / Name
ASHA EXAMPLE
पिता का नाम / Father's Name
RAVI EXAMPLE
जन्म की तारीख / Date of Birth
17/05/1994`;

describe("OCR pre-fill rules", () => {
  it("reads PAN, last 4, DOB, name, father's name and address with their sources", () => {
    const p = prefillFromOcr({ aadhaar_front: AADHAAR_FRONT, aadhaar_back: AADHAAR_BACK, pan: PAN });
    expect(p.pan_no).toEqual({ value: "ABCDE1234F", source: "pan" });
    expect(p.aadhaar_last4).toEqual({ value: "0123", source: "aadhaar_front" });
    expect(p.dob).toEqual({ value: "1994-05-17", source: "aadhaar_front" });
    expect(p.full_name).toEqual({ value: "Asha Example", source: "aadhaar_front" });
    expect(p.father_or_spouse_name).toEqual({ value: "Ravi Example", source: "pan" });
    expect(p.address.source).toBe("aadhaar_back");
    expect(p.address.value).toContain("12 Sample Lane");
    expect(p.address.value).toContain("834001");
    expect(p.start_date).toEqual({ value: "", source: null });
  });

  it("never pre-fills a full Aadhaar number anywhere", () => {
    const p = prefillFromOcr({ aadhaar_front: AADHAAR_FRONT, aadhaar_back: AADHAAR_BACK, pan: PAN });
    for (const v of Object.values(p)) expect(hasFullAadhaar(v.value)).toBe(false);
    expect(findAddress("Address: 12 Lane 2345 6789 0123 Ranchi 834001").address).toBeNull();
  });

  it("falls back: last 4 from the back, DOB and name from the PAN, care-of name from the Aadhaar back", () => {
    const p = prefillFromOcr({ aadhaar_front: "blurred", aadhaar_back: AADHAAR_BACK, pan: PAN });
    expect(p.aadhaar_last4).toEqual({ value: "0123", source: "aadhaar_back" });
    expect(p.dob.source).toBe("pan");
    expect(p.full_name).toEqual({ value: "Asha Example", source: "pan" });
    const q = prefillFromOcr({ aadhaar_back: AADHAAR_BACK });
    expect(q.father_or_spouse_name).toEqual({ value: "Ravi Example", source: "aadhaar_back" });
  });

  it("PAN: exact match first, OCR confusions fixed, nothing for random text", () => {
    expect(findPan("abcde 1234 f")).toBe("ABCDE1234F");
    expect(findPan("ABCDEI234F")).toBe("ABCDE1234F");
    expect(findPan("ABCDE12S4F")).toBe("ABCDE1254F");
    expect(findPan("A8CDE1234F")).toBe("ABCDE1234F");
    expect(findPan("INCOME TAX DEPARTMENT")).toBeNull();
    expect(findPan(null)).toBeNull();
  });

  it("last 4 also from a pre-masked number, never from a short run", () => {
    expect(findAadhaarLast4("XXXX XXXX 4321")).toBe("4321");
    expect(findAadhaarLast4("PIN 834001")).toBeNull();
  });

  it("DOB: labelled date first, invalid dates refused", () => {
    expect(findDob("Issued 01/01/2020\nDOB: 31-12-1990")).toBe("1990-12-31");
    expect(findDob("DOB: 31/02/1990")).toBeNull();
    expect(findDob("Year of Birth 1990")).toBeNull();
  });

  it("names: card words are not names; PAN labels win over order", () => {
    expect(findAadhaarName("GOVERNMENT OF INDIA\nDOB: 01/01/1990")).toBeNull();
    expect(findPanNames("Name\nKIRAN DEMO\nFather's Name\nSURESH DEMO")).toEqual({ name: "Kiran Demo", father: "Suresh Demo" });
  });
});

describe("rule 7 guard: no full Aadhaar number in any field", () => {
  it("catches 12 digits in a row, 4+4+4 with separators, Devanagari and full-width digits", () => {
    expect(hasFullAadhaar("234567890123")).toBe(true);
    expect(hasFullAadhaar("2345 6789 0123")).toBe(true);
    expect(hasFullAadhaar("2345-6789-0123")).toBe(true);
    expect(hasFullAadhaar("२३४५ ६७८९ ०१२३")).toBe(true);
    expect(hasFullAadhaar("２３４５６７８９０１２３")).toBe(true);
    expect(hasFullAadhaar("PIN 834001, phone 98765 43210")).toBe(false);
    expect(hasFullAadhaar("0123")).toBe(false);
  });

  const ok: Details = {
    full_name: "Asha Example",
    father_or_spouse_name: "",
    address: "12 Sample Lane, Ranchi 834001",
    dob: "1994-05-17",
    pan_no: "abcde1234f",
    aadhaar_last4: "0123",
    start_date: "",
  };

  it("validateDetails: valid details pass, every field with a full number is refused", () => {
    expect(validateDetails(ok, NOW)).toEqual({});
    const bad = validateDetails({ ...ok, address: "Lane 2345 6789 0123", aadhaar_last4: "234567890123" }, NOW);
    expect(bad.address).toBe(FULL_AADHAAR_MESSAGE);
    expect(bad.aadhaar_last4).toBe(FULL_AADHAAR_MESSAGE);
  });

  it("validateDetails: formats and plausible dates", () => {
    const e = validateDetails({ ...ok, full_name: "A", pan_no: "1234", aadhaar_last4: "12a4", dob: "2020-01-01", start_date: "2031-01-01" }, NOW);
    expect(Object.keys(e).sort()).toEqual(["aadhaar_last4", "dob", "full_name", "pan_no", "start_date"]);
  });

  it("payload: trimmed, PAN upper case, empty optional keys left out; sameDetails ignores those differences", () => {
    expect(detailsPayload({ ...ok, full_name: "  Asha   Example " })).toEqual({
      full_name: "Asha Example",
      address: "12 Sample Lane, Ranchi 834001",
      dob: "1994-05-17",
      pan_no: "ABCDE1234F",
      aadhaar_last4: "0123",
    });
    expect(sameDetails(ok, { ...ok, pan_no: "ABCDE1234F " })).toBe(true);
    expect(sameDetails(ok, { ...ok, start_date: "2026-12-20" })).toBe(false);
  });
});

describe("page code and agreement data", () => {
  it("is A-<6 hex of the user>-v<n>-<8 hex>, stable for the same content", () => {
    expect(shortUserRef(UID)).toBe("7E5A1B");
    expect(pageCode(UID, 2, "0F3E9A71deadbeef")).toBe("A-7E5A1B-v2-0f3e9a71");
    const a = codeHashInput({ template: { key: "fe-joining", version: 1 }, userId: UID, version: 1, values: { b: "2", a: "1" }, images: { pan: SHA } });
    const b = codeHashInput({ template: { key: "fe-joining", version: 1 }, userId: UID.toUpperCase(), version: 1, values: { a: "1", b: "2", agreement_ref: "x" }, images: { pan: SHA } });
    expect(a).toBe(b);
    expect(codeHashInput({ template: { key: "fe-joining", version: 1 }, userId: UID, version: 2, values: { a: "1", b: "2" }, images: { pan: SHA } })).not.toBe(a);
  });

  it("canonicalJson sorts keys at every level and drops undefined", () => {
    expect(canonicalJson({ b: [{ y: 1, x: 2 }], a: undefined, c: null })).toBe('{"b":[{"x":2,"y":1}],"c":null}');
  });

  it("binds every template field, the masked Aadhaar and one photo per annexure section", () => {
    const t: StoredTemplate = {
      name: "x",
      draft: true,
      fields: [
        { key: "full_name", label: "Name" },
        { key: "aadhaar_masked", label: "Aadhaar" },
        { key: "place", label: "Place" },
        { key: "agreement_ref", label: "Code" },
      ],
      photos: [
        { key: "aadhaar_front", title: "Front" },
        { key: "pan", title: "PAN" },
      ],
      layout: {},
    };
    const values = agreementValues({
      details: { full_name: "Asha", father_or_spouse_name: null, address: "x", dob: "1994-05-17", pan_no: "ABCDE1234F", aadhaar_last4: "0123", start_date: null },
      mobile: null,
      agreementDate: "2026-12-14",
    });
    expect(values.aadhaar_masked).toBe(maskedAadhaar("0123"));
    const img = { bytes: new Uint8Array([1]), mime: "image/jpeg" as const };
    const d = agreementReportData(t, values, "A-7E5A1B-v1-00000000", { pan: img });
    expect(d.fields.agreement_ref.value).toBe("A-7E5A1B-v1-00000000");
    expect(d.fields.place.value).toBeNull();
    expect(d.photos?.aadhaar_front).toEqual([]);
    expect(d.photos?.pan?.[0].image).toBe(img);
  });

  it("checkCode: match despite spaces / O-0, different agreement code, not read", () => {
    expect(checkCode("Toyam · Agreement A-7E5A1B-v1-0f3e9a71 · page 2 of 4", "A-7E5A1B-v1-0f3e9a71")).toBe("match");
    expect(checkCode("A-7E5A1B-v1-Of3e9a71", "A-7E5A1B-v1-0f3e9a71")).toBe("match");
    expect(checkCode("A-7E5A1B-v2-11111111", "A-7E5A1B-v1-0f3e9a71")).toBe("different");
    expect(checkCode("Signature of the field executive", "A-7E5A1B-v1-0f3e9a71")).toBe("not_read");
    expect(checkCode(null, "A-7E5A1B-v1-0f3e9a71")).toBe("not_read");
  });

  it("countPdfPages reads the page tree; isPdfBytes checks the magic", () => {
    const pdf = new TextEncoder().encode("%PDF-1.3\n1 0 obj\n<<\n/Type /Pages\n/Count 3\n/Kids [2 0 R]\n>>\n2 0 obj\n<< /Type /Page >>");
    expect(countPdfPages(pdf)).toBe(3);
    expect(countPdfPages(new TextEncoder().encode("%PDF-1.4 << /Type /Page >> << /Type /Page >> << /Type /Pages >>"))).toBe(2);
    expect(isPdfBytes(pdf)).toBe(true);
    expect(isPdfBytes(new TextEncoder().encode("<html>"))).toBe(false);
  });

  it("storage keys built here are the layout fe-files and the database accept", () => {
    const copy = "7e5a1b2c-0000-4000-8000-0000000000c1";
    expect(parseFeKey(agreementKey(UID, SHA))).toMatchObject({ area: "agreement", userId: UID, sha256: SHA });
    expect(parseFeKey(signedPdfKey(UID, copy, SHA))).toMatchObject({ area: "signed_pdf", copyId: copy });
    expect(parseFeKey(agreementKey(UID.toUpperCase(), SHA))).toBeNull();
  });
});

describe("status → list and step", () => {
  const row = (user_id: string, status: ListRow["status"], updated_at: string): ListRow => ({ user_id, full_name: user_id, status, updated_at });

  it("groups the reviewer's work first, then the FE's, then signed", () => {
    const g = groupRows([
      row("a", "active", "2026-12-01T00:00:00Z"),
      row("b", "cards_needed", "2026-12-02T00:00:00Z"),
      row("c", "signed_review", "2026-12-03T00:00:00Z"),
      row("d", "cards_review", "2026-12-04T00:00:00Z"),
      row("e", "details_needed", "2026-12-01T00:00:00Z"),
    ]);
    expect(g.map((x) => x.group)).toEqual(["yours", "fe", "signed"]);
    expect(g[0].rows.map((r) => r.user_id)).toEqual(["d", "e", "c"]);
  });

  it("maps every status to its step", () => {
    expect(currentStep({ status: "cards_needed", hasDetails: false })).toBe("cards");
    expect(currentStep({ status: "cards_review", hasDetails: true })).toBe("cards");
    expect(currentStep({ status: "details_needed", hasDetails: false })).toBe("details");
    expect(currentStep({ status: "details_needed", hasDetails: true })).toBe("agreement");
    expect(currentStep({ status: "details_needed", hasDetails: true, editDetails: true })).toBe("details");
    expect(currentStep({ status: "awaiting_signed_copy", hasDetails: true })).toBe("signed");
    expect(currentStep({ status: "awaiting_signed_copy", hasDetails: true, editDetails: true })).toBe("details");
    expect(currentStep({ status: "signed_review", hasDetails: true, editDetails: true })).toBe("signed");
    expect(currentStep({ status: "active", hasDetails: true })).toBe("done");
    expect(stepStates("agreement")).toEqual({ cards: "done", details: "done", agreement: "current", signed: "upcoming" });
    expect(Object.values(stepStates("done"))).toEqual(["done", "done", "done", "done"]);
  });

  it("card slots: newest not-asked-again photo is current; asked-again keeps its reason", () => {
    const p = (id: string, kind: CardPhoto["kind"], created_at: string, decision: CardPhoto["decision"] = null): CardPhoto => ({
      id,
      kind,
      created_at,
      decision,
      reason: decision === "ask_again" ? "blurred" : null,
      reviewed_at: null,
    });
    const s = cardSlots([
      p("1", "aadhaar_front", "2026-12-01T00:00:00Z", "ask_again"),
      p("2", "aadhaar_front", "2026-12-02T00:00:00Z"),
      p("3", "pan", "2026-12-01T00:00:00Z", "ask_again"),
      p("4", "aadhaar_back", "2026-12-01T00:00:00Z", "accepted"),
    ]);
    expect(s.aadhaar_front.current?.id).toBe("2");
    expect(s.aadhaar_front.earlier.map((x) => x.id)).toEqual(["1"]);
    expect(cardState(s.aadhaar_front)).toBe("to_check");
    expect(cardState(s.aadhaar_back)).toBe("accepted");
    expect(cardState(s.pan)).toBe("asked_again");
    expect(s.pan.lastAsked?.reason).toBe("blurred");
  });

  it("signed copy: accept only with its PDF; compiling / failed / unfinished", () => {
    const c = { source: "page_photos" as const, finished_at: "x", r2_key: null, review_decision: null };
    expect(copyReviewState(c, { status: "queued", error: null })).toBe("compiling");
    expect(copyReviewState(c, { status: "failed", error: "bad page" })).toBe("compile_failed");
    expect(copyReviewState({ ...c, r2_key: "k" }, null)).toBe("accept_ready");
    expect(copyReviewState({ ...c, finished_at: null }, null)).toBe("unfinished");
    expect(copyReviewState({ ...c, review_decision: "ask_again" }, null)).toBe("reviewed");
  });
});

describe("errors", () => {
  it("maps HINT codes, falls back to the generic database mapping", () => {
    expect(feErrorMessage({ code: "55000", message: "x", hint: "pdf_not_ready" })).toBe(HINT_MESSAGES.pdf_not_ready);
    expect(feErrorMessage({ code: "22023", message: "A full Aadhaar number is not stored", hint: "full_aadhaar_refused" })).toMatch(/last 4/);
    expect(feErrorMessage({ code: "42501", message: "permission denied for table x" })).toMatch(/permission/);
  });

  it("maps fe-files codes; a conflict carries the HINT code", () => {
    expect(feFilesMessage("conflict", "copy_under_review")).toBe(HINT_MESSAGES.copy_under_review);
    expect(feFilesMessage("file_too_large")).toMatch(/25 MB/);
    expect(feFilesMessage("whatever")).toMatch(/could not be reached/);
  });
});

describe("masking", () => {
  it("manual boxes always win; none found / not placed stop the build", () => {
    expect(maskVerdict({ found: 1, rects: 1, mapped: 1, unmapped: 0, manual: 0 })).toBe("ok");
    expect(maskVerdict({ found: 0, rects: 0, mapped: 0, unmapped: 0, manual: 0 })).toBe("none_found");
    expect(maskVerdict({ found: 2, rects: 1, mapped: 1, unmapped: 2, manual: 0 })).toBe("not_placed");
    expect(maskVerdict({ found: 1, rects: 0, mapped: 0, unmapped: 1, manual: 0 })).toBe("not_placed");
    expect(maskVerdict({ found: 0, rects: 0, mapped: 0, unmapped: 0, manual: 1 })).toBe("ok");
  });

  it("dragToBox scales to the photo, normalises direction, clips, drops tiny boxes", () => {
    const shown = { width: 500, height: 316 };
    const natural = { width: 2000, height: 1264 };
    expect(dragToBox({ x: 110, y: 60 }, { x: 10, y: 10 }, shown, natural)).toEqual({ x: 40, y: 40, w: 400, h: 200 });
    expect(dragToBox({ x: 490, y: 300 }, { x: 600, y: 400 }, shown, natural)).toEqual({ x: 1960, y: 1200, w: 40, h: 64 });
    expect(dragToBox({ x: 10, y: 10 }, { x: 10.5, y: 50 }, shown, natural)).toBeNull();
  });
});

describe("development file store guard", () => {
  it("only under next dev, only with the local stack URL, only an absolute folder", () => {
    const local = { NODE_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321", FE_FILES_DEV_DIR: "/tmp/fe" };
    expect(devStoreDirFrom(local)).toBe("/tmp/fe");
    expect(devStoreDirFrom({ ...local, NODE_ENV: "production" })).toBeNull();
    expect(devStoreDirFrom({ ...local, NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co" })).toBeNull();
    expect(devStoreDirFrom({ ...local, NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1.evil.com" })).toBeNull();
    expect(devStoreDirFrom({ ...local, FE_FILES_DEV_DIR: "relative/dir" })).toBeNull();
    expect(devStoreDirFrom({ ...local, FE_FILES_DEV_DIR: "/tmp/../etc" })).toBeNull();
    expect(devStoreDirFrom({ ...local, FE_FILES_DEV_DIR: undefined })).toBeNull();
    expect(isLocalSupabaseUrl("http://localhost:54321")).toBe(true);
    expect(isLocalSupabaseUrl("not a url")).toBe(false);
  });
});
