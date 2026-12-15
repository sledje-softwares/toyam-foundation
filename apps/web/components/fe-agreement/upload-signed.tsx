"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { recordOfficeCopyAction, signedUploadAction } from "@/app/(app)/field-agreements/actions";
import { isPdfBytes } from "@/lib/fe-agreement/code";
import { Button, toast } from "@/components/ui";

const MAX = 25 * 1024 * 1024;

/**
 * Paper handed in at the office: the reviewer scans it and uploads the PDF on the FE's behalf. The copy id is this
 * browser's own uuid (it is part of the storage key); the file goes straight to storage, then it waits for review.
 */
export function UploadSigned({ userId, agreementId }: { userId: string; agreementId: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    if (file.size === 0 || file.size > MAX) return setError("Choose a PDF of at most 25 MB.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!isPdfBytes(bytes)) return setError("This file is not a PDF. Scan the signed pages into one PDF.");
    setBusy("Checking the file…");
    const { sha256Hex, putFile } = await import("@/lib/fe-agreement/build");
    const sha = await sha256Hex(bytes);
    const copyId = crypto.randomUUID();
    setBusy("Uploading…");
    const link = await signedUploadAction({ userId, copyId, sha256: sha, size: bytes.length });
    if (!link.ok) {
      setBusy(null);
      return setError(link.error);
    }
    if (!(await putFile(link.url, link.headers, bytes))) {
      setBusy(null);
      return setError("The upload did not finish. Check the connection and try again.");
    }
    const res = await recordOfficeCopyAction({ userId, agreementId, copyId, sha256: sha, size: bytes.length });
    setBusy(null);
    if (!res.ok) return setError(res.error);
    toast("Signed copy uploaded. Check it now.");
    router.refresh();
  }

  return (
    <div className="space-y-1">
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        aria-label="Signed copy (PDF)"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void upload(f);
        }}
      />
      <Button variant="secondary" disabled={busy !== null} onClick={() => input.current?.click()}>
        {busy ?? "Upload signed copy (PDF)"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
