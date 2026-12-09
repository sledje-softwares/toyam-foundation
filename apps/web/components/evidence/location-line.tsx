import type { EvidenceLocation } from "@/lib/location";
import { Icon } from "./icons";

/**
 * D79: where and when a file was captured, one line under the AI description: pin, coordinates · place · IST time.
 * The coordinates open Google Maps in a new tab (only on a click). "No location" lines are muted.
 */
export function LocationLine({ location }: { location: EvidenceLocation }) {
  const none = !location.mapsHref;
  return (
    <p data-testid="location-line" className={`flex items-start gap-1.5 text-sm leading-snug ${none ? "text-text-muted" : "text-text"}`}>
      <Icon name="pin" className="mt-0.5 size-4 shrink-0 text-text-muted" />
      <span className="sr-only">Location: </span>
      {location.mapsHref ? (
        <a
          href={location.mapsHref}
          target="_blank"
          rel="noopener noreferrer"
          className="break-words underline decoration-border underline-offset-2 hover:decoration-primary"
          title="Open in Google Maps"
        >
          {location.text}
        </a>
      ) : (
        <span className="break-words">{location.text}</span>
      )}
    </p>
  );
}
