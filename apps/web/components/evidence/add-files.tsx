"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { officeUploadLinksAction, recordOfficeFilesAction } from "@/app/(app)/cases/[ref]/upload-actions";
import { fileTypeTag } from "@/lib/evidence-item";
import type { CategoryRef } from "@/lib/evidence-groups";
import { ACCEPT, doneMessage, fileProblem, formatSize, linkRequest, MAX_FILES, NOTE_MAX, recordItem, type FileLink, type Prepared } from "@/lib/office-upload/files";
import { Button, FormField, InlineAlert, ModalDialog, Select, TextInput, toast, useUnsavedChangesGuard, type ButtonVariant } from "@/components/ui";
import { Icon } from "./icons";

type Row = {
  id: string;
  file: File;
  state: "reading" | "ready" | "refused" | "sending" | "sent" | "failed";
  /** Why it was refused or failed. */
  problem?: string;
  prepared?: Prepared;
  preview?: string;
  progress?: number;
};
type Visibility = "staff" | "all";

const PARALLEL = 3;
/** Links live 10 minutes; one older than this is signed again before its PUT. */
const LINK_FRESH_MS = 8 * 60_000;
const OWN_DIALOG = "add-files-dialog";
const plural = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/**
 * D92: office staff add files from their computer to the case: button, drop anywhere on the page, or paste a screenshot.
 * `open(categoryId)` starts with a category chosen (a "none yet" slot). Render `element` once and a button of your own.
 *
 * Each file is read in the browser as soon as it is chosen (hash, small copies); "Add" sends the files to storage and
 * then records them in one step, so a closed dialog or a lost connection adds nothing.
 */
export function useAddFiles({ caseId, caseRef, categories, enabled = true }: { caseId: string; caseRef: string; categories: CategoryRef[]; enabled?: boolean }) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [category, setCategory] = useState("");
  const [visibility, setVisibility] = useState<Visibility>("staff");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const abort = useRef<AbortController | null>(null);
  const reading = useRef<Promise<void>>(Promise.resolve());
  const live = useRef<Row[]>([]);
  /** One id per upload: a retry of the same files cannot record them twice; any change starts a new one. */
  const messageId = useRef<string | null>(null);

  // `live` is what the async steps read; the state is its copy for rendering.
  const commit = useCallback((next: Row[]) => {
    live.current = next;
    setRows(next);
  }, []);
  const patch = useCallback((id: string, p: Partial<Row>) => commit(live.current.map((r) => (r.id === id ? { ...r, ...p } : r))), [commit]);

  useUnsavedChangesGuard(isOpen && rows.length > 0, { title: "Leave without adding the files?", body: "The chosen files are not on the case yet." });

  const reset = useCallback(() => {
    abort.current?.abort();
    for (const r of live.current) if (r.preview) URL.revokeObjectURL(r.preview);
    commit([]);
    messageId.current = null;
    setError(null);
    setBusy(false);
    setNote("");
    setCategory("");
    setVisibility("staff");
    setIsOpen(false);
  }, [commit]);

  const addFiles = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      setIsOpen(true);
      messageId.current = null;
      const room = MAX_FILES - live.current.length;
      setError(files.length > room ? `At most ${MAX_FILES} files at a time. Add the rest afterwards.` : null);
      const fresh = files.slice(0, Math.max(0, room)).map((file): Row => {
        const problem = fileProblem(file);
        return { id: crypto.randomUUID(), file, state: problem ? "refused" : "reading", problem: problem ?? undefined };
      });
      commit([...live.current, ...fresh]);
      // One after the other: a large video is held in memory while it is hashed.
      for (const r of fresh) {
        if (r.state !== "reading") continue;
        reading.current = reading.current.then(async () => {
          const present = () => live.current.some((x) => x.id === r.id);
          if (!present()) return;
          const { prepareFile, FileProblem } = await import("@/lib/office-upload/browser");
          try {
            const prepared = await prepareFile(r.file);
            if (!present()) return;
            const twin = live.current.find((x) => x.id !== r.id && x.prepared?.sha256 === prepared.sha256);
            if (twin) return patch(r.id, { state: "refused", problem: "Already in this list" });
            const small = prepared.copies[0];
            patch(r.id, { state: "ready", prepared, preview: small ? URL.createObjectURL(small.blob) : undefined });
          } catch (e) {
            patch(r.id, { state: "refused", problem: e instanceof FileProblem ? e.message : "This file can't be read" });
          }
        });
      }
    },
    [commit, patch],
  );

  const remove = (id: string) => {
    const r = live.current.find((x) => x.id === id);
    if (r?.preview) URL.revokeObjectURL(r.preview);
    messageId.current = null;
    setError(null);
    commit(live.current.filter((x) => x.id !== id));
  };

  // Files dropped anywhere on the page, or pasted outside a text box (screenshots). Other open dialogs keep their own.
  useEffect(() => {
    if (!enabled) return;
    const hasFiles = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes("Files"));
    const free = () =>
      !busy && ![...document.querySelectorAll("dialog[open]")].some((d) => !d.classList.contains(OWN_DIALOG) && !d.contains(anchor.current));
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // also stops the browser from opening a file dropped by mistake
      const ok = free();
      if (e.dataTransfer) e.dataTransfer.dropEffect = ok ? "copy" : "none";
      setDragging(ok);
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      if (free()) addFiles([...(e.dataTransfer?.files ?? [])]);
    };
    const paste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      const t = e.target as HTMLElement | null;
      if (!files.length || !free() || t?.closest?.("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      addFiles(files);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("paste", paste);
    };
  }, [enabled, busy, addFiles]);

  // Leaving the page stops a running upload (nothing is recorded).
  useEffect(() => () => abort.current?.abort(), []);

  const usable = rows.filter((r) => r.state !== "refused");
  const stillReading = rows.some((r) => r.state === "reading");
  const failed = rows.some((r) => r.state === "failed");

  async function send() {
    const batch = live.current.filter((r) => r.state !== "refused" && r.prepared);
    if (!batch.length || busy) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setBusy(true);
    setError(null);
    const stop = (message: string) => {
      if (ctrl.signal.aborted) return;
      setBusy(false);
      setError(message);
    };
    const sign = (list: Row[]) => officeUploadLinksAction({ caseId, files: list.map((r) => linkRequest(r.prepared!, r.file.size)) });
    try {
      const signed = await sign(batch);
      if (ctrl.signal.aborted) return;
      if (!signed.ok) return stop(signed.error);
      const signedAt = Date.now();
      const links = new Map<string, FileLink>(signed.files.map((l) => [l.sha256, l]));
      const { putBlob } = await import("@/lib/office-upload/browser");

      const sendOne = async (r: Row) => {
        const sha = r.prepared!.sha256;
        let link = links.get(sha);
        if (link?.status === "already_stored" || r.state === "sent") return patch(r.id, { state: "sent" });
        patch(r.id, { state: "sending", progress: 0, problem: undefined });
        if (Date.now() - signedAt > LINK_FRESH_MS) {
          const again = await sign([r]);
          if (again.ok) links.set(sha, (link = again.files[0]));
        }
        let ok = link?.status === "upload";
        if (link?.status === "upload") {
          for (const c of r.prepared!.copies) {
            const l = link.copies.find((x) => x.width === c.width);
            ok = ok && !!l && (await putBlob(l, c.blob, ctrl.signal)) === 200;
          }
          ok = ok && (await putBlob(link, r.file, ctrl.signal, (progress) => patch(r.id, { progress }))) === 200;
        }
        if (!ctrl.signal.aborted) patch(r.id, ok ? { state: "sent" } : { state: "failed", problem: "Upload failed" });
      };
      const queue = [...batch];
      await Promise.all(Array.from({ length: PARALLEL }, async () => {
        for (let r = queue.shift(); r && !ctrl.signal.aborted; r = queue.shift()) await sendOne(r);
      }));
      if (ctrl.signal.aborted) return;
      const lost = live.current.filter((r) => r.state === "failed").length;
      if (lost) return stop(`${plural(lost)} did not upload, so nothing was added yet. Check the connection and try again, or remove ${lost === 1 ? "it" : "them"}.`);

      messageId.current ??= crypto.randomUUID();
      const done = await recordOfficeFilesAction({
        caseId,
        caseRef,
        clientMessageId: messageId.current,
        visibility,
        categoryId: category || null,
        note,
        items: batch.map((r) => recordItem(r.prepared!, r.file, links.get(r.prepared!.sha256)!)),
      });
      if (!done.ok) return stop(done.error);
      toast({ kind: done.added ? "success" : "info", message: doneMessage(done.added, done.alreadyThere) });
      reset();
      router.refresh();
    } catch {
      stop("The connection was lost. Try again.");
    }
  }

  const change = <T,>(set: (v: T) => void) => (v: T) => {
    messageId.current = null;
    set(v);
  };
  const choose = () => input.current?.click();

  const element = (
    <>
      <span ref={anchor} hidden />
      {dragging && !isOpen && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-3 z-[60] flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-primary-soft/90 text-lg font-medium text-primary">
          Drop to add to {caseRef}
        </div>
      )}
      <ModalDialog
        open={isOpen}
        onClose={reset}
        title={`Add files to ${caseRef}`}
        size="lg"
        closeOnBackdrop={rows.length === 0}
        className={OWN_DIALOG}
        onKeyDown={(e) => {
          if (e.key === "Escape" && busy) e.preventDefault();
        }}
        footer={
          <>
            <Button variant="secondary" onClick={reset}>
              Cancel
            </Button>
            {usable.length > 0 && (
              <Button disabled={busy || stillReading} aria-busy={busy} onClick={() => void send()}>
                {busy ? "Adding…" : failed ? "Try again" : `Add ${plural(usable.length)}`}
              </Button>
            )}
          </>
        }
      >
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-label="Files to add"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            addFiles(files);
          }}
        />
        <div className="space-y-4">
          {rows.length === 0 ? (
            <button
              type="button"
              onClick={choose}
              className={`flex w-full flex-col items-center gap-1 rounded-xl border-2 border-dashed px-4 py-10 text-center transition-colors duration-[var(--motion-fast)] ${
                dragging ? "border-primary bg-primary-soft" : "border-slate-300 hover:border-slate-400 hover:bg-slate-50"
              }`}
            >
              <Icon name="upload" className="mb-1 size-6 text-text-muted" />
              <span className="text-sm font-medium text-blue-700">Choose files</span>
              <span className="text-sm text-text-muted">or drop them here</span>
            </button>
          ) : (
            <div>
              <ul aria-label="Chosen files" className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
                {/* Refused and failed files first: they must not hide below the fold. */}
                {[...rows].sort((a, b) => Number(isBad(b)) - Number(isBad(a))).map((r) => (
                  <FileRow key={r.id} row={r} locked={busy} onRemove={() => remove(r.id)} />
                ))}
              </ul>
              {!busy && rows.length < MAX_FILES && (
                <Button variant="ghost" className="mt-1 -ml-5" onClick={choose}>
                  Choose more
                </Button>
              )}
            </div>
          )}

          {rows.length > 0 && (
            <fieldset disabled={busy} className="space-y-4">
              <fieldset>
                <legend className="text-sm font-medium">Who can see them</legend>
                <div className="mt-1 flex flex-wrap gap-x-6">
                  {(
                    [
                      ["staff", "Office only"],
                      ["all", "Office and the field operator"],
                    ] as const
                  ).map(([v, label]) => (
                    <label key={v} className="inline-flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
                      <input type="radio" name="visibility" value={v} checked={visibility === v} onChange={() => change(setVisibility)(v)} className="size-4 accent-[var(--color-primary)]" />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Category">
                  {(p) => (
                    <Select
                      {...p}
                      value={category}
                      onChange={(e) => change(setCategory)(e.target.value)}
                      placeholder="Label automatically"
                      options={categories.map((c) => ({ value: c.id, label: c.name }))}
                    />
                  )}
                </FormField>
                <FormField label="Note (optional)">
                  {(p) => <TextInput {...p} value={note} maxLength={NOTE_MAX} placeholder="Where the files came from" onChange={(e) => change(setNote)(e.target.value)} />}
                </FormField>
              </div>
            </fieldset>
          )}
          {error && (
            <InlineAlert tone="danger">
              {error}
            </InlineAlert>
          )}
        </div>
      </ModalDialog>
    </>
  );

  const open = useCallback((categoryId?: string) => {
    setCategory(categoryId ?? "");
    setIsOpen(true);
  }, []);
  return { open, element };
}

const isBad = (r: Row) => r.state === "refused" || r.state === "failed";

function FileRow({ row: r, locked, onRemove }: { row: Row; locked: boolean; onRemove: () => void }) {
  const bad = isBad(r);
  const status =
    r.state === "reading" ? "Reading…" : r.state === "sending" ? `${Math.round((r.progress ?? 0) * 100)}%` : r.state === "sent" && locked ? "Uploaded" : bad ? r.problem : formatSize(r.file.size);
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100 text-[10px] font-semibold text-text-muted">
        {r.preview ? (
          // eslint-disable-next-line @next/next/no-img-element -- a local object URL
          <img src={r.preview} alt="" className="size-full object-cover" />
        ) : (
          <span aria-hidden="true">{fileTypeTag(r.prepared?.mime ?? r.file.type, "document", r.file.name)}</span>
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm ${r.state === "refused" ? "text-text-muted" : ""}`} title={r.file.name}>
          {r.file.name}
        </span>
        <span className={`block text-xs tabular-nums ${bad ? "text-danger" : "text-text-muted"}`}>{status}</span>
        {r.state === "sending" && (
          <span aria-hidden="true" className="mt-1 block h-1 overflow-hidden rounded-full bg-slate-100">
            <span className="block h-full rounded-full bg-blue-600 transition-[width] duration-[var(--motion-base)]" style={{ width: `${(r.progress ?? 0) * 100}%` }} />
          </span>
        )}
      </span>
      {!locked && (
        <button type="button" onClick={onRemove} aria-label={`Remove ${r.file.name}`} title="Remove" className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-slate-100 hover:text-text sm:size-8">
          <Icon name="close" />
        </button>
      )}
    </li>
  );
}

/** The button that opens it. */
export function AddFilesButton({ onClick, variant = "secondary", className }: { onClick: () => void; variant?: ButtonVariant; className?: string }) {
  return (
    <Button variant={variant} aria-haspopup="dialog" className={className} onClick={onClick}>
      <Icon name="upload" />
      Add files
    </Button>
  );
}

/** A case without any files and without required categories: the button under the empty state. */
export function AddFirstFiles(props: { caseId: string; caseRef: string; categories: CategoryRef[] }) {
  const add = useAddFiles(props);
  return (
    <>
      <div className="mt-4 text-center">
        <AddFilesButton variant="primary" onClick={() => add.open()} />
      </div>
      {add.element}
    </>
  );
}
