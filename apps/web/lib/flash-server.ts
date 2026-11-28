import { cookies } from "next/headers";
import { encodeFlash, FLASH_COOKIE, type FlashAction, type FlashKind } from "@/lib/flash";

/**
 * Call from a server action before redirect(); the Toaster shows it once and clears it.
 *   await setFlash("Task assigned.", "success", { action: { label: "View task", href: `/tasks/${id}` } });
 */
export async function setFlash(message: string, kind: FlashKind = "success", opts: { action?: FlashAction } = {}) {
  const store = await cookies();
  store.set(FLASH_COOKIE, encodeFlash({ kind, message, action: opts.action }), {
    path: "/",
    maxAge: 30,
    sameSite: "lax",
    httpOnly: false, // read by the Toaster in the browser
  });
}
