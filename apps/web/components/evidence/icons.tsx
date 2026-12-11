/**
 * Small stroke icons for the evidence cards and viewer (24 px grid, currentColor, decorative: always paired with text
 * or an aria-label on the control). No icon dependency in this app.
 */
type IconProps = { className?: string };

const PATHS = {
  camera: "M3 8.5A2.5 2.5 0 0 1 5.5 6h1.6l1.4-2h7l1.4 2h1.6A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
  gallery: "M4 5h16v14H4zM4 15l4.5-4.5 4 4 2.5-2.5L20 17M15.5 9.5h.01",
  share: "M12 15V3M7.5 7.5 12 3l4.5 4.5M5 13v6h14v-6",
  upload: "M12 16V4M7.5 8.5 12 4l4.5 4.5M4 20h16",
  mail: "M3 6h18v12H3zM3 7l9 6 9-6",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  target: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01",
  comment: "M4 5h16v11H9l-5 4z",
  external: "M14 4h6v6M20 4l-9 9M18 14v5H5V6h5",
  download: "M12 4v11M7.5 10.5 12 15l4.5-4.5M4 20h16",
  tag: "M3 12V4h8l10 10-8 8zM7.5 8.5h.01",
  eyeOff: "M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 9 6 9 6a16 16 0 0 1-2.6 3.2M6.6 6.6C4.4 8.1 3 12 3 12s4 6 9 6a8.6 8.6 0 0 0 4.4-1.2M9.9 9.9a3 3 0 0 0 4.2 4.2",
  pin: "M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  eye: "M3 12s4-6 9-6 9 6 9 6-4 6-9 6-9-6-9-6zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  close: "M6 6l12 12M18 6 6 18",
  left: "M15 5l-7 7 7 7",
  right: "M9 5l7 7-7 7",
  zoomIn: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5M11 8v6M8 11h6",
  zoomOut: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5M8 11h6",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  file: "M6 3h8l5 5v13H6zM14 3v5h5",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  hash: "M5 9h15M4 15h15M10 3 8 21M16 3l-2 18",
  flag: "M5 21V4M5 4h11l-2 4 2 4H5",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z",
  check: "M5 12.5l4.5 4.5L19 7",
  mic: "M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6",
  text: "M5 6h14M5 10h14M5 14h10M5 18h7",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = "size-4" }: IconProps & { name: IconName }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" className={`shrink-0 ${className}`}>
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Square icon button on evidence cards: 44 px on phones, 32 px from sm; give it aria-label + title. Sits above a card's stretched button. */
export const ICON_BUTTON =
  "relative z-10 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors duration-[var(--motion-fast)] hover:bg-slate-100 hover:text-text disabled:cursor-not-allowed disabled:opacity-50 sm:size-8";

/** Icon button in a tile's hover bar (pointer devices only, so 32 px; touch opens the viewer instead). */
export const TILE_BUTTON =
  "relative z-10 inline-flex size-8 shrink-0 items-center justify-center rounded text-text-muted transition-colors duration-[var(--motion-fast)] hover:bg-slate-100 hover:text-text disabled:cursor-not-allowed disabled:opacity-50";

export const SOURCE_ICONS: Record<string, IconName> = {
  camera: "camera",
  gallery: "gallery",
  share: "share",
  web_upload: "upload",
  email_attachment: "mail",
};
