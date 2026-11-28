/** Flash messages: set by server actions, shown once by <Toaster /> after the next navigation. */
export type FlashKind = "success" | "error" | "info" | "warning";
/** A link shown on the toast, e.g. { label: "View task", href: "/tasks/123" }. Same-origin paths only. */
export type FlashAction = { label: string; href: string };
export type Flash = { kind: FlashKind; message: string; action?: FlashAction };

export const FLASH_COOKIE = "flash";
const KINDS: readonly FlashKind[] = ["success", "error", "info", "warning"];
export const FLASH_MESSAGE_MAX = 300;
export const FLASH_LABEL_MAX = 40;

/**
 * The cookie is readable and writable by the browser, so an action link is only accepted as a same-origin,
 * path-absolute URL ("/tasks/1?x=y"): never "//host", "/\\host", a scheme or control characters.
 */
export function safeFlashHref(href: unknown): string | null {
  if (typeof href !== "string" || href.length > 500) return null;
  if (!href.startsWith("/") || href.startsWith("//") || href.includes("\\")) return null;
  if (/[\u0000-\u001f\u007f\s]/.test(href)) return null;
  return href;
}

function cleanAction(a: unknown): FlashAction | undefined {
  if (!a || typeof a !== "object") return undefined;
  const { label, href } = a as Partial<FlashAction>;
  const safe = safeFlashHref(href);
  if (typeof label !== "string" || !label.trim() || !safe) return undefined;
  return { label: label.trim().slice(0, FLASH_LABEL_MAX), href: safe };
}

export function encodeFlash(flash: Flash): string {
  const action = cleanAction(flash.action);
  return encodeURIComponent(JSON.stringify(action ? { ...flash, action } : { kind: flash.kind, message: flash.message }));
}

export function decodeFlash(raw: string | null | undefined): Flash | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(decodeURIComponent(raw)) as Partial<Flash>;
    if (typeof v.message !== "string" || !v.message) return null;
    const kind: FlashKind = KINDS.includes(v.kind as FlashKind) ? (v.kind as FlashKind) : "success";
    const action = cleanAction(v.action);
    const out: Flash = { kind, message: v.message.slice(0, FLASH_MESSAGE_MAX) };
    if (action) out.action = action;
    return out;
  } catch {
    return null;
  }
}

export function readFlashFromCookieString(cookie: string): Flash | null {
  const m = new RegExp(`(?:^|;\\s*)${FLASH_COOKIE}=([^;]*)`).exec(cookie);
  return m ? decodeFlash(m[1]) : null;
}
