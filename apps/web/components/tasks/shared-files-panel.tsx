"use client";

import { useState, useTransition } from "react";
import { Button, toast, useConfirm } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { splitShares, type InsurerFile, type TaskShare } from "@/lib/insurer-files";
import type { TaskActionResult } from "@/lib/tasks-actions";
import { InsurerFileRow } from "./insurer-files-picker";

type Action = (fd: FormData) => Promise<TaskActionResult>;

function toastResult(res: TaskActionResult, failTitle: string): boolean {
  if (res.error) toast({ kind: "error", title: failTitle, message: res.error });
  else toast({ kind: "success", message: res.message ?? "Done." });
  return !res.error;
}

/**
 * D81 on /tasks/[id]: the insurer files the operator has (Stop sharing), "Share more files…" (open tasks only) and the
 * files no longer shared (history, who / when).
 */
export function SharedFilesPanel({
  taskId,
  files,
  shares,
  canShare,
  canUnshare,
  shareAction,
  unshareAction,
}: {
  taskId: string;
  /** Shareable insurer files of the case. */
  files: InsurerFile[];
  shares: TaskShare[];
  canShare: boolean;
  canUnshare: boolean;
  shareAction: Action;
  unshareAction: Action;
}) {
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const { active, stopped } = splitShares(shares);
  const byId = new Map(files.map((f) => [f.id, f]));
  const sharedFiles = files.filter((f) => active.has(f.id));
  const notShared = files.filter((f) => !active.has(f.id));

  const stop = async (f: InsurerFile) => {
    const ok = await confirm({
      title: `Stop sharing “${f.name}”?`,
      body: "The operator no longer sees this file on the phone. You can share it again later.",
      confirmLabel: "Stop sharing",
      tone: "warning",
    });
    if (!ok) return;
    const fd = new FormData();
    fd.set("task_id", taskId);
    fd.set("evidence_id", f.id);
    start(async () => {
      toastResult(await unshareAction(fd), "The file is still shared");
    });
  };
  const share = () => {
    const fd = new FormData();
    fd.set("task_id", taskId);
    for (const id of chosen) fd.append("share_evidence_id", id);
    start(async () => {
      if (toastResult(await shareAction(fd), "The files were not shared")) {
        setChosen(new Set());
        setAdding(false);
      }
    });
  };

  return (
    <div className="text-sm">
      {sharedFiles.length === 0 ? (
        <p className="text-text-muted">No insurer files shared with the operator.</p>
      ) : (
        <ul className="divide-y divide-border">
          {sharedFiles.map((f) => {
            const s = active.get(f.id)!;
            return (
              <li key={f.id}>
                <InsurerFileRow
                  f={f}
                  meta={
                    <p className="truncate text-xs text-text-muted">
                      Shared {formatDate(s.sharedAt)}
                      {s.sharedBy ? ` by ${s.sharedBy}` : ""}
                    </p>
                  }
                  trail={
                    canUnshare && (
                      <Button variant="ghost" onClick={() => void stop(f)} disabled={pending} className="min-h-11 shrink-0 sm:min-h-9">
                        Stop sharing
                      </Button>
                    )
                  }
                />
              </li>
            );
          })}
        </ul>
      )}

      {canShare && notShared.length > 0 && !adding && (
        <Button variant="secondary" onClick={() => setAdding(true)} className="mt-3 min-h-11 sm:min-h-9">
          Share more files…
        </Button>
      )}
      {canShare && adding && (
        <div className="mt-3 rounded border border-border bg-bg p-3">
          <p className="text-xs text-text-muted">The operator sees only the files you tick (with the AI description), never the mail.</p>
          <ul className="divide-y divide-border">
            {notShared.map((f) => (
              <li key={f.id}>
                <InsurerFileRow
                  f={f}
                  labelFor={`more-${f.id}`}
                  lead={
                    <input
                      type="checkbox"
                      id={`more-${f.id}`}
                      checked={chosen.has(f.id)}
                      onChange={(e) =>
                        setChosen((cur) => {
                          const next = new Set(cur);
                          if (e.target.checked) next.add(f.id);
                          else next.delete(f.id);
                          return next;
                        })
                      }
                      className="size-5 shrink-0 accent-primary"
                    />
                  }
                />
              </li>
            ))}
          </ul>
          <div className="mt-2 flex gap-2">
            <Button onClick={share} disabled={pending || chosen.size === 0} aria-busy={pending} className="min-h-11 sm:min-h-9">
              {pending ? "Sharing…" : chosen.size > 0 ? `Share ${chosen.size} with the operator` : "Share with the operator"}
            </Button>
            <Button variant="ghost" onClick={() => setAdding(false)} className="min-h-11 sm:min-h-9">
              Cancel
            </Button>
          </div>
        </div>
      )}

      {stopped.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs text-text-muted">No longer shared ({stopped.length})</summary>
          <ul className="mt-1 space-y-1 text-xs text-text-muted">
            {stopped.map((s) => (
              <li key={s.id}>
                {byId.get(s.evidenceId)?.name ?? "File"}: shared {formatDate(s.sharedAt)}
                {s.sharedBy ? ` by ${s.sharedBy}` : ""}, stopped {formatDate(s.unsharedAt)}
                {s.unsharedBy ? ` by ${s.unsharedBy}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
