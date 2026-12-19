"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/browser";
import { PROOF_ACCEPT, PROOF_BUCKET, proofFileName, proofPath, proofProblem } from "@/lib/accounts/proof";
import { isAlreadyUploaded, proofUploadMessage } from "@/lib/accounts/errors";

async function sha256Hex(file: Blob): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Uploads a proof to Storage at the path the RPC expects (docs/27 "Proof files"), as the signed-in user (storage RLS:
 * accounts users only, and only while no payment / receipt has that id). An object already at the path is an earlier
 * try of the same file (the name carries its hash), so that counts as uploaded.
 */
export async function uploadProof(file: File, kind: "fe" | "insurer", ownerId: string, recordId: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const bad = proofProblem(file);
  if (bad) return { ok: false, error: bad };
  let path: string;
  try {
    path = proofPath(kind, ownerId, recordId, proofFileName(file.type, await sha256Hex(file)));
  } catch {
    return { ok: false, error: "The proof could not be read. Choose it again." };
  }
  const { error } = await createClient().storage.from(PROOF_BUCKET).upload(path, file, { contentType: file.type, upsert: false, cacheControl: "3600" });
  if (error && !isAlreadyUploaded(error as { message?: string; statusCode?: string })) return { ok: false, error: proofUploadMessage(error as { message?: string }) };
  return { ok: true, path };
}

function size(n: number) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

/**
 * Proof by drop, paste (a screenshot of the bank app) or pick. Paste works anywhere inside `pasteTarget` (the form),
 * also while the cursor is in a text box, when the clipboard holds a file.
 */
export function ProofPicker({
  file,
  onFile,
  error,
  required,
  pasteTarget,
  label = "Proof",
}: {
  file: File | null;
  onFile: (f: File | null) => void;
  error?: string | null;
  required?: boolean;
  pasteTarget?: React.RefObject<HTMLElement | null>;
  label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const take = (f: File | undefined | null) => {
    if (!f) return;
    const p = proofProblem(f);
    setProblem(p);
    if (!p) onFile(f);
  };

  useEffect(() => {
    if (!file || !file.type.startsWith("image/")) return;
    const u = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the object URL exists only after the file is chosen
    setPreview(u);
    return () => {
      URL.revokeObjectURL(u);
      setPreview(null);
    };
  }, [file]);

  useEffect(() => {
    const el = pasteTarget?.current;
    if (!el) return;
    const onPaste = (e: ClipboardEvent) => {
      const f = e.clipboardData?.files?.[0];
      if (!f) return;
      e.preventDefault();
      take(f);
    };
    el.addEventListener("paste", onPaste);
    return () => el.removeEventListener("paste", onPaste);
  });

  const shown = problem ?? error ?? null;
  return (
    <div className="space-y-1">
      <span id={`${id}-l`} className="block text-sm font-medium text-text">
        {label}
        {required && (
          <>
            <span aria-hidden="true" className="text-danger"> *</span>
            <span className="sr-only"> (required)</span>
          </>
        )}
      </span>
      {file ? (
        <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-2">
          {preview ? (
            // eslint-disable-next-line @next/next/no-img-element -- a local object URL, not an optimisable image
            <img src={preview} alt="" className="h-12 w-12 shrink-0 rounded object-cover ring-1 ring-slate-200" />
          ) : (
            <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-white text-[11px] font-semibold text-slate-500 ring-1 ring-slate-200">
              PDF
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{file.name || "Pasted image"}</span>
            <span className="block text-xs text-text-muted">{size(file.size)}</span>
          </span>
          <button type="button" data-enter-nav-skip onClick={() => input.current?.click()} className="min-h-11 rounded-full px-3 text-sm font-medium text-blue-700 hover:bg-primary-soft sm:min-h-8">
            Change
          </button>
          <button type="button" data-enter-nav-skip onClick={() => onFile(null)} className="min-h-11 rounded-full px-3 text-sm font-medium text-text-muted hover:bg-slate-100 sm:min-h-8">
            Remove
          </button>
        </div>
      ) : (
        <div
          role="group"
          aria-labelledby={`${id}-l`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            take(e.dataTransfer.files?.[0]);
          }}
          className={`flex flex-wrap items-center justify-center gap-x-1 gap-y-1 rounded-lg border border-dashed px-3 py-4 text-center text-sm transition-colors ${
            over ? "border-primary bg-primary-soft" : shown ? "border-red-300 bg-danger-soft/40" : "border-slate-300 bg-slate-50/60"
          }`}
        >
          <span className="text-text-muted">Drop or paste a screenshot / PDF, or</span>
          <button type="button" onClick={() => input.current?.click()} className="min-h-11 rounded font-medium text-blue-700 underline-offset-2 hover:underline sm:min-h-0">
            choose a file
          </button>
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept={PROOF_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-validate-skip
        onChange={(e) => {
          take(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {shown && (
        <p role="alert" className="text-sm text-danger">
          {shown}
        </p>
      )}
    </div>
  );
}
