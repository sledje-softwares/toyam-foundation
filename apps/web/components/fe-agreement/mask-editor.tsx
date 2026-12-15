"use client";

import { useRef, useState } from "react";
import type { Box } from "@shared/report/aadhaar.ts";
import { dragToBox } from "@/lib/fe-agreement/mask";
import { Button } from "@/components/ui";

/**
 * "Mask the Aadhaar number": the reviewer drags a box over the first 8 digits on the card photo (several boxes if
 * the number is printed twice). Boxes are kept in the photo's own pixels and painted black on the copy placed in the
 * agreement only; the FE's photo is never changed.
 */
export function MaskEditor({
  title,
  url,
  reason,
  initial = [],
  onDone,
  onCancel,
}: {
  title: string;
  url: string;
  reason: string;
  initial?: Box[];
  onDone: (boxes: Box[]) => void;
  onCancel: () => void;
}) {
  const img = useRef<HTMLImageElement>(null);
  const [boxes, setBoxes] = useState<Box[]>(initial);
  const [drag, setDrag] = useState<{ a: { x: number; y: number }; b: { x: number; y: number } } | null>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);

  const at = (e: React.PointerEvent) => {
    const r = img.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const shown = () => {
    const r = img.current?.getBoundingClientRect();
    return r ? { width: r.width, height: r.height } : { width: 0, height: 0 };
  };
  const toPct = (b: Box) => (natural ? { left: `${(b.x / natural.width) * 100}%`, top: `${(b.y / natural.height) * 100}%`, width: `${(b.w / natural.width) * 100}%`, height: `${(b.h / natural.height) * 100}%` } : {});

  return (
    <div className="space-y-3 rounded-xl border border-amber-300 bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold">Mask the Aadhaar number: {title}</h3>
          <p className="mt-1 text-sm text-text-muted">{reason} Drag a box over the first 8 digits. The last 4 may stay visible.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={boxes.length === 0} onClick={() => onDone(boxes)}>
            Use these boxes
          </Button>
        </div>
      </div>
      <div className="relative inline-block max-w-full touch-none select-none">
        {/* eslint-disable-next-line @next/next/no-img-element -- local blob of the verified photo */}
        <img
          ref={img}
          src={url}
          alt={title}
          draggable={false}
          onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
          className="block max-h-[60vh] max-w-full cursor-crosshair rounded-lg"
          onPointerDown={(e) => {
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // no active pointer to capture (e.g. a synthetic event): the drag still works inside the image
            }
            const p = at(e);
            setDrag({ a: p, b: p });
          }}
          onPointerMove={(e) => drag && setDrag({ a: drag.a, b: at(e) })}
          onPointerUp={() => {
            if (drag && natural) {
              const box = dragToBox(drag.a, drag.b, shown(), natural);
              if (box) setBoxes((bs) => [...bs, box]);
            }
            setDrag(null);
          }}
        />
        {boxes.map((b, i) => (
          <span key={i} aria-hidden="true" className="pointer-events-none absolute bg-black" style={toPct(b)} />
        ))}
        {drag && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute border-2 border-amber-500 bg-black/50"
            style={{ left: Math.min(drag.a.x, drag.b.x), top: Math.min(drag.a.y, drag.b.y), width: Math.abs(drag.b.x - drag.a.x), height: Math.abs(drag.b.y - drag.a.y) }}
          />
        )}
      </div>
      <p className="text-sm" aria-live="polite">
        {boxes.length === 0 ? "No box drawn yet." : `${boxes.length} ${boxes.length === 1 ? "box" : "boxes"} drawn.`}{" "}
        {boxes.length > 0 && (
          <button type="button" className="text-primary underline hover:no-underline" onClick={() => setBoxes((bs) => bs.slice(0, -1))}>
            Remove the last box
          </button>
        )}
      </p>
    </div>
  );
}
