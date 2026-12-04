// The operator picker shows a search box only once the list is long, and lists the suggested operator first.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OperatorChoice } from "@/lib/case-flow";
import { OPERATOR_SEARCH_FROM, OperatorPicker } from "./operator-picker";

const ops = (n: number): OperatorChoice[] =>
  Array.from({ length: n }, (_, i) => ({ id: `op${i}`, full_name: `Operator ${String(i).padStart(3, "0")}`, region: "Pune", open_tasks: 0, availability: null }));
const render = (operators: OperatorChoice[], extra: { value?: string; suggested?: string } = {}) =>
  renderToStaticMarkup(<OperatorPicker operators={operators} value={extra.value ?? ""} onChange={() => {}} suggested={extra.suggested} />);

describe("OperatorPicker", () => {
  it("has no search box for a short list", () => {
    const html = render(ops(OPERATOR_SEARCH_FROM - 1));
    expect(html).not.toContain('type="search"');
    expect(html).toContain("Arrow keys move between operators.");
  });

  it("has a search box (not a form field) for a long list", () => {
    const html = render(ops(100));
    expect(html).toMatch(/<input[^>]*type="search"/);
    expect(html).not.toMatch(/<input[^>]*type="search"[^>]*name=/);
    expect(html).toContain("100 operators");
    expect(html.match(/type="radio"/g)).toHaveLength(100);
  });

  it("lists the suggested operator first and keeps the choice in the radio group", () => {
    const html = render(ops(100), { suggested: "op57", value: "op57" });
    expect(html.indexOf("Operator 057")).toBeLessThan(html.indexOf("Operator 000"));
    expect(html).not.toContain('type="hidden"');
    const radio = html.match(/<input[^>]*value="op57"[^>]*>/)?.[0] ?? "";
    expect(radio).toContain('type="radio"');
    expect(radio).toContain('checked=""');
  });
});
