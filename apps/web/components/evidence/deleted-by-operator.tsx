"use client";

// D80: files the operator who sent them has deleted. Collapsed below the evidence board, never mixed into its groups,
// filters, missing slots or counts. Each row: thumbnail (opens the file), name, who sent / deleted it and when, and
// Restore (office owner, orchestrator, admin) behind a confirm with an optional reason.
// Spec: docs/21-images-and-pdfs/B-delete-restore.md.

import { useState, useTransition } from "react";
import { Button, toast, useConfirm } from "@/components/ui";
import { fileHref } from "@/lib/evidence-view-core";
import { formatDateTime } from "@/lib/format";
import { EvidenceThumb, type ThumbFile } from "./evidence-tile";

export type DeletedFile = ThumbFile & {
  id: string;
  sentBy: string | null;
  sentAt: string;
  deletedBy: string | null;
  deletedAt: string;
};

const TYPE_WORD: Record<string, string> = { photo: "photo", video: "video", audio: "voice note", document: "document" };

export function DeletedByOperator({
  files,
  caseRef,
  canRestore,
  restore,
}: {
  files: DeletedFile[];
  caseRef: string;
  canRestore: boolean;
  restore: (fd: FormData) => Promise<{ error: string | null }>;
}) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [, start] = useTransition();
  if (files.length === 0) return null;

  async function onRestore(f: DeletedFile) {
    const reason = await confirm({
      title: "Restore this file?",
      body: "It goes back into the thread, checklist and report for everyone, including the operator.",
      confirmLabel: "Restore",
      reason: { label: "Reason (optional)", required: false, maxLength: 500, placeholder: "e.g. Operator deleted it by mistake" },
    });
    if (reason === null) return;
    const fd = new FormData();
    fd.set("evidence_id", f.id);
    fd.set("case_ref", caseRef);
    if (reason.trim()) fd.set("reason", reason.trim());
    setBusy(f.id);
    start(async () => {
      const res = await restore(fd);
      setBusy(null);
      if (res.error) toast({ kind: "error", title: "Could not restore the file", message: res.error });
      else toast({ kind: "success", message: "File restored." });
    });
  }

  return (
    <details className="group mt-8 rounded-lg border border-border bg-surface">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 py-2 text-sm font-semibold text-text marker:hidden">
        <span aria-hidden="true" className="inline-block transition-transform group-open:rotate-90">›</span>
        Deleted by operator
        <span className="rounded-full bg-slate-100 px-2 text-xs font-medium text-text-muted">{files.length}</span>
        <span className="ml-auto hidden text-xs font-normal text-text-muted sm:inline">Not in the thread, checklist or report</span>
      </summary>
      <ul className="divide-y divide-border border-t border-border">
        {files.map((f) => (
          <li key={f.id} className="flex items-center gap-3 px-4 py-3">
            <a
              href={fileHref("evidence", f.id)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${f.name}`}
              className="shrink-0 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <EvidenceThumb file={f} className="size-14 rounded-md" compact />
            </a>
            <div className="min-w-0 flex-1 text-sm">
              <p className="truncate font-medium text-text" title={f.name}>{f.name}</p>
              <p className="text-xs text-text-muted">
                Sent by {f.sentBy ?? "the operator"} · {formatDateTime(f.sentAt)}
              </p>
              <p className="text-xs text-text-muted">
                Deleted by {f.deletedBy ?? "the operator"} · {formatDateTime(f.deletedAt)}
              </p>
            </div>
            {canRestore && (
              <Button
                variant="secondary"
                disabled={busy === f.id}
                onClick={() => void onRestore(f)}
                aria-label={`Restore ${TYPE_WORD[f.type] ?? "file"} ${f.name}`}
              >
                {busy === f.id ? "Restoring…" : "Restore"}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
