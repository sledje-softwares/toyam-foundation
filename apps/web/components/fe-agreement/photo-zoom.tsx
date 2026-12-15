"use client";

import { useState } from "react";
import { ModalDialog } from "@/components/ui";

export const photoUrl = (kind: "id_photo" | "signed_page", id: string, download = false) => `/files/people/${kind}/${id}${download ? "?download=1" : ""}`;

/**
 * A card or page photo that opens large on click: fitted to the window first, "Actual size" to read small print
 * (scrolls both ways). The image comes through /files/people (a fresh 5-minute link each time).
 */
export function PhotoZoom({
  kind = "id_photo",
  id,
  title,
  className = "",
  imgClassName = "h-full w-full object-contain",
  crop,
}: {
  kind?: "id_photo" | "signed_page";
  id: string;
  title: string;
  className?: string;
  imgClassName?: string;
  /** Show only the lower part of the photo (the PAN signature), as a CSS crop. */
  crop?: "bottom";
}) {
  const [open, setOpen] = useState(false);
  const [actual, setActual] = useState(false);
  const src = photoUrl(kind, id);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`group relative block overflow-hidden rounded-lg bg-slate-100 ring-1 ring-inset ring-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${className}`}
        aria-label={`Open ${title} large`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed links, not optimisable */}
        <img src={src} alt={title} className={crop === "bottom" ? "h-[200%] w-full -translate-y-1/2 object-contain" : imgClassName} loading="lazy" />
        <span className="pointer-events-none absolute bottom-2 right-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          Zoom
        </span>
      </button>
      <ModalDialog
        open={open}
        onClose={() => {
          setOpen(false);
          setActual(false);
        }}
        title={title}
        size="xl"
        footer={
          <>
            <a href={photoUrl(kind, id, true)} className="min-h-11 px-3 py-2 text-sm text-primary underline hover:no-underline sm:min-h-0">
              Download
            </a>
            <button type="button" onClick={() => setActual((v) => !v)} className="min-h-11 rounded-full border border-slate-200 px-4 py-1.5 text-sm hover:bg-slate-50 sm:min-h-9">
              {actual ? "Fit to window" : "Actual size"}
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setActual(false);
              }}
              className="min-h-11 rounded-full bg-blue-600 px-5 py-1.5 text-sm font-medium text-white hover:bg-blue-700 sm:min-h-9"
            >
              Close
            </button>
          </>
        }
      >
        <div className={`max-h-[70vh] rounded-lg bg-slate-900 ${actual ? "overflow-auto" : "flex items-center justify-center overflow-hidden"}`}>
          {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed links, not optimisable */}
          <img src={src} alt={title} className={actual ? "max-w-none" : "max-h-[70vh] w-auto max-w-full object-contain"} />
        </div>
      </ModalDialog>
    </>
  );
}
