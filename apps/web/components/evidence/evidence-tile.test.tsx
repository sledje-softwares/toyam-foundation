// D74: a video with a poster frame shows a play glyph and its length; without a frame it keeps the type chip. Rendered
// outside the file-cache provider, so the image itself stays in its placeholder state (no network in tests).
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CachedFile } from "@/lib/file-cache/view-core";
import type { EvidenceItem } from "@/lib/evidence-item";
import { EvidenceThumb, EvidenceTile, hasVideoFrame } from "./evidence-tile";

const SHA = (c: string) => c.repeat(64);
const cached = (over: Partial<CachedFile> = {}): CachedFile => ({
  evidenceId: "e1",
  caseId: "c1",
  mime: "video/mp4",
  original: { sha256: SHA("a"), size: 40_000_000 },
  w384: null,
  w512: null,
  w1024: null,
  w1600: null,
  ...over,
});
const FRAME = { sha256: SHA("f"), size: 41_000, width: 512 };

const item = (over: Partial<EvidenceItem> = {}): EvidenceItem => ({
  id: "e1",
  type: "video",
  name: "CCTV gate.mp4",
  mime: "video/mp4",
  source: "camera",
  server_received_at: "2026-12-01T10:00:00Z",
  relevance: "unreviewed",
  file: cached({ w512: FRAME }),
  labels: [],
  description: null,
  comments: [],
  ocr: null,
  processing: "done",
  matchScore: null,
  matchFrom: null,
  media: { durationMs: 83_000 },
  ...over,
});

describe("EvidenceThumb for videos (D74)", () => {
  it("a frame: play glyph and the length pill, no type chip", () => {
    const html = renderToStaticMarkup(<EvidenceThumb file={item()} />);
    expect(html).toContain(">1:23<");
    expect(html).toContain("bg-black/55"); // the play circle
    expect(html).not.toContain(">MP4<");
  });
  it("a frame with an unknown length: play glyph, no pill", () => {
    for (const media of [null, undefined, { durationMs: null }]) {
      const html = renderToStaticMarkup(<EvidenceThumb file={item({ media })} />);
      expect(html).toContain("bg-black/55");
      expect(html).not.toMatch(/>\d+:\d\d</);
    }
  });
  it("no frame (older APK): today's chip, no overlay", () => {
    const f = item({ file: cached() });
    expect(hasVideoFrame(f)).toBe(false);
    const html = renderToStaticMarkup(<EvidenceThumb file={f} />);
    expect(html).toContain(">MP4<");
    expect(html).not.toContain("bg-black/55");
    expect(html).not.toContain(">1:23<");
  });
  it("photos never get the overlay, even with a 512 copy and stray media", () => {
    const photo = item({ type: "photo", mime: "image/jpeg", file: cached({ mime: "image/jpeg", w512: FRAME }) });
    expect(hasVideoFrame(photo)).toBe(false);
    expect(renderToStaticMarkup(<EvidenceThumb file={photo} />)).not.toContain("bg-black/55");
  });
  it("the overlay is decorative; the tile's button names the clip and its length", () => {
    const html = renderToStaticMarkup(<EvidenceTile item={item()} onOpen={() => {}} />);
    expect(html).toContain('aria-label="View CCTV gate.mp4, video, 1 min 23 s"');
    expect(html).toMatch(/<span aria-hidden="true" class="pointer-events-none absolute inset-0">/);
    const unknown = renderToStaticMarkup(<EvidenceTile item={item({ media: null })} onOpen={() => {}} />);
    expect(unknown).toContain('aria-label="View CCTV gate.mp4, video"');
  });
});

// D86: a recording tile (audio, no picture) shows a microphone and its length; the tile names parts or the crop.
describe("recording tiles", () => {
  const rec = (over: Partial<EvidenceItem> = {}) =>
    item({
      type: "audio",
      mime: "audio/mp4",
      name: "Audio recording",
      file: null,
      media: { durationMs: 165_000 },
      recording: { recordingId: "r1", kind: "whole", cropNo: null, partCount: 3, lengthMs: 165_000, segments: [], anchorId: "e1", line: null, cutting: null, jobId: null, canRetry: false, parts: [] },
      ...over,
    });
  it("shows the length and the parts line, with no per-file open / download buttons", () => {
    const html = renderToStaticMarkup(<EvidenceTile item={rec()} onOpen={() => {}} />);
    expect(html).toContain("2:45");
    expect(html).toContain("3 parts · 2:45");
    expect(html).not.toContain("Open original");
  });
  it("flags a failed cut", () => {
    const f = rec();
    const html = renderToStaticMarkup(<EvidenceTile item={{ ...f, recording: { ...f.recording!, cutting: "failed" } }} onOpen={() => {}} />);
    expect(html).toContain("Cutting failed");
  });
});
