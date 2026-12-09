"use client";

import { useState } from "react";
import { fileHref } from "@/lib/evidence-view-core";
import { formatDate } from "@/lib/format";
import { formatBytes } from "@/lib/tasks";
import { chosenSummary, type InsurerFile } from "@/lib/insurer-files";
import { EvidenceThumb } from "@/components/evidence/evidence-tile";

/**
 * D81: one insurer file as a row: thumbnail (opens the file in a new tab), name, AI category, size and the mail it came
 * with. `control` is the checkbox / button at the start or end of the row.
 */
export function InsurerFileRow({
  f,
  lead,
  trail,
  meta,
  labelFor,
}: {
  f: InsurerFile;
  lead?: React.ReactNode;
  trail?: React.ReactNode;
  meta?: React.ReactNode;
  /** The checkbox's id: the text then toggles it too. */
  labelFor?: string;
}) {
  const Text = labelFor ? "label" : "div";
  return (
    <div className="flex items-center gap-3 py-2">
      {lead}
      <a
        href={fileHref("evidence", f.id)}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Open ${f.name} in a new tab`}
        className="shrink-0 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        <EvidenceThumb file={{ file: f.file, name: f.name, mime: f.mime, type: f.type, media: null }} className="size-14 rounded-md" compact />
      </a>
      <Text {...(labelFor ? { htmlFor: labelFor } : {})} className={`min-w-0 flex-1 text-sm ${labelFor ? "cursor-pointer" : ""}`}>
        <p className="truncate font-medium" title={f.name}>
          {f.name}
        </p>
        <p className="truncate text-text-muted">
          {[f.category ?? "Not labelled yet", f.size ? formatBytes(f.size) : null].filter(Boolean).join(" · ")}
        </p>
        {meta ?? (
          <p className="truncate text-xs text-text-muted" title={f.mailSubject ?? undefined}>
            {f.mailSubject ? `Mail: ${f.mailSubject}` : "Insurer mail"}
            {f.mailReceivedAt ? ` · ${formatDate(f.mailReceivedAt)}` : ""}
          </p>
        )}
      </Text>
      {trail}
    </div>
  );
}

/**
 * D81 at /tasks/new: "Files from the insurer (n)", collapsed, every file unticked. Ticked files are posted as repeated
 * `share_evidence_id` fields and shared with the operator once the task exists (share_task_files).
 */
export function InsurerFilesPicker({
  files,
  note,
  onChange,
  name = "share_evidence_id",
  defaultOpen = false,
}: {
  /** Shareable files only. */
  files: InsurerFile[];
  /** "2 other files (Word) … stay with the office", or null. */
  note: string | null;
  onChange?: () => void;
  name?: string;
  defaultOpen?: boolean;
}) {
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  if (files.length === 0 && !note) return null;
  // all from one mail (the usual case): say the mail once instead of on every row
  const mails = new Set(files.map((f) => `${f.mailSubject ?? ""}|${f.mailReceivedAt ?? ""}`));
  const one = mails.size === 1 ? files[0] : undefined;
  const toggle = (id: string, on: boolean) => {
    setChosen((cur) => {
      const next = new Set(cur);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
    onChange?.();
  };
  return (
    <details className="group rounded-lg border border-border bg-surface" open={defaultOpen}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 py-2 text-sm [&::-webkit-details-marker]:hidden">
        <svg viewBox="0 0 20 20" aria-hidden="true" className="size-4 shrink-0 text-text-muted transition-transform group-open:rotate-90">
          <path d="M7 5l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="font-medium">Files from the insurer ({files.length})</span>
        <span className="text-text-muted">· {chosenSummary(chosen.size)}</span>
      </summary>
      <div className="border-t border-border px-4 pb-3 pt-1">
        <p className="py-2 text-xs text-text-muted">
          Tick the files the operator should have on site. They see only these files (with the AI description), never the mail.
          {one?.mailSubject && (
            <span className="mt-1 block">
              From the mail “{one.mailSubject}”{one.mailReceivedAt ? ` of ${formatDate(one.mailReceivedAt)}` : ""}.
            </span>
          )}
        </p>
        {files.length > 0 && (
          <ul className="divide-y divide-border">
            {files.map((f) => (
              <li key={f.id}>
                <InsurerFileRow
                  f={f}
                  labelFor={`share-${f.id}`}
                  meta={one ? <></> : undefined}
                  lead={
                    <input
                      type="checkbox"
                      id={`share-${f.id}`}
                      name={name}
                      value={f.id}
                      checked={chosen.has(f.id)}
                      onChange={(e) => toggle(f.id, e.target.checked)}
                      className="size-5 shrink-0 accent-primary"
                    />
                  }
                />
              </li>
            ))}
          </ul>
        )}
        {note && <p className="pt-2 text-xs text-text-muted">{note}</p>}
      </div>
    </details>
  );
}
