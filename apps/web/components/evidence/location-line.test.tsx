import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { evidenceLocation } from "@/lib/location";
import { LocationLine } from "./location-line";

describe("evidenceLocation (D79)", () => {
  it("camera photo: coordinates · place · IST time, with a maps link", () => {
    expect(
      evidenceLocation({
        capture_source: "camera", evidence_type: "photo", latitude: 26.8467, longitude: 80.9462,
        capture_place: "Hazratganj, Lucknow", capture_time_source: "shutter", device_captured_at: "2026-12-07T09:02:00Z",
      }),
    ).toEqual({
      text: "26.8467, 80.9462 · Hazratganj, Lucknow · 07 Dec 2026, 14:32",
      mapsHref: "https://www.google.com/maps/search/?api=1&query=26.846700,80.946200",
    });
  });
  it("gallery file without GPS or EXIF time: No location only", () => {
    expect(evidenceLocation({ capture_source: "gallery", evidence_type: "photo", device_captured_at: "2026-12-07T09:02:00Z", capture_time_source: "file" }))
      .toEqual({ text: "No location", mapsHref: null });
  });
  it("insurer attachment without GPS: no line; video: its own creation time", () => {
    expect(evidenceLocation({ capture_source: "email_attachment", evidence_type: "photo" })).toBeNull();
    expect(evidenceLocation({ capture_source: "gallery", evidence_type: "video", capture_time_source: "file", media_info: { recorded_at: "2026-12-07T09:02:00Z" } }))
      .toEqual({ text: "No location · 07 Dec 2026, 14:32", mapsHref: null });
  });
});

describe("LocationLine", () => {
  it("links coordinates to maps in a new tab", () => {
    const html = renderToStaticMarkup(<LocationLine location={{ text: "1.0000, 2.0000", mapsHref: "https://www.google.com/maps/search/?api=1&query=1,2" }} />);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("1.0000, 2.0000");
  });
  it("No location is plain muted text", () => {
    const html = renderToStaticMarkup(<LocationLine location={{ text: "No location", mapsHref: null }} />);
    expect(html).not.toContain("<a");
    expect(html).toContain("text-text-muted");
  });
});
