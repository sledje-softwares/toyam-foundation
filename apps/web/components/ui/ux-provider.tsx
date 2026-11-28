"use client";

import { useRouter } from "next/navigation";
import { ConfirmProvider } from "./confirm";
import { EnterNavListener } from "./enter-nav";
import { OPEN_PALETTE_EVENT } from "@/components/command/command-palette";
import { ShortcutOverlay, useShortcut } from "./shortcuts";

/** Focuses the page's search / filter box: [data-page-search], else the first visible input[type=search]. */
export function focusPageSearch(): boolean {
  const el =
    document.querySelector<HTMLElement>("[data-page-search]") ??
    Array.from(document.querySelectorAll<HTMLInputElement>('main input[type="search"]')).find((i) => i.getClientRects().length > 0) ??
    null;
  if (!el) return false;
  el.focus();
  if (el instanceof HTMLInputElement) el.select();
  return true;
}

function GlobalShortcuts() {
  const router = useRouter();
  const go = { scope: "Go to" };
  useShortcut("g d", () => router.push("/dashboard"), { ...go, description: "Dashboard" });
  useShortcut("g c", () => router.push("/cases"), { ...go, description: "Cases" });
  useShortcut("g t", () => router.push("/tasks"), { ...go, description: "Tasks" });
  useShortcut("g r", () => router.push("/reports"), { ...go, description: "Reports" });
  // "/" focuses the page's search box; a page without one opens the command palette instead.
  useShortcut("/", () => {
    if (!focusPageSearch()) window.dispatchEvent(new Event(OPEN_PALETTE_EVENT));
  }, { scope: "This page", description: "Search / filter this list (or open search)" });
  return null;
}

/**
 * Mount once around the staff app (app/(app)/layout.tsx): confirm dialogs (useConfirm), Enter-nav for
 * forms marked data-enter-nav, the global shortcuts (g d / g c / g t / g r, "/", "?") and the shortcut overlay.
 * Ctrl+K is left free for the command palette: register it with useShortcut("mod+k", …) where the palette mounts.
 */
export function UxProvider({ children }: { children: React.ReactNode }) {
  return (
    <ConfirmProvider>
      {children}
      <EnterNavListener />
      <GlobalShortcuts />
      <ShortcutOverlay />
    </ConfirmProvider>
  );
}
