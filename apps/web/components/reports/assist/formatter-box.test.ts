import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// D70 (user decision 2026-11-30): the sticky formatter box only formats and copies; it never writes into a field.
describe("formatter box", () => {
  it("has no path that writes into a report field", () => {
    const src = readFileSync(new URL("./formatter-box.tsx", import.meta.url), "utf8");
    expect(src).not.toMatch(/bridge\??\.apply|applyFormatted|Insert into field|Replace field|dispatchEvent/);
    expect(src).toMatch(/clipboard\.writeText/);
  });
});
