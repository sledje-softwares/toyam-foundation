// Security agent D (2026-11-28): open-redirect and forged-flash checks for the post-login `next` and the toast links.
// Same matrix was replayed against hosted signIn (all unsafe values → /dashboard). See docs/15-security-findings/D-web.md.
import { describe, expect, it } from "vitest";
import { DEFAULT_NEXT, loginPathFor, safeNext } from "@/lib/safe-next";
import { decodeFlash, encodeFlash, readFlashFromCookieString, safeFlashHref } from "@/lib/flash";

const UNSAFE_NEXT = [
  "//evil.com",
  "///evil.com",
  "/\\evil.com",
  "\\\\evil.com",
  "\\/evil.com",
  "https:evil.com",
  "https://evil.com",
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "/%2F%2Fevil.com",
  "%2F%2Fevil.com",
  "/%5Cevil.com",
  "/%252F%252Fevil.com",
  "/%25252F%25252Fevil.com",
  "/\t/evil.com",
  "/\n/evil.com",
  "/\r\n/evil.com",
  "/%0d%0aSet-Cookie:x=y",
  "/.//evil.com",
  "/./\\evil.com",
  "/ /evil.com",
  "/\u0000/evil.com",
  "/login",
  "/login?next=//evil.com",
  "/login/../login?next=//evil.com",
  "",
  "x".repeat(3000),
];

describe("SEC-WEB redirects: safeNext", () => {
  it.each(UNSAFE_NEXT)("rejects %j", (raw) => {
    expect(safeNext(raw)).toBe(DEFAULT_NEXT);
  });

  it("rejects non-string input (array from repeated ?next=)", () => {
    expect(safeNext(["/cases", "//evil.com"])).toBe(DEFAULT_NEXT);
    expect(safeNext(undefined)).toBe(DEFAULT_NEXT);
    expect(safeNext({ toString: () => "/cases" })).toBe(DEFAULT_NEXT);
  });

  it("keeps same-origin paths with query and hash", () => {
    expect(safeNext("/cases?x=1#y")).toBe("/cases?x=1#y");
    expect(safeNext("/reports/INV-2026-000008")).toBe("/reports/INV-2026-000008");
  });

  it("every accepted value resolves to the app origin in a browser", () => {
    const candidates = [...UNSAFE_NEXT, "/..%2F%2Fevil.com", "/a/../..//evil.com", "/%2e%2e/%2f%2fevil.com", "/cases"];
    for (const raw of candidates) {
      const out = safeNext(raw);
      expect(new URL(out, "https://app.example").origin).toBe("https://app.example");
    }
  });

  it("loginPathFor never embeds an unsafe next", () => {
    for (const raw of UNSAFE_NEXT) expect(loginPathFor(raw)).toBe("/login");
  });
});

describe("SEC-WEB flash cookie: forged action links", () => {
  const forge = (href: unknown) =>
    encodeURIComponent(JSON.stringify({ kind: "success", message: "Click me", action: { label: "Open", href } }));

  it.each([
    "javascript:alert(document.cookie)",
    " javascript:alert(1)",
    "//evil.com",
    "/\\evil.com",
    "https://evil.com",
    "data:text/html,x",
    "/\tjavascript:alert(1)",
    "/ x",
  ])("drops a forged action href %j", (href) => {
    expect(safeFlashHref(href)).toBeNull();
    expect(decodeFlash(forge(href))?.action).toBeUndefined();
  });

  it("drops non-string hrefs and junk JSON", () => {
    expect(decodeFlash(forge(["/x"]))?.action).toBeUndefined();
    expect(decodeFlash("%7B")).toBeNull();
    expect(decodeFlash(encodeURIComponent(JSON.stringify({ kind: "x", message: 5 })))).toBeNull();
  });

  it("caps a forged message and normalises an unknown kind", () => {
    const raw = encodeURIComponent(JSON.stringify({ kind: "<img>", message: "a".repeat(5000) }));
    const f = decodeFlash(raw)!;
    expect(f.kind).toBe("success");
    expect(f.message.length).toBe(300);
  });

  it("accepted hrefs stay on the app origin", () => {
    for (const href of ["/tasks/1", "/%2F%2Fevil.com", "/..//evil.com", "/a/../../evil.com"]) {
      const safe = safeFlashHref(href);
      if (safe) expect(new URL(safe, "https://app.example").origin).toBe("https://app.example");
    }
  });

  it("encodeFlash strips an unsafe action set by server code", () => {
    const enc = encodeFlash({ kind: "success", message: "m", action: { label: "x", href: "javascript:alert(1)" } });
    expect(readFlashFromCookieString(`a=b; flash=${enc}`)?.action).toBeUndefined();
  });
});
