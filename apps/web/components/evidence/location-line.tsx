import { Fragment } from "react";
import type { EvidenceLocation } from "@/lib/location";
import { Icon } from "./icons";

const SEP = " · ";

/**
 * D79: where and when a file was captured, one line under the AI description: pin, coordinates · place · IST time.
 * Each part stays on one line (the line wraps only between parts). The coordinates open Google Maps in a new tab (only
 * on a click). "No location" lines are muted.
 */
export function LocationLine({ location }: { location: EvidenceLocation }) {
  const parts = location.text.split(SEP);
  return (
    <p data-testid="location-line" className={`flex items-start gap-1.5 text-sm leading-snug ${location.mapsHref ? "text-text" : "text-text-muted"}`}>
      <Icon name="pin" className="mt-0.5 size-4 shrink-0 text-text-muted" />
      <span className="sr-only">Location: </span>
      <span className="min-w-0">
        {parts.map((part, i) => (
          <Fragment key={i}>
            {i > 0 && <span className="text-text-muted">{SEP}</span>}
            {i === 0 && location.mapsHref ? (
              <a
                href={location.mapsHref}
                target="_blank"
                rel="noopener noreferrer"
                className="whitespace-nowrap underline decoration-border underline-offset-2 hover:decoration-primary"
                title="Open in Google Maps"
              >
                {part}
              </a>
            ) : (
              <span className="whitespace-nowrap">{part}</span>
            )}
          </Fragment>
        ))}
      </span>
    </p>
  );
}
