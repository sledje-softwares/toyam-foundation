"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, StatusBadge } from "@/components/ui";
import { EvidenceThumb, hasVideoFrame } from "@/components/evidence/evidence-tile";
import { EvidenceViewer, useViewerList } from "@/components/evidence/evidence-viewer";
import { Icon } from "@/components/evidence/icons";
import { formatDateTime, ROLE_LABELS } from "@/lib/format";
import { TASK_KIND_LABELS } from "@/lib/cases";
import { taskChipIds } from "@/lib/case-page";
import { videoLabel, type EvidenceItem } from "@/lib/evidence-item";
import { cutStatusLine, recordingLine } from "@/lib/recordings";
import type { Enums } from "@/lib/database.types";

/** A file posted with a message: the same shape the evidence viewer opens. */
export type ThreadFile = EvidenceItem;

export type ThreadMessage = {
  id: string;
  created_at: string;
  kind: Enums<"message_kind">;
  body: string | null;
  visibility: string;
  withdrawn_at: string | null;
  sender: { full_name: string; role: Enums<"user_role"> } | null;
  task: { title: string; kind: Enums<"task_kind">; status: Enums<"task_status"> } | null;
  files: ThreadFile[];
};

function StaffOnly() {
  return <Badge tone="warning">Staff only</Badge>;
}

/** A small muted chip with the task name, on the first message of a run on that task. */
function TaskChip({ title }: { title: string }) {
  return (
    <span className="max-w-full truncate rounded-full bg-slate-100 px-2 py-0.5 text-xs text-text-muted" title={title}>
      {title}
    </span>
  );
}

/**
 * The message's files as 64 px thumbnails (file name on hover and for screen readers); a click opens the evidence
 * viewer, where ← / → walk the message's files.
 */
function Files({ files, onOpen }: { files: ThreadFile[]; onOpen: (id: string) => void }) {
  if (files.length === 0) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-2" aria-label={`${files.length} ${files.length === 1 ? "file" : "files"}`}>
      {files.map((f) => {
        const comments = f.comments.length;
        const video = videoLabel(f);
        // A video frame carries its length bottom-right: the comment count moves to the top corner.
        const countAt = hasVideoFrame(f) ? "top-0.5" : "bottom-0.5";
        return (
          <li key={f.id}>
            <button
              type="button"
              onClick={() => onOpen(f.id)}
              title={f.withdrawn ? `${f.name} (withdrawn)` : f.name}
              className={`group relative block size-16 overflow-hidden rounded-lg border border-slate-200 transition-colors hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${f.withdrawn ? "opacity-50" : ""}`}
            >
              <EvidenceThumb file={f} className="size-full" compact />
              <span className="sr-only">
                Open {f.name}
                {video ? `, ${video.toLowerCase()}` : ""}
                {f.withdrawn ? " (withdrawn)" : ""}
                {comments > 0 ? `, ${comments} operator ${comments === 1 ? "comment" : "comments"}` : ""}
              </span>
              {comments > 0 && (
                <span aria-hidden="true" className={`absolute right-0.5 ${countAt} flex items-center gap-0.5 rounded-full bg-surface/90 px-1 text-[10px] font-medium text-text`}>
                  <Icon name="comment" className="size-3" />
                  {comments}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** D86: under a recording's tile(s): "3 parts" or the crop line, and the cut job's state. */
function RecordingLines({ files }: { files: ThreadFile[] }) {
  const tiles = files.filter((f) => f.recording);
  if (tiles.length === 0) return null;
  const crop = tiles.find((f) => f.recording?.line)?.recording;
  const status = cutStatusLine(tiles.find((f) => f.recording?.cutting)?.recording);
  const whole = tiles.filter((f) => f.recording?.kind === "whole");
  return (
    <div className="mt-1.5 space-y-0.5 text-xs text-text-muted">
      {crop?.line && <p>{crop.line}</p>}
      {whole.map((f) => (
        <p key={f.id}>
          {f.type === "audio" ? "Audio" : "Video"} recording · {recordingLine(f)}
        </p>
      ))}
      {status && <p className={tiles.some((f) => f.recording?.cutting === "failed") ? "text-danger" : ""}>{status}</p>}
    </div>
  );
}

const ENTER = "transition duration-300 ease-out starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none";

/**
 * The case thread, oldest first. Staff-only messages (D32) are amber with a "Staff only" badge. The task name shows
 * once per run of messages on the same task. On wide screens the list scrolls inside its own box and opens at the latest
 * message; messages that arrive after the page loaded (e.g. the one just sent) slide in and are scrolled into view.
 */
export function ThreadView({ messages, caseRef }: { messages: ThreadMessage[]; caseRef?: string }) {
  const [initialIds] = useState(() => new Set(messages.map((m) => m.id)));
  const box = useRef<HTMLOListElement>(null);
  const count = useRef(messages.length);
  const chips = useMemo(() => taskChipIds(messages), [messages]);
  const allFiles = useMemo(() => messages.flatMap((m) => m.files), [messages]);
  const viewer = useViewerList(allFiles);

  // Open at the latest message (inside the box only, so the page itself does not jump).
  useEffect(() => {
    const el = box.current;
    if (el && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
  }, []);

  // A new message: bring it into view.
  useEffect(() => {
    if (messages.length > count.current) {
      const last = box.current?.lastElementChild as HTMLElement | null;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      last?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    }
    count.current = messages.length;
  }, [messages.length]);

  return (
    <>
      <ol
        ref={box}
        id="thread-messages"
        className="space-y-3 lg:max-h-[min(65vh,48rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-1"
        aria-label="Case thread"
        tabIndex={-1}
      >
        {messages.map((m) => {
          const staff = m.visibility === "staff";
          const enter = initialIds.has(m.id) ? "" : ENTER;
          const time = (
            <time dateTime={m.created_at} className="text-xs text-text-muted">
              {formatDateTime(m.created_at)}
            </time>
          );

          if (m.kind === "system") {
            return (
              <li key={m.id} className={`flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-sm text-text-muted ${enter}`}>
                {time}
                <span>{m.body}</span>
                {staff && <StaffOnly />}
              </li>
            );
          }

          if (m.kind === "request") {
            return (
              <li key={m.id} className={`rounded-xl border border-blue-200 bg-primary-soft/70 p-3 text-sm ${enter}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="info">Request</Badge>
                  {m.task && (
                    <>
                      <span className="font-medium">{m.task.title}</span>
                      <span className="text-text-muted">{TASK_KIND_LABELS[m.task.kind]}</span>
                      <StatusBadge kind="task_status" value={m.task.status} />
                    </>
                  )}
                  {staff && <StaffOnly />}
                  <span className="ml-auto">{time}</span>
                </div>
                {m.body && <p className="mt-1 whitespace-pre-wrap break-words">{m.body}</p>}
                {m.sender && <p className="mt-1 text-xs text-text-muted">By {m.sender.full_name}</p>}
              </li>
            );
          }

          return (
            <li
              key={m.id}
              className={`rounded-xl border p-3 text-sm ${staff ? "border-l-4 border-amber-200 border-l-amber-400 bg-warning-soft" : "border-slate-200 bg-surface"} ${enter}`}
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium">{m.sender?.full_name ?? "Unknown"}</span>
                {m.sender && <span className="text-xs text-text-muted">{ROLE_LABELS[m.sender.role]}</span>}
                {staff && <StaffOnly />}
                {m.task && chips.has(m.id) && <TaskChip title={m.task.title} />}
                <span className="ml-auto">{time}</span>
              </div>
              {m.withdrawn_at ? (
                <p className="mt-1 italic text-text-muted">Message withdrawn by the sender.</p>
              ) : (
                <>
                  {m.body && <p className="mt-1 whitespace-pre-wrap break-words">{m.body}</p>}
                  <Files files={m.files} onOpen={(id) => viewer.open(m.files, id)} />
                  <RecordingLines files={m.files} />
                </>
              )}
            </li>
          );
        })}
      </ol>
      <EvidenceViewer items={viewer.items} openId={viewer.openId} onOpenIdChange={viewer.setOpenId} caseRef={caseRef} />
    </>
  );
}
