import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LocationCheckBlock, LocationFlagsSummary } from "./location-check-block";
import { tileChips } from "./evidence-tile";
import type { EvidenceItem } from "@/lib/evidence-item";

const check = { mocked: false, networkFar: false, city: "Pune", region: "Maharashtra", country: "IN", distanceKm: 640 };

describe("LocationCheckBlock", () => {
  it("shows nothing without a flagged check", () => {
    expect(renderToStaticMarkup(<LocationCheckBlock check={null} />)).toBe("");
    expect(renderToStaticMarkup(<LocationCheckBlock check={check} />)).toBe("");
  });
  it("fake location", () => {
    const html = renderToStaticMarkup(<LocationCheckBlock check={{ ...check, mocked: true }} />);
    expect(html).toContain("Fake location");
    expect(html).toContain("The phone reported that this location came from a fake-GPS (mock location) app.");
    expect(html).not.toContain("Network location far away");
  });
  it("network far, both together", () => {
    const html = renderToStaticMarkup(<LocationCheckBlock check={{ ...check, mocked: true, networkFar: true }} />);
    expect(html).toContain("Network location far away");
    expect(html).toContain("Pune, Maharashtra, about 640 km");
    expect(html).toContain("Fake location");
  });
});

describe("LocationFlagsSummary", () => {
  it("renders nothing when both are 0 or flags unknown", () => {
    expect(renderToStaticMarkup(<LocationFlagsSummary flags={{ mocked: 0, far: 0 }} active={false} onToggle={() => {}} />)).toBe("");
    expect(renderToStaticMarkup(<LocationFlagsSummary flags={null} active={false} onToggle={() => {}} />)).toBe("");
  });
  it("shows the line and the toggle", () => {
    const html = renderToStaticMarkup(<LocationFlagsSummary flags={{ mocked: 3, far: 1 }} active={false} onToggle={() => {}} />);
    expect(html).toContain("⚠ 3 files with a fake location · 1 file with its network location far away");
    expect(html).toContain("Show these files");
    expect(renderToStaticMarkup(<LocationFlagsSummary flags={{ mocked: 3, far: 1 }} active onToggle={() => {}} />)).toContain("Show all files");
  });
});

describe("tile chips", () => {
  it("flagged files get warning chips", () => {
    const f = { locationCheck: { ...check, mocked: true, networkFar: true }, labels: [], processing: null } as unknown as EvidenceItem;
    const keys = tileChips(f).map((c) => c.key);
    expect(keys).toContain("mocked");
    expect(keys).toContain("netfar");
  });
});
