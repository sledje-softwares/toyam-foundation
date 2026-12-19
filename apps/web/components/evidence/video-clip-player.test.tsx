// A plain video file (not a recording) plays in the viewer from the staff file link, with the browser's controls.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { EvidenceItem } from "@/lib/evidence-item";

vi.mock("@/app/(app)/cases/[ref]/actions", () => ({ retryRecordingCutAction: vi.fn() }));

const { VideoClipPlayer } = await import("./recording-player");

const item = { id: "e 1", type: "video", name: "CCTV gate.mp4" } as unknown as EvidenceItem;

describe("VideoClipPlayer", () => {
  it("renders a video with controls from the file link, metadata only until played", () => {
    const html = renderToStaticMarkup(<VideoClipPlayer f={item} />);
    expect(html).toContain('<video');
    expect(html).toContain('src="/files/evidence/e%201"');
    expect(html).toContain("controls");
    expect(html).toContain('preload="metadata"');
    expect(html).toContain('aria-label="CCTV gate.mp4"');
  });
});
