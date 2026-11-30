"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FLASH_COOKIE, readFlashFromCookieString, safeFlashHref, type Flash, type FlashAction, type FlashKind } from "@/lib/flash";

export type ToastKind = FlashKind;

export type ToastOptions = {
  message: string;
  kind?: ToastKind;
  /** Bold first line above the message. */
  title?: string;
  /** Link on the toast, e.g. { label: "View task", href: "/tasks/1" } (same-origin paths only). */
  action?: FlashAction;
  /** Undo-style button: runs `onUndo` and closes the toast. */
  undo?: { label?: string; onUndo: () => void };
  /** ms before it closes; 0 = stays until dismissed. Default: 5 s (success / info), 8 s (warning), sticky (error). */
  duration?: number;
};

type Item = Required<Pick<ToastOptions, "message" | "kind">> & Omit<ToastOptions, "message" | "kind"> & { id: number; leaving?: boolean };

let counter = 0;
const EVENT = "app:toast";

/**
 * Client-side toast. Old form: toast("Saved") / toast("Could not save", "error").
 * New form: toast({ message: "Task assigned.", action: { label: "View task", href } }) or with `undo`.
 * Returns the toast id (for dismissToast).
 */
export function toast(message: string | ToastOptions, kind: ToastKind = "success"): number {
  const opts: ToastOptions = typeof message === "string" ? { message, kind } : message;
  const id = ++counter;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(EVENT, { detail: { ...opts, id } }));
  return id;
}

/** Closes a toast early (e.g. after the undo window is no longer useful). */
export function dismissToast(id: number) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(`${EVENT}:dismiss`, { detail: id }));
}

const STYLES: Record<ToastKind, string> = {
  success: "border-green-300 bg-success-soft text-success",
  info: "border-blue-300 bg-primary-soft text-blue-900",
  warning: "border-amber-300 bg-warning-soft text-warning",
  error: "border-red-300 bg-danger-soft text-danger",
};
const ICONS: Record<ToastKind, string> = { success: "✓", info: "i", warning: "!", error: "×" };
const ICON_LABEL: Record<ToastKind, string> = { success: "Done", info: "Note", warning: "Warning", error: "Error" };

function defaultDuration(kind: ToastKind): number {
  return kind === "error" ? 0 : kind === "warning" ? 8000 : 5000;
}

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** One toast with its own timer, paused while hovered or focused. */
function ToastItem({ item, onClose }: { item: Item; onClose: (id: number) => void }) {
  const duration = item.duration ?? defaultDuration(item.kind);
  const remaining = useRef(duration);
  const started = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (!duration || paused || item.leaving) return;
    started.current = Date.now();
    timer.current = setTimeout(() => onClose(item.id), remaining.current);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      remaining.current = Math.max(800, remaining.current - (Date.now() - started.current));
    };
  }, [duration, paused, item.id, item.leaving, onClose]);

  const pause = () => setPaused(true);
  const resume = (e: React.FocusEvent | React.MouseEvent) => {
    if ("relatedTarget" in e && e.type === "blur" && e.currentTarget.contains(e.relatedTarget as Node)) return;
    setPaused(false);
  };

  return (
    <div
      role={item.kind === "error" ? "alert" : "status"}
      onMouseEnter={pause}
      onMouseLeave={resume}
      onFocus={pause}
      onBlur={resume}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose(item.id);
      }}
      className={`pointer-events-auto flex items-start gap-3 rounded-lg border px-4 py-3 text-sm shadow-lg ${STYLES[item.kind]} ${
        item.leaving ? "animate-toast-out" : "animate-toast-in"
      }`}
    >
      <span aria-label={ICON_LABEL[item.kind]} className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-current text-xs font-bold">
        {ICONS[item.kind]}
      </span>
      <div className="min-w-0 flex-1">
        {item.title && <p className="font-semibold">{item.title}</p>}
        <p className="break-words">{item.message}</p>
        {(item.action || item.undo) && (
          <div className="mt-2 flex flex-wrap gap-3">
            {item.action && safeFlashHref(item.action.href) && (
              <Link href={item.action.href} onClick={() => onClose(item.id)} className="inline-flex min-h-11 items-center font-semibold underline hover:no-underline sm:min-h-8">
                {item.action.label}
              </Link>
            )}
            {item.undo && (
              <button
                type="button"
                onClick={() => {
                  item.undo?.onUndo();
                  onClose(item.id);
                }}
                className="inline-flex min-h-11 items-center font-semibold underline hover:no-underline sm:min-h-8"
              >
                {item.undo.label ?? "Undo"}
              </button>
            )}
          </div>
        )}
      </div>
      <button type="button" aria-label="Dismiss" onClick={() => onClose(item.id)} className="-m-1 inline-flex size-11 items-center justify-center rounded text-lg leading-none hover:bg-black/5 sm:size-8">
        ×
      </button>
    </div>
  );
}

/** Mount once in the app layout. Shows server-action flash cookies after redirects, plus toast() calls. */
export function Toaster() {
  const [items, setItems] = useState<Item[]>([]);
  const pathname = usePathname();

  const remove = useCallback((id: number) => setItems((l) => l.filter((i) => i.id !== id)), []);
  const dismiss = useCallback(
    (id: number) => {
      if (reducedMotion()) return remove(id);
      setItems((l) => l.map((i) => (i.id === id ? { ...i, leaving: true } : i)));
      setTimeout(() => remove(id), 140);
    },
    [remove],
  );
  const add = useCallback((o: ToastOptions & { id?: number }) => {
    const id = o.id ?? ++counter;
    const kind = o.kind ?? "success";
    // At most 4 on screen: the oldest goes first.
    setItems((l) => [...l.filter((i) => i.id !== id), { ...o, kind, id }].slice(-4));
  }, []);

  useEffect(() => {
    const onToast = (e: Event) => add((e as CustomEvent<ToastOptions & { id: number }>).detail);
    const onDismiss = (e: Event) => dismiss((e as CustomEvent<number>).detail);
    window.addEventListener(EVENT, onToast);
    window.addEventListener(`${EVENT}:dismiss`, onDismiss);
    return () => {
      window.removeEventListener(EVENT, onToast);
      window.removeEventListener(`${EVENT}:dismiss`, onDismiss);
    };
  }, [add, dismiss]);

  // Read (and clear) the flash cookie on first load and after each navigation.
  useEffect(() => {
    const flash: Flash | null = readFlashFromCookieString(document.cookie);
    if (flash) {
      document.cookie = `${FLASH_COOKIE}=; path=/; max-age=0`;
      const t = setTimeout(() => add({ kind: flash.kind, message: flash.message, action: flash.action }), 0);
      return () => clearTimeout(t);
    }
  }, [pathname, add]);

  return (
    <div
      aria-live="polite"
      aria-relevant="additions"
      className="pointer-events-none fixed inset-x-3 z-[70] flex flex-col gap-2 sm:left-auto sm:right-4 sm:w-96"
      style={{ bottom: "calc(1rem + var(--safe-bottom) + var(--sticky-actions-height, 0px) + var(--toast-offset, 0px))" }}
    >
      {items.map((i) => (
        <ToastItem key={i.id} item={i} onClose={dismiss} />
      ))}
    </div>
  );
}
