"use client";

import { useCallback, useSyncExternalStore } from "react";
import { toast, type ToastKind } from "@/components/ui";

/** A toast's follow-up: a link (`href`, same-origin path) or an in-page step (`onClick`, e.g. focus a button). */
export type NotifyAction = { label: string; href?: string; onClick?: () => void };

/** toast() with an optional follow-up; an in-page step uses the toast's button slot (it closes the toast). */
export function notify(message: string, kind: ToastKind = "success", action?: NotifyAction) {
  if (action?.href) toast({ message, kind, action: { label: action.label, href: action.href } });
  else if (action?.onClick) toast({ message, kind, undo: { label: action.label, onUndo: action.onClick } });
  else toast(message, kind);
}

/** matchMedia as state; `serverValue` on the server and during hydration. */
export function useMediaQuery(query: string, serverValue: boolean): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}
