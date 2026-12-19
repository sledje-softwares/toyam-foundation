"use client";

import { useRef, useState, useTransition } from "react";
import { fileHref } from "@/lib/evidence-view-core";
import { formatClipDuration, type EvidenceItem } from "@/lib/evidence-item";
import { cutStatusLine, nextSegment, segmentDone, type RecordingTile } from "@/lib/recordings";
import { Button, toast } from "@/components/ui";
import { retryRecordingCutAction } from "@/app/(app)/cases/[ref]/actions";
import { Icon } from "./icons";

const GONE_TEXT = "Erased after the operator's crop";

/**
 * Plays a recording: its parts one after the other (HTML5 video / audio, next part on `ended`), or one crop (seek to its
 * start, move on at its end). Sources are the staff file links (`/files/evidence/{id}`, a fresh link per request); a link
 * that answers 410 shows "Erased after the operator's crop" instead of an error.
 */
export function RecordingPlayer({ f }: { f: EvidenceItem }) {
  const t = f.recording!;
  const [index, setIndex] = useState(0);
  // gone / failed belong to the part they were seen on (moving to another part clears them)
  const [problem, setProblem] = useState<{ at: number; kind: "gone" | "failed" } | null>(null);
  const gone = problem?.at === index && problem.kind === "gone";
  const failed = problem?.at === index && problem.kind === "failed";
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const autoplay = useRef(false);
  const seg = t.segments[index];
  const video = f.type === "video";
  const count = t.segments.length;

  const advance = () => {
    const n = nextSegment(index, count);
    if (n === null) return;
    autoplay.current = true;
    setIndex(n);
  };

  const onError = async () => {
    // A 410 from the link route means the part was erased; anything else is a plain failure.
    try {
      const r = await fetch(fileHref("evidence", seg.evidenceId), { method: "HEAD", redirect: "manual" });
      if (r.status === 410) return setProblem({ at: index, kind: "gone" });
    } catch {
      // fall through
    }
    setProblem({ at: index, kind: "failed" });
  };

  const common = {
    ref: media,
    controls: true,
    preload: "metadata" as const,
    className: video ? "max-h-full max-w-full" : "w-full max-w-md",
    "aria-label": f.name,
    onLoadedMetadata: () => {
      if (media.current && seg.fromMs > 0) media.current.currentTime = seg.fromMs / 1000;
      if (autoplay.current) {
        autoplay.current = false;
        void media.current?.play().catch(() => undefined);
      }
    },
    onTimeUpdate: () => {
      if (media.current && segmentDone(seg, media.current.currentTime)) {
        media.current.pause();
        advance();
      }
    },
    onEnded: advance,
    onError,
  };

  return (
    <div className="flex h-full min-h-56 flex-col items-center justify-center gap-3 bg-slate-950 p-3">
      {gone ? (
        <p role="status" className="rounded-md bg-slate-800 px-4 py-3 text-sm text-slate-100">
          {GONE_TEXT}
        </p>
      ) : failed ? (
        <p role="alert" className="rounded-md bg-slate-800 px-4 py-3 text-sm text-slate-100">
          This part could not be played. Try again, or download it.
        </p>
      ) : video ? (
        <video key={seg.evidenceId + ":" + index} src={fileHref("evidence", seg.evidenceId)} playsInline {...common} />
      ) : (
        <>
          <span className="flex size-16 items-center justify-center rounded-full bg-slate-800 text-slate-200">
            <Icon name="mic" className="size-8" />
          </span>
          <audio key={seg.evidenceId + ":" + index} src={fileHref("evidence", seg.evidenceId)} {...common} />
        </>
      )}
      {count > 1 && (
        <div role="group" aria-label="Parts" className="flex flex-wrap items-center justify-center gap-1.5 text-xs text-slate-300">
          <span aria-live="polite">
            Part {index + 1} of {count}
          </span>
          {t.segments.map((s, i) => (
            <button
              key={s.evidenceId + i}
              type="button"
              aria-pressed={i === index}
              onClick={() => setIndex(i)}
              className={`inline-flex min-h-8 min-w-8 items-center justify-center rounded px-2 tabular-nums ${i === index ? "bg-white text-slate-900" : "bg-slate-800 hover:bg-slate-700"}`}
            >
              {i + 1}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The viewer's "Recording" block: what it is, the crop line, cut job state with Retry, and the parts to download. */
export function RecordingNotes({ f, caseRef }: { f: EvidenceItem; caseRef: string }) {
  const t: RecordingTile = f.recording!;
  const [busy, start] = useTransition();
  const status = cutStatusLine(t);
  const retry = () => {
    if (!t.jobId) return;
    const fd = new FormData();
    fd.set("job_id", t.jobId);
    fd.set("case_ref", caseRef);
    start(async () => {
      const res = await retryRecordingCutAction(fd);
      if (res.error) toast({ kind: "error", title: "Could not retry the cut", message: res.error });
      else toast({ kind: "success", message: "Cutting started again." });
    });
  };
  return (
    <div className="space-y-2 text-sm">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">Recording</h3>
      <p>
        {t.kind === "crop"
          ? `Crop ${t.cropNo} · ${formatClipDuration(t.lengthMs) ?? "length unknown"}`
          : `${t.partCount} ${t.partCount === 1 ? "part" : "parts"} · ${formatClipDuration(t.lengthMs) ?? "length unknown"}`}
      </p>
      {t.line && <p className="text-text-muted">{t.line}</p>}
      {status && (
        <p className={t.cutting === "failed" ? "text-danger" : "text-text-muted"} role={t.cutting === "failed" ? "alert" : "status"}>
          {status}
        </p>
      )}
      {t.canRetry && t.jobId && (
        <Button type="button" variant="secondary" onClick={retry} disabled={busy}>
          {busy ? "Retrying…" : "Retry"}
        </Button>
      )}
      {t.kind === "whole" && t.parts.length > 0 && (
        <ul className="space-y-1 text-xs">
          {t.parts.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2">
              <span className="tabular-nums">
                Part {p.part}
                {formatClipDuration(p.durationMs) ? ` · ${formatClipDuration(p.durationMs)}` : ""}
              </span>
              <a href={fileHref("evidence", p.id, { download: true })} className="inline-flex min-h-8 items-center gap-1 rounded px-2 font-medium text-primary hover:bg-primary-soft">
                <Icon name="download" className="size-3.5" />
                Download
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Plays one video file in the viewer (a clip from the operator's gallery / another app, an office upload, a crop's cut
 * file). Until now the viewer showed such a video as its poster frame only. A file the browser cannot play (MOV / 3GP
 * kept as picked on an old app) or one erased after a crop says so instead of a broken player.
 */
export function VideoClipPlayer({ f }: { f: EvidenceItem }) {
  const [problem, setProblem] = useState<"gone" | "failed" | null>(null);
  const onError = async () => {
    try {
      const r = await fetch(fileHref("evidence", f.id), { method: "HEAD", redirect: "manual" });
      if (r.status === 410) return setProblem("gone");
    } catch {
      // fall through
    }
    setProblem("failed");
  };
  return (
    <div className="flex h-full min-h-56 flex-col items-center justify-center gap-3 bg-slate-950 p-3">
      {problem ? (
        <p role="alert" className="max-w-md rounded-md bg-slate-800 px-4 py-3 text-center text-sm text-slate-100">
          {problem === "gone" ? GONE_TEXT : "This video does not play in the browser. Download the original to watch it."}
        </p>
      ) : (
        <video
          key={f.id} src={fileHref("evidence", f.id)} controls playsInline preload="metadata"
          className="max-h-full max-w-full" aria-label={f.name} onError={onError}
        />
      )}
    </div>
  );
}
