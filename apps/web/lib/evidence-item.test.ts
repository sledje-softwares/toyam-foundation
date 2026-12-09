import { describe, expect, it } from "vitest";
import type { CachedFile } from "@/lib/file-cache/view-core";
import { formatDmyHm } from "./format";
import {
  aiTextFromLabels,
  detailName,
  parseDetails,
  cardStates,
  confidenceLevel,
  fileTypeTag,
  formatClipDuration,
  groupByPrimaryLabel,
  isDimmed,
  isMissingColumn,
  itemDescription,
  labelOrigin,
  labelPercent,
  parseVideoMedia,
  primaryLabel,
  servedLabel,
  shortHash,
  sortLabels,
  spokenClipDuration,
  stepIndex,
  transcriptParagraphs,
  viewerKeyAction,
  videoLabel,
  viewerSources,
  zoomScroll,
  UNLABELLED_GROUP,
  type EvidenceItem,
  type EvidenceLabel,
} from "./evidence-item";

const L = (over: Partial<EvidenceLabel>): EvidenceLabel => ({ categoryId: "c1", name: "Spot photo", confidence: 0.8, source: "llm", ...over });

const item = (over: Partial<EvidenceItem> = {}): EvidenceItem => ({
  id: "e1",
  type: "photo",
  name: "IMG_1.jpg",
  mime: "image/jpeg",
  source: "camera",
  server_received_at: "2026-11-18T10:00:00Z",
  relevance: "unreviewed",
  file: null,
  labels: [],
  description: null,
  comments: [],
  ocr: null,
  processing: "done",
  matchScore: null,
  matchFrom: null,
  ...over,
});

const SHA = (c: string) => c.repeat(64);
const file = (over: Partial<CachedFile> = {}): CachedFile => ({
  evidenceId: "e1",
  caseId: "c1",
  mime: "image/jpeg",
  original: { sha256: SHA("a"), size: 2_000_000 },
  w384: { sha256: SHA("b"), size: 30_000, width: 384 },
  w512: null,
  w1024: null,
  w1600: { sha256: SHA("c"), size: 300_000, width: 1600 },
  ...over,
});

describe("sortLabels / primaryLabel", () => {
  it("puts a person's label first, then confidence, then name", () => {
    const labels = [L({ categoryId: "a", name: "B", confidence: 0.6 }), L({ categoryId: "b", name: "A", confidence: 0.9 }), L({ categoryId: "c", name: "Z", source: "human", confidence: null })];
    expect(sortLabels(labels).map((l) => l.categoryId)).toEqual(["c", "b", "a"]);
    expect(primaryLabel(labels)?.categoryId).toBe("c");
  });
  it("unknown confidence goes after scored labels; ties by name; input untouched", () => {
    const labels = [L({ categoryId: "x", name: "Beta", confidence: null, source: "filename_rule" }), L({ categoryId: "y", name: "Alpha", confidence: 0.5 }), L({ categoryId: "z", name: "Aardvark", confidence: 0.5 })];
    const copy = [...labels];
    expect(sortLabels(labels).map((l) => l.categoryId)).toEqual(["z", "y", "x"]);
    expect(labels).toEqual(copy);
  });
  it("primaryLabel of none is null", () => expect(primaryLabel([])).toBeNull());
});

describe("labelPercent / confidenceLevel / labelOrigin", () => {
  it("hides confidence for people and rounds/clamps for AI", () => {
    expect(labelPercent(L({ confidence: 0.854 }))).toBe(85);
    expect(labelPercent(L({ confidence: 1.4 }))).toBe(100);
    expect(labelPercent(L({ source: "human", confidence: 1 }))).toBeNull();
    expect(labelPercent(L({ source: "operator", confidence: 0.9 }))).toBeNull();
    expect(labelPercent(L({ confidence: null }))).toBeNull();
  });
  it("levels", () => {
    expect(confidenceLevel(0.9)).toBe("high");
    expect(confidenceLevel(0.85)).toBe("high");
    expect(confidenceLevel(0.6)).toBe("medium");
    expect(confidenceLevel(0.59)).toBe("low");
  });
  it("names who set a label", () => {
    expect(labelOrigin(L({ source: "human", setBy: "Asha" }))).toEqual({ kind: "staff", text: "Corrected by Asha" });
    expect(labelOrigin(L({ source: "human" })).text).toBe("Staff correction");
    expect(labelOrigin(L({ source: "operator", setBy: "Ravi" })).text).toBe("Tagged by Ravi");
    expect(labelOrigin(L({ source: "filename_rule" }))).toEqual({ kind: "rule", text: "File name rule" });
    expect(labelOrigin(L({ source: "llm", model: "claude-haiku-5-5" }))).toEqual({ kind: "ai", text: "AI · claude-haiku-5-5" });
    expect(labelOrigin(L({ source: "model", model: "category_map" })).text).toBe("AI");
  });
});

describe("cardStates / isDimmed / itemDescription", () => {
  it("orders states and shows processing only without labels", () => {
    const f = item({ withdrawn: true, flagged: true, flagReason: "Blurred", relevance: "not_relevant", staffOnly: true, needsDetail: true, processing: "pending" });
    expect(cardStates(f).map((s) => s.key)).toEqual(["withdrawn", "flagged", "not_relevant", "staff_only", "needs_detail", "labelling"]);
    expect(cardStates(f)[1].title).toBe("Blurred");
    expect(cardStates(item({ processing: "failed", labels: [L({})] }))).toEqual([]);
    expect(cardStates(item({ processing: "failed" }))[0].label).toBe("Labelling failed");
    expect(cardStates(item({ processing: "done" }))).toEqual([]);
    expect(cardStates(item({ processing: "weird" }))).toEqual([]);
  });
  it("dims withdrawn and not relevant", () => {
    expect(isDimmed(item({ relevance: "not_relevant" }))).toBe(true);
    expect(isDimmed(item({ withdrawn: true }))).toBe(true);
    expect(isDimmed(item())).toBe(false);
  });
  it("description falls back to the OCR summary", () => {
    expect(itemDescription(item({ description: " A car " }))).toBe("A car");
    expect(itemDescription(item({ ocr: { summary: "Letter", text: null, engine: "Phone", confidence: null } }))).toBe("Letter");
    expect(itemDescription(item())).toBeNull();
  });
});

describe("fileTypeTag", () => {
  it("maps common types and falls back to the extension, then the type", () => {
    expect(fileTypeTag("application/pdf", "document")).toBe("PDF");
    expect(fileTypeTag("audio/x-m4a", "audio")).toBe("M4A");
    expect(fileTypeTag("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document")).toBe("DOCX");
    expect(fileTypeTag("application/octet-stream", "document", "claim.tiff")).toBe("TIFF");
    expect(fileTypeTag(null, "video")).toBe("VIDEO");
    expect(fileTypeTag(null, "note")).toBe("NOTE");
  });
});

describe("viewerSources (variant fallback)", () => {
  it("D73: loads the 1024 px copy with the 512 px copy as placeholder", () => {
    const d73 = file({ w384: null, w1600: null, w512: { sha256: SHA("d"), size: 60_000, width: 512 }, w1024: { sha256: SHA("e"), size: 200_000, width: 1024 } });
    const s = viewerSources(d73);
    expect(s.main).toEqual({ variant: "w1024", expectedSha256: SHA("e") });
    expect(s.placeholder).toEqual({ variant: "w512", expectedSha256: SHA("d") });
    // only the large copy: it is also the thumb, so no placeholder
    expect(viewerSources(file({ w384: null, w1600: null, w1024: { sha256: SHA("e"), size: 1, width: 1024 } }))).toEqual({
      main: { variant: "w1024", expectedSha256: SHA("e") },
      placeholder: null,
    });
  });
  it("pre-D73: loads the 1600 px copy with the 384 px copy as placeholder", () => {
    const s = viewerSources(file());
    expect(s.main).toEqual({ variant: "w1600", expectedSha256: SHA("c") });
    expect(s.placeholder).toEqual({ variant: "w384", expectedSha256: SHA("b") });
  });
  it("falls back to an inline-safe original when there is no 1600 px copy", () => {
    const s = viewerSources(file({ w1600: null }));
    expect(s.main?.variant).toBe("original");
    expect(s.placeholder?.variant).toBe("w384");
  });
  it("no placeholder when the thumb would be the same bytes", () => {
    const s = viewerSources(file({ w384: null, w1600: null }));
    expect(s.main?.variant).toBe("original");
    expect(s.placeholder).toBeNull();
  });
  it("no in-page image for PDFs / HEIC without copies, or no file", () => {
    expect(viewerSources(file({ mime: "application/pdf", w384: null, w1600: null }))).toEqual({ main: null, placeholder: null });
    expect(viewerSources(file({ mime: "image/heic", w384: null, w1600: null })).main).toBeNull();
    expect(viewerSources(null)).toEqual({ main: null, placeholder: null });
  });
  it("servedLabel follows what the reply served", () => {
    expect(servedLabel("w1600", 1600)).toBe("Copy, 1600 px wide");
    expect(servedLabel("w1600")).toBe("1600 px copy");
    expect(servedLabel("w1024", 1024)).toBe("Copy, 1024 px wide");
    expect(servedLabel("w1024")).toBe("1024 px copy");
    expect(servedLabel("w512")).toBe("512 px copy");
    expect(servedLabel("w384")).toBe("384 px copy");
    expect(servedLabel("original")).toBe("Original");
    expect(servedLabel(null)).toBe("");
  });
});

describe("viewer navigation", () => {
  it("stepIndex stops at the ends", () => {
    expect(stepIndex(0, 3, -1)).toBeNull();
    expect(stepIndex(0, 3, 1)).toBe(1);
    expect(stepIndex(2, 3, 1)).toBeNull();
    expect(stepIndex(-1, 0, 1)).toBeNull();
  });
  it("viewerKeyAction maps keys and ignores typing and modifiers", () => {
    expect(viewerKeyAction({ key: "ArrowLeft" })).toBe("prev");
    expect(viewerKeyAction({ key: "ArrowRight", targetTag: "BUTTON" })).toBe("next");
    expect(viewerKeyAction({ key: "z" })).toBe("toggleZoom");
    expect(viewerKeyAction({ key: "+" })).toBe("toggleZoom");
    expect(viewerKeyAction({ key: "0" })).toBe("fit");
    expect(viewerKeyAction({ key: "ArrowLeft", targetTag: "input" })).toBeNull();
    expect(viewerKeyAction({ key: "ArrowLeft", targetTag: "TEXTAREA" })).toBeNull();
    expect(viewerKeyAction({ key: "ArrowLeft", editable: true })).toBeNull();
    expect(viewerKeyAction({ key: "ArrowLeft", altKey: true })).toBeNull();
    expect(viewerKeyAction({ key: "ArrowRight", ctrlKey: true })).toBeNull();
    expect(viewerKeyAction({ key: "Escape" })).toBeNull();
  });
  it("zoomScroll keeps the clicked point under the pointer and clamps", () => {
    const stage = { width: 800, height: 600 };
    const fit = { left: 100, top: 0, width: 600, height: 600 }; // 1600x1600 image fitted to 600
    const natural = { width: 1600, height: 1600 };
    expect(zoomScroll({ clickX: 400, clickY: 300, fit, natural, stage })).toEqual({ left: 400, top: 500 });
    expect(zoomScroll({ clickX: 100, clickY: 0, fit, natural, stage })).toEqual({ left: 0, top: 0 });
    expect(zoomScroll({ clickX: 700, clickY: 600, fit, natural, stage })).toEqual({ left: 800, top: 1000 });
    // image smaller than the stage: nothing to scroll
    expect(zoomScroll({ clickX: 400, clickY: 300, fit, natural: { width: 500, height: 400 }, stage })).toEqual({ left: 0, top: 0 });
  });
});

describe("text helpers", () => {
  it("shortHash", () => {
    expect(shortHash("0123456789abcdef".repeat(4))).toBe("01234567…cdef");
    expect(shortHash(null)).toBe("");
    expect(shortHash("xyz")).toBe("xyz");
  });
  it("transcriptParagraphs keeps line breaks and drops empty paragraphs", () => {
    expect(transcriptParagraphs("Q: Name?\nA: Ravi\r\n\r\n\n  \nQ: Date?\nA: 12/11  ")).toEqual(["Q: Name?\nA: Ravi", "Q: Date?\nA: 12/11"]);
    expect(transcriptParagraphs(null)).toEqual([]);
    expect(transcriptParagraphs("   ")).toEqual([]);
  });
  it("formatDmyHm is dd/mm/yyyy hh:mm in India time", () => {
    expect(formatDmyHm("2026-11-18T10:05:00Z")).toBe("18/11/2026 15:35");
    expect(formatDmyHm(null)).toBe("—");
  });
});

describe("groupByPrimaryLabel", () => {
  it("groups by primary label alphabetically, Not labelled last, order kept", () => {
    const a1 = item({ id: "1", labels: [L({ categoryId: "s", name: "Spot photo" })] });
    const b = item({ id: "2" });
    const a2 = item({ id: "3", labels: [L({ categoryId: "s", name: "Spot photo" }), L({ categoryId: "w", name: "Written statement", source: "human" })] });
    const c = item({ id: "4", labels: [L({ categoryId: "a", name: "Aadhaar" })] });
    const g = groupByPrimaryLabel([a1, b, a2, c]);
    expect(g.map((x) => x.title)).toEqual(["Aadhaar", "Spot photo", "Written statement", "Not labelled"]);
    expect(g[1].items.map((x) => x.id)).toEqual(["1"]);
    expect(g[2].items.map((x) => x.id)).toEqual(["3"]);
    expect(g[3].key).toBe(UNLABELLED_GROUP);
  });
});

describe("aiTextFromLabels", () => {
  const row = (over: Record<string, unknown>) => ({ source: "llm" as const, is_active: true, created_at: "2026-11-20T10:00:00Z", description: null, transcript: null, ...over });
  it("reads the newest LLM row with text, even when an office relabel deactivated it", () => {
    const rows = [
      row({ created_at: "2026-11-19T10:00:00Z", description: "Old", transcript: "Old text", is_active: false }),
      row({ created_at: "2026-11-20T10:00:00Z", description: "New", transcript: "Q: Name?\nA: Ravi", is_active: false }),
      row({ created_at: "2026-11-20T10:00:00Z" }), // second row of the same answer: no text
      row({ source: "human", created_at: "2026-11-21T10:00:00Z", description: "Staff note" }),
    ];
    expect(aiTextFromLabels(rows)).toEqual({ description: "New", transcript: "Q: Name?\nA: Ravi", transcriptEn: null, details: [], intention: null });
  });
  it("a transcript-only LLM row gives no description from older answers", () => {
    expect(aiTextFromLabels([row({ description: "  ", transcript: "T" }), row({ created_at: "2026-11-01T00:00:00Z", description: "Older" })])).toEqual({ description: null, transcript: "T", transcriptEn: null, details: [], intention: null });
  });
  it("falls back to an active non-LLM description, never an inactive one; no transcript", () => {
    expect(aiTextFromLabels([row({ source: "operator", description: "Tag note", is_active: false }), row({ source: "filename_rule", description: " Rule " })])).toEqual({ description: "Rule", transcript: null, transcriptEn: null, details: [], intention: null });
    expect(aiTextFromLabels(null)).toEqual({ description: null, transcript: null, transcriptEn: null, details: [], intention: null });
  });
  it("D75: the English translation comes from the row of the transcript shown, never from another answer", () => {
    const rows = [
      row({ created_at: "2026-11-19T10:00:00Z", transcript: "पुराना", transcript_en: "Old translation", is_active: false }),
      row({ created_at: "2026-11-20T10:00:00Z", description: "Statement", transcript: "मैं राम कुमार", transcript_en: "I, Ram Kumar" }),
    ];
    expect(aiTextFromLabels(rows)).toEqual({ description: "Statement", transcript: "मैं राम कुमार", transcriptEn: "I, Ram Kumar", details: [], intention: null });
    expect(aiTextFromLabels([row({ transcript: "English as written", transcript_en: null }), rows[0]])).toEqual({
      description: null,
      transcript: "English as written",
      transcriptEn: null,
      details: [],
      intention: null,
    });
    expect(aiTextFromLabels([row({ description: "Photo", transcript_en: "orphan" })]).transcriptEn).toBeNull();
  });
});

describe("D78 details", () => {
  const row = (over: Record<string, unknown>) => ({ source: "llm" as const, is_active: true, created_at: "2026-11-20T10:00:00Z", description: null, ...over });
  it("parses tolerantly: drops malformed entries, caps at 20, trims", () => {
    const raw = [{ kind: "amount", value: " 1,200 ", label: "Estimate grand total" }, { kind: 5, value: "x" }, null, "s", { kind: "chassis_no", value: "  " }, { kind: "pan_no", value: "ABCDE1234F", label: 3 }];
    expect(parseDetails(raw)).toEqual([
      { kind: "amount", value: "1,200", label: "Estimate grand total" },
      { kind: "pan_no", value: "ABCDE1234F", label: null },
    ]);
    expect(parseDetails("nope")).toEqual([]);
    expect(parseDetails(null)).toEqual([]);
    expect(parseDetails(Array.from({ length: 30 }, () => ({ kind: "other", value: "v", label: "l" })))).toHaveLength(20);
    expect(parseDetails([{ kind: "handwritten_note", value: "x".repeat(1500), label: null }])[0].value).toHaveLength(1000);
  });
  it("names kinds; label is context except for other", () => {
    expect(detailName({ kind: "registration_no", value: "v", label: null })).toBe("Registration no.");
    expect(detailName({ kind: "odometer_km", value: "v", label: null })).toBe("Odometer (km)");
    expect(detailName({ kind: "amount", value: "v", label: "Estimate grand total" })).toBe("Amount — Estimate grand total");
    expect(detailName({ kind: "other", value: "v", label: "Policy start" })).toBe("Policy start");
    expect(detailName({ kind: "other", value: "v", label: null })).toBe("Other");
    expect(detailName({ kind: "handwritten_note", value: "v", label: "Note on estimate margin" })).toBe("Handwritten note — Note on estimate margin");
  });
  it("takes details from the description row", () => {
    const d = [{ kind: "engine_no", value: "E1", label: null }];
    expect(aiTextFromLabels([row({ description: "Plate", details: d })]).details).toEqual(d);
    expect(aiTextFromLabels([row({ source: "operator", description: "Tag", details: d })]).details).toEqual([]);
  });
});

describe("isMissingColumn", () => {
  it("recognises a missing transcript column only", () => {
    expect(isMissingColumn({ code: "42703", message: "column evidence_labels_1.transcript does not exist" }, "transcript")).toBe(true);
    expect(isMissingColumn({ code: "PGRST204", message: "Could not find the 'transcript' column" }, "transcript")).toBe(true);
    expect(isMissingColumn({ code: "42703", message: "column x.other does not exist" }, "transcript")).toBe(false);
    expect(isMissingColumn({ code: "42501", message: "permission denied" }, "transcript")).toBe(false);
    expect(isMissingColumn(null, "transcript")).toBe(false);
  });
});

describe("videos (D74)", () => {
  it("parseVideoMedia reads duration_ms defensively", () => {
    expect(parseVideoMedia({ duration_ms: 83_400, width: 1280, height: 720, recorded_at: null, transcoded: true })).toEqual({ durationMs: 83_400 });
    expect(parseVideoMedia({ duration_ms: "7000" })).toEqual({ durationMs: 7000 });
    for (const bad of [0, -5, Number.NaN, Infinity, "7s", null, undefined, 25 * 3600 * 1000]) {
      expect(parseVideoMedia({ duration_ms: bad })).toEqual({ durationMs: null });
    }
    for (const raw of [null, undefined, "x", 5, [1, 2]]) expect(parseVideoMedia(raw)).toBeNull();
  });
  it("formats the clip length for the pill and for screen readers", () => {
    expect(formatClipDuration(83_400)).toBe("1:23");
    expect(formatClipDuration(7_000)).toBe("0:07");
    expect(formatClipDuration(300)).toBe("0:01");
    expect(formatClipDuration(3_723_000)).toBe("1:02:03");
    expect(formatClipDuration(600_000)).toBe("10:00");
    expect(formatClipDuration(null)).toBeNull();
    expect(formatClipDuration(0)).toBeNull();
    expect(spokenClipDuration(83_400)).toBe("1 min 23 s");
    expect(spokenClipDuration(7_000)).toBe("7 s");
    expect(spokenClipDuration(120_000)).toBe("2 min");
    expect(spokenClipDuration(3_723_000)).toBe("1 h 2 min 3 s");
    expect(spokenClipDuration(undefined)).toBeNull();
  });
  it("videoLabel names videos only, with the length when known", () => {
    expect(videoLabel({ type: "video", media: { durationMs: 83_000 } })).toBe("Video, 1 min 23 s");
    expect(videoLabel({ type: "video", media: { durationMs: null } })).toBe("Video");
    expect(videoLabel({ type: "video" })).toBe("Video");
    expect(videoLabel({ type: "photo", media: { durationMs: 5000 } })).toBeNull();
  });
});


describe("compiled PDFs (D83)", () => {
  it("page count only for compiled_pdf; the line names the operator", async () => {
    const { compiledPages, compiledLine } = await import("./evidence-item");
    expect(compiledPages("camera", { pages: 3 })).toBeNull();
    expect(compiledPages("compiled_pdf", { pages: 4, compiled_pdf_job_id: "j" })).toBe(4);
    expect(compiledPages("compiled_pdf", {})).toBe(0);
    expect(compiledLine({ compiledPages: 4, uploader: "Ravi" })).toBe("Made from 4 photos by Ravi");
    expect(compiledLine({ compiledPages: 1, uploader: null })).toBe("Made from 1 photo");
    expect(compiledLine({ compiledPages: 0, uploader: "Ravi" })).toBe("Made from photos by Ravi");
    expect(compiledLine({ compiledPages: null, uploader: "Ravi" })).toBeNull();
  });
});
