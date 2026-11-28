import { describe, expect, it } from "vitest";
import { decodeFlash, encodeFlash, readFlashFromCookieString, safeFlashHref } from "./flash";

describe("flash payload", () => {
  it("round-trips message, kind and action", () => {
    const raw = encodeFlash({ kind: "success", message: "Task assigned.", action: { label: "View task", href: "/tasks/1?x=1" } });
    expect(decodeFlash(raw)).toEqual({ kind: "success", message: "Task assigned.", action: { label: "View task", href: "/tasks/1?x=1" } });
    expect(readFlashFromCookieString(`a=1; flash=${raw}; b=2`)?.action?.href).toBe("/tasks/1?x=1");
  });
  it("keeps old payloads working", () => {
    expect(decodeFlash(encodeURIComponent(JSON.stringify({ kind: "error", message: "No" })))).toEqual({ kind: "error", message: "No" });
    expect(decodeFlash(encodeURIComponent(JSON.stringify({ kind: "weird", message: "Hi" })))?.kind).toBe("success");
    expect(decodeFlash(encodeURIComponent(JSON.stringify({ kind: "warning", message: "Hi" })))?.kind).toBe("warning");
    expect(decodeFlash("%%%")).toBeNull();
    expect(decodeFlash(encodeURIComponent(JSON.stringify({ kind: "info" })))).toBeNull();
  });
  it("drops unsafe action links", () => {
    for (const href of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil.com", "/a b", "tasks/1"]) {
      expect(safeFlashHref(href)).toBeNull();
      const raw = encodeURIComponent(JSON.stringify({ kind: "info", message: "m", action: { label: "Go", href } }));
      expect(decodeFlash(raw)?.action).toBeUndefined();
    }
  });
  it("trims long text", () => {
    const f = decodeFlash(encodeFlash({ kind: "info", message: "x".repeat(400), action: { label: "y".repeat(60), href: "/a" } }));
    expect(f?.message).toHaveLength(300);
    expect(f?.action?.label).toHaveLength(40);
  });
});
