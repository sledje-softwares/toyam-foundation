import { describe, expect, it } from "vitest";
import { buildMeta, collapseRecordings, croppedLine, cutStatusLine, parseCrops, recordingFields, recordingLine, segmentsFor, timeline, totalLength, type Collapsible } from "./recordings";

const R = "rec-1";
const part = (n: number, ms: number | null, over: Partial<Collapsible> = {}): Collapsible => ({
  id: `p${n}`,
  type: "video",
  name: `REC_p${n}.mp4`,
  source: "camera",
  size: 100,
  recordingId: R,
  recordingPart: n,
  recordingDurationMs: ms,
  croppedOut: false,
  ...over,
});
const plain: Collapsible = { id: "photo", type: "image", name: "a.jpg", source: "camera" };

describe("recordingFields", () => {
  it("reads the columns and tolerates their absence", () => {
    expect(recordingFields({ recording_id: R, recording_part: 2, recording_duration_ms: 60000, cropped_out_at: "2026-12-10T10:00:00Z" })).toEqual({
      recordingId: R,
      recordingPart: 2,
      recordingDurationMs: 60000,
      croppedOut: true,
    });
    expect(recordingFields({})).toEqual({ recordingId: null, recordingPart: null, recordingDurationMs: null, croppedOut: false });
  });
});

describe("parseCrops", () => {
  it("sorts, trims names and drops malformed entries", () => {
    expect(parseCrops([{ start_ms: 5000, end_ms: 9000, name: " B " }, { start_ms: 0, end_ms: 1000 }, { start_ms: 4, end_ms: 2 }, "x"])).toEqual([
      { startMs: 0, endMs: 1000, name: null },
      { startMs: 5000, endMs: 9000, name: "B" },
    ]);
    expect(parseCrops(null)).toEqual([]);
  });
});

describe("timeline / segmentsFor", () => {
  const tl = timeline([
    { id: "b", part: 2, durationMs: 60000, croppedOut: false },
    { id: "a", part: 1, durationMs: 60000, croppedOut: false },
    { id: "c", part: 3, durationMs: 30000, croppedOut: false },
  ]);
  it("lays parts end to end", () => expect(tl.map((p) => [p.id, p.startMs])).toEqual([["a", 0], ["b", 60000], ["c", 120000]]));
  it("plays all parts when uncropped", () => expect(segmentsFor(tl, null).map((s) => s.evidenceId)).toEqual(["a", "b", "c"]));
  it("cuts a crop across parts", () => {
    expect(segmentsFor(tl, { startMs: 50000, endMs: 70000 })).toEqual([
      { evidenceId: "a", part: 1, fromMs: 50000, toMs: null },
      { evidenceId: "b", part: 2, fromMs: 0, toMs: 10000 },
    ]);
  });
  it("skips cropped-out parts", () => {
    const t2 = timeline([{ id: "a", part: 1, durationMs: 60000, croppedOut: true }, { id: "b", part: 2, durationMs: 60000, croppedOut: false }]);
    expect(segmentsFor(t2, null).map((s) => s.evidenceId)).toEqual(["b"]);
  });
  it("sums lengths, null when one is unknown", () => {
    expect(totalLength([{ durationMs: 1000 }, { durationMs: 2000 }])).toBe(3000);
    expect(totalLength([{ durationMs: 1000 }, { durationMs: null }])).toBeNull();
  });
});

describe("collapseRecordings", () => {
  const parts = [part(1, 60000), part(2, 60000), part(3, 30000)];
  it("makes one tile for an uncropped recording, in the place of its first part", () => {
    const out = collapseRecordings([plain, ...parts], new Map());
    expect(out.map((i) => i.id)).toEqual(["photo", "rec:rec-1"]);
    const t = out[1].recording!;
    expect(t).toMatchObject({ kind: "whole", partCount: 3, lengthMs: 150000, anchorId: "p1" });
    expect(t.segments).toHaveLength(3);
    expect(out[1].media).toEqual({ durationMs: 150000 });
    expect(out[1].size).toBe(300);
    expect(recordingLine(out[1])).toBe("3 parts · 2:30");
  });
  it("names audio and video", () => {
    expect(collapseRecordings([part(1, 1000, { type: "audio" })], new Map())[0].name).toBe("Audio recording");
    expect(collapseRecordings([part(1, 1000)], new Map())[0].name).toBe("Video recording");
  });
  it("makes one tile per crop while the job is waiting", () => {
    const metas = buildMeta(
      [
        { recording_id: R, seq: 1, crops: [{ start_ms: 0, end_ms: 10000, name: null }], total_ms: 150000, kept_ms: 10000 },
        { recording_id: R, seq: 2, crops: [{ start_ms: 50000, end_ms: 70000, name: "Driver" }, { start_ms: 100000, end_ms: 130000, name: null }], total_ms: 150000, kept_ms: 50000 },
      ],
      [{ id: "j1", recording_id: R, status: "waiting", due_at: "2026-12-12T08:35:00Z", erased_at: null, last_error: null }],
    );
    const out = collapseRecordings([part(1, 60000), part(2, 60000), part(3, 30000)], metas);
    expect(out.map((i) => [i.id, i.name])).toEqual([["rec:rec-1:c1", "Driver"], ["rec:rec-1:c2", "Crop 2"]]);
    expect(out[0].recording!.segments.map((s) => s.evidenceId)).toEqual(["p1", "p2"]);
    expect(out[0].media).toEqual({ durationMs: 20000 });
    expect(out[0].recording!.line).toBe("Cropped by operator · 2 crops · 0:50 kept of 2:30 · rest erased on 12/12/2026 14:05");
    expect(recordingLine(out[1])).toBe("Crop 2 · 0:30");
  });
  it("hides cropped-out parts but keeps their length on the timeline", () => {
    const metas = buildMeta([{ recording_id: R, seq: 1, crops: [{ start_ms: 70000, end_ms: 90000, name: null }], total_ms: 150000, kept_ms: 20000 }], null);
    const out = collapseRecordings([part(1, 60000, { croppedOut: true }), part(2, 60000), part(3, 30000, { croppedOut: true })], metas);
    expect(out).toHaveLength(1);
    expect(out[0].recording!.segments).toEqual([{ evidenceId: "p2", part: 2, fromMs: 10000, toMs: 30000 }]);
  });
  it("shows nothing for the parts once the job is done and keeps the cut files as normal files", () => {
    const metas = buildMeta(
      [{ recording_id: R, seq: 1, crops: [{ start_ms: 0, end_ms: 10000, name: "A" }], total_ms: 60000, kept_ms: 10000 }],
      [{ id: "j1", recording_id: R, status: "done", due_at: "2026-12-12T08:35:00Z", erased_at: "2026-12-12T09:00:00Z", last_error: null }],
    );
    const cut: Collapsible = { id: "cut1", type: "video", name: "A.mp4", source: "recording_cut", recordingId: R, recordingPart: 1 };
    const out = collapseRecordings([part(1, 60000, { croppedOut: true }), cut], metas);
    expect(out.map((i) => i.id)).toEqual(["cut1"]);
    expect(out[0].cutFrom).toBe(true);
    expect(out[0].recording).toBeUndefined();
  });
  it("carries the job state and retry right", () => {
    const meta = (status: string) =>
      buildMeta([{ recording_id: R, seq: 1, crops: [{ start_ms: 0, end_ms: 10000, name: null }], total_ms: 60000, kept_ms: 10000 }], [{ id: "j1", recording_id: R, status, due_at: "2026-12-12T08:35:00Z", erased_at: null, last_error: "x" }]);
    const running = collapseRecordings([part(1, 60000)], meta("running"))[0].recording!;
    expect(cutStatusLine(running)).toBe("Cutting the crops…");
    const failed = collapseRecordings([part(1, 60000)], meta("failed"), { canRetry: true })[0].recording!;
    expect(cutStatusLine(failed)).toBe("Cutting failed — orchestrator notified");
    expect(failed.canRetry).toBe(true);
    expect(collapseRecordings([part(1, 60000)], meta("failed"))[0].recording!.canRetry).toBe(false);
    expect(cutStatusLine(collapseRecordings([part(1, 60000)], meta("waiting"))[0].recording)).toBeNull();
  });
  it("croppedLine uses the erase time once done", () => {
    const m = buildMeta(
      [{ recording_id: R, seq: 1, crops: [{ start_ms: 0, end_ms: 10000, name: null }], total_ms: 60000, kept_ms: 10000 }],
      [{ id: "j", recording_id: R, status: "done", due_at: "2026-12-12T08:35:00Z", erased_at: "2026-12-12T09:00:00Z", last_error: null }],
    ).get(R)!;
    expect(croppedLine(m)).toBe("Cropped by operator · 1 crop · 0:10 kept of 1:00 · rest erased on 12/12/2026 14:30");
  });
});
