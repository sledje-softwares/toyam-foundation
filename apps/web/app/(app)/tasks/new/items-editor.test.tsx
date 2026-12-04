// New-task item editor: the first field task starts with the standard items ticked, a later one with nothing ticked;
// custom items come first.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChecklistItemOption } from "@/lib/task-items";
import { ItemsEditor, useItemSelection } from "./items-editor";

const items: ChecklistItemOption[] = [
  { id: "a", checklist_id: "c1", description: "Garage photos", category_id: null, is_mandatory: true, is_extra: false },
  { id: "b", checklist_id: "c1", description: "Spot photos", category_id: null, is_mandatory: true, is_extra: false },
  { id: "x", checklist_id: "c1", description: "Driver statement", category_id: null, is_mandatory: false, is_extra: true },
];

function Harness({ untickAll }: { untickAll: boolean }) {
  const s = useItemSelection(items, "c1", undefined, undefined, untickAll);
  return <ItemsEditor selection={s} categories={[]} categoryNames={new Map()} onChange={() => {}} />;
}
const render = (untickAll: boolean) => renderToStaticMarkup(<Harness untickAll={untickAll} />);
const payload = (html: string) => JSON.parse(html.match(/name="items_json" value="([^"]*)"/)![1].replaceAll("&quot;", '"')) as unknown[];

describe("ItemsEditor", () => {
  it("ticks the standard items for the first field task", () => {
    const html = render(false);
    expect(payload(html)).toHaveLength(2);
    expect(html).toContain("2 of 2");
  });

  it("ticks nothing when the case already has a field task", () => {
    const html = render(true);
    expect(payload(html)).toHaveLength(0);
    expect(html).not.toContain('checked=""');
  });

  it("offers custom items before the checklist items", () => {
    const html = render(true);
    expect(html.indexOf("Add custom item")).toBeGreaterThan(-1);
    expect(html.indexOf("Add custom item")).toBeLessThan(html.indexOf("Garage photos"));
  });
});
