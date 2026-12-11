// The operator picker shows a search box only once the list is long, and lists the suggested operator first.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OperatorChoice } from "@/lib/case-flow";
import { OPERATOR_SEARCH_FROM, OperatorPicker } from "./operator-picker";

const ops = (n: number): OperatorChoice[] =>
  Array.from({ length: n }, (_, i) => ({ id: `op${i}`, full_name: `Operator ${String(i).padStart(3, "0")}`, region: "Pune", open_tasks: 0, availability: null }));
const render = (operators: OperatorChoice[], extra: { value?: string; suggested?: string; place?: string } = {}) =>
  renderToStaticMarkup(
    <OperatorPicker operators={operators} value={extra.value ?? ""} onChange={() => {}} suggested={extra.suggested} place={extra.place} />,
  );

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

  describe("by the case's location", () => {
    const team: OperatorChoice[] = [
      { id: "p1", full_name: "Anil", region: "Maharashtra", open_tasks: 1, availability: null },
      { id: "j1", full_name: "Bina", region: "Rajasthan", open_tasks: 0, availability: null },
      { id: "p2", full_name: "Chetan", region: "Maharashtra", open_tasks: 2, availability: null },
      { id: "n1", full_name: "Dev", region: "Madhya Pradesh", open_tasks: 0, availability: null },
    ];
    const radios = (html: string) => [...html.matchAll(/<input[^>]*type="radio"[^>]*value="([^"]+)"/g)].map((m) => m[1]);

    it("lists the operators of the case's state and keeps the others under Show more, with a search box", () => {
      const html = render(team, { place: "Garage at Hadapsar, Pune 411028" });
      expect(radios(html)).toEqual(["p1", "p2"]);
      expect(html).toContain("In the case’s state (Maharashtra) · 2");
      expect(html).toContain("Show 2 more operators");
      expect(html).toMatch(/<input[^>]*type="search"/);
    });

    it("keeps the chosen and the suggested operator visible", () => {
      const html = render(team, { place: "Pune 411001", value: "n1", suggested: "j1" });
      expect(radios(html)).toEqual(["j1", "p1", "p2", "n1"]);
      expect(html).not.toContain('type="hidden"');
      expect(html).not.toContain("Show ");
    });

    it("lists everyone when nobody works in the case's state", () => {
      const html = render(team, { place: "Salt Lake, Kolkata 700091" });
      expect(radios(html)).toEqual(["p1", "j1", "p2", "n1"]);
      expect(html).toContain("No operator works in West Bengal, so all are listed.");
      expect(html).not.toMatch(/type="search"/);
    });

    it("says so when the case's addresses name no state", () => {
      const html = render(team, { place: "Near the bus stand, Bhopal" });
      expect(radios(html)).toEqual(["p1", "j1", "p2", "n1"]);
      expect(html).toContain("The case’s state is not in its addresses");
    });
  });
});
