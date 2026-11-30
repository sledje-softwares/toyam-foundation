import { describe, expect, it } from "vitest";
import {
  applyFormatted,
  assistRefsFor,
  failureText,
  formatInput,
  formatNotes,
  isStaleAssistError,
  markupSegments,
  parseDraftReply,
  parseFailure,
  parseFormatReply,
  placeholderSegments,
  rateLimitText,
  saveNotice,
} from "./report-assist";

const ID = "0b8c4b9e-6a52-4f37-9d61-1f2a3b4c5d6e";

describe("parseFormatReply", () => {
  it("reads a 200 reply", () => {
    const r = parseFormatReply(200, {
      ok: true,
      assist_id: ID,
      text: "The insured stated…",
      text_shape: "ordered_list",
      markup: true,
      translated: true,
      redactions: 1,
      model: "stub",
    });
    expect(r).toEqual({
      ok: true,
      assistId: ID,
      text: "The insured stated…",
      textShape: "ordered_list",
      markup: true,
      translated: true,
      redactions: 1,
    });
  });
  it("defaults an unknown shape and treats a malformed body as a failure", () => {
    expect(
      parseFormatReply(200, {
        ok: true,
        assist_id: ID,
        text: "x",
        text_shape: "weird",
      }),
    ).toMatchObject({ ok: true, textShape: "paragraphs", markup: false });
    expect(parseFormatReply(200, { ok: true, assist_id: "nope", text: "x" })).toMatchObject({ ok: false, code: "upstream_error" });
  });
  it("maps errors with their extras", () => {
    const r = parseFormatReply(429, {
      ok: false,
      error: {
        code: "rate_limited",
        message: "x",
        retry_after: 12.2,
        reset_at: "2026-11-30T08:35:00Z",
      },
    });
    expect(r).toMatchObject({
      ok: false,
      code: "rate_limited",
      retryAfter: 13,
      resetAt: "2026-11-30T08:35:00Z",
    });
    expect(parseFormatReply(503, null)).toMatchObject({
      ok: false,
      code: "assist_disabled",
    });
    expect(parseFormatReply(null, null)).toMatchObject({
      ok: false,
      code: "unavailable",
    });
  });
});

describe("parseDraftReply", () => {
  it("reads 202 and keeps the running draft id on 409", () => {
    expect(
      parseDraftReply(202, {
        ok: true,
        draft_id: ID,
        status: "queued",
        context: { files: 9, truncated: false, redactions: 2 },
      }),
    ).toEqual({
      ok: true,
      draftId: ID,
      files: 9,
      truncated: false,
      redactions: 2,
    });
    expect(
      parseDraftReply(409, {
        ok: false,
        error: { code: "draft_running", message: "", draft_id: ID },
      }),
    ).toMatchObject({ ok: false, code: "draft_running", draftId: ID });
    expect(
      parseFailure(409, {
        ok: false,
        error: { code: "draft_running", draft_id: "<script>" },
      }).draftId,
    ).toBeNull();
  });
});

describe("rate limit text", () => {
  const now = Date.parse("2026-11-30T08:30:00Z");
  it("names the India time, or seconds when close", () => {
    expect(rateLimitText({ resetAt: "2026-11-30T08:35:00Z", retryAfter: null }, now)).toBe("Try again at 14:05.");
    expect(rateLimitText({ resetAt: "2026-11-30T08:30:40Z", retryAfter: null }, now)).toBe("Try again in 40 s.");
    expect(rateLimitText({ resetAt: null, retryAfter: 30 }, now)).toBe("Try again in 30 s.");
    expect(rateLimitText({ resetAt: null, retryAfter: null }, now)).toBe("Wait a moment and try again.");
    expect(
      failureText(
        parseFailure(429, {
          ok: false,
          error: { code: "rate_limited", retry_after: 30 },
        }),
        now,
      ),
    ).toMatch(/Too many requests for now\. Try again in 30 s\./);
  });
});

describe("Replace / Insert", () => {
  const sent = { text: "abc DEF ghi", selection: { start: 4, end: 7 } };
  it("replaces only the selection when the field did not change", () => {
    expect(applyFormatted("abc DEF ghi", "Def.", "replace", sent)).toEqual({
      value: "abc Def. ghi",
      caret: 8,
    });
  });
  it("replaces the whole field when it changed meanwhile", () => {
    expect(applyFormatted("abc DEF ghi!", "New.", "replace", sent).value).toBe("New.");
  });
  it("inserts after the selection, or appends with a blank line", () => {
    expect(applyFormatted("abc DEF ghi", "X.", "insert", sent).value).toBe("abc DEF\n\nX.\n\n ghi");
    expect(
      applyFormatted("notes  ", "X.", "insert", {
        text: "notes  ",
        selection: null,
      }).value,
    ).toBe("notes\n\nX.");
    expect(applyFormatted("", "X.", "insert", { text: "", selection: null }).value).toBe("X.");
  });
  it("sends the selection only when it has text", () => {
    expect(formatInput("abc DEF", { start: 4, end: 7 })).toEqual({
      text: "DEF",
      selection: { start: 4, end: 7 },
    });
    expect(formatInput("abc   x", { start: 3, end: 6 })).toEqual({
      text: "abc   x",
      selection: null,
    });
    expect(formatInput("abc", null)).toEqual({ text: "abc", selection: null });
  });
});

describe("preview segments", () => {
  it("bolds only with markup, leaves an unclosed marker literal", () => {
    expect(markupSegments("a **b** c", true)).toEqual([
      { text: "a ", bold: false },
      { text: "b", bold: true },
      { text: " c", bold: false },
    ]);
    expect(markupSegments("a **b** c", false)).toEqual([{ text: "a **b** c", bold: false }]);
    expect(
      markupSegments("a **b", true)
        .map((s) => s.text)
        .join(""),
    ).toBe("a **b");
  });
  it("highlights placeholders", () => {
    expect(placeholderSegments("Seen at [to be confirmed: time] today")).toEqual([
      { text: "Seen at ", placeholder: false },
      { text: "[to be confirmed: time]", placeholder: true },
      { text: " today", placeholder: false },
    ]);
  });
  it("notes", () => {
    expect(formatNotes({ translated: true, redactions: 2 }, true)).toEqual([
      "Translated into English",
      "2 ID numbers were removed before sending",
      "The field changed while you waited",
    ]);
  });
});

describe("assist ids on save", () => {
  it("keeps only well-formed ids of the keys written", () => {
    const fd: [string, unknown][] = [
      ["a:brief", ID],
      ["a:other", ID],
      ["a:bad", "x"],
      ["f:brief", "text"],
    ];
    expect(assistRefsFor(["brief", "bad"], fd)).toEqual({ brief: ID });
  });
  it("recognises the stale-assist refusal and a save notice", () => {
    expect(isStaleAssistError({ code: "22023", message: "Draft is out of date" })).toBe(true);
    expect(isStaleAssistError({ code: "22023", message: "Unknown field: x" })).toBe(false);
    expect(saveNotice({ notice: "n" })).toBe("n");
    expect(saveNotice({})).toBeNull();
  });
});
