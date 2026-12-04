import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AiDetails } from "./evidence-viewer";

describe("AiDetails (D78)", () => {
  it("lists name and value; handwritten notes go full width with line breaks kept", () => {
    const html = renderToStaticMarkup(
      <AiDetails
        details={[
          { kind: "registration_no", value: "MH12AB1234", label: null },
          { kind: "amount", value: "45,000", label: "Estimate grand total" },
          { kind: "handwritten_note", value: "line one\nline two", label: "Note on estimate margin" },
        ]}
      />,
    );
    expect(html).toContain("Registration no.");
    expect(html).toContain("MH12AB1234");
    expect(html).toContain("Amount — Estimate grand total");
    expect(html).toContain("Handwritten note — Note on estimate margin");
    expect(html).toContain("whitespace-pre-wrap");
    expect(html.match(/grid-cols-/g)).toHaveLength(2);
  });
});
