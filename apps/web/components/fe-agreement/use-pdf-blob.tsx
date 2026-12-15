"use client";

import { useEffect, useState } from "react";

/**
 * A stored PDF (through /files/people/…, which redirects to a 5-minute link) as a blob: URL for <iframe>s. The app's
 * own responses refuse framing (X-Frame-Options DENY), so PDFs are shown from bytes, like the report preview.
 * `#page=k` on the blob URL opens Chrome's viewer at page k. Revoked on unmount.
 */
export function usePdfBlob(src: string | null): { url: string | null; failed: boolean } {
  const [state, setState] = useState<{ src: string | null; url: string | null; failed: boolean }>({ src: null, url: null, failed: false });
  useEffect(() => {
    if (!src) return;
    let url: string | null = null;
    let cancelled = false;
    fetch(src, { credentials: "same-origin", cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const blob = new Blob([await res.arrayBuffer()], { type: "application/pdf" });
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setState({ src, url, failed: false });
      })
      .catch(() => {
        if (!cancelled) setState({ src, url: null, failed: true });
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [src]);
  return state.src === src ? { url: state.url, failed: state.failed } : { url: null, failed: false };
}

/** One page of a PDF blob in an iframe, or a quiet placeholder while it loads / when it cannot be opened. */
export function PdfPageFrame({ blob, page, title, className }: { blob: { url: string | null; failed: boolean }; page?: number; title: string; className: string }) {
  if (!blob.url) {
    return (
      <div className={`${className} flex items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-sm text-text-muted`}>
        {blob.failed ? "This PDF could not be opened. Use Download." : "Loading…"}
      </div>
    );
  }
  const frag = page ? `#page=${page}&view=Fit&toolbar=0&navpanes=0` : "";
  return <iframe title={title} src={`${blob.url}${frag}`} className={`${className} rounded-lg border border-border bg-white`} />;
}
