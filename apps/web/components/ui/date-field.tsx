"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  addMonths,
  calendarKeyTarget,
  istToday,
  longDateLabel,
  maskWithCaret,
  monthGrid,
  MONTH_NAMES,
  parseDateText,
  parseIsoDate,
  stepSegment,
  toIso,
  WEEKDAY_LONG,
  WEEKDAY_SHORT,
  wireToText,
  type DateKind,
} from "@/lib/date-input";

const CONTROL =
  "h-11 w-full rounded border border-border-input bg-surface pl-3 pr-12 text-base text-text placeholder:text-text-muted disabled:bg-slate-100 aria-[invalid=true]:border-danger sm:h-9 sm:pr-10 sm:text-sm";

export type DateFieldProps = {
  /** Name of the hidden input that carries the wire value ("yyyy-mm-dd" / "yyyy-mm-ddThh:mm", India time). */
  name?: string;
  id?: string;
  /** Wire value (uncontrolled). */
  defaultValue?: string | null;
  /** Wire value (controlled, with onValueChange). */
  value?: string | null;
  /** Called with the wire value on every change: "" when empty, ISO when valid, the typed text when invalid. */
  onValueChange?: (wire: string) => void;
  required?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  /** "yyyy-mm-dd" bounds (inclusive). */
  min?: string;
  max?: string;
  autoFocus?: boolean;
  className?: string;
  /** From FormField's render function. */
  "aria-describedby"?: string;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-required"?: boolean | "true" | "false";
  "aria-label"?: string;
};

/**
 * dd/mm/yyyy date input (Indian order) that submits ISO "yyyy-mm-dd" through a hidden input named `name`, so server
 * actions are unchanged from type="date". Typing "20112026", "20/11/2026", "2/11/26" or "20/11" (this year) works;
 * ↑/↓ change the day / month / year under the cursor; Alt+↓ or the calendar button opens a calendar
 * (arrows move days, PageUp/PageDown months, Shift+Page years, Enter picks, Esc closes).
 * Invalid dates show an inline error on blur and set the input's custom validity (useFormValidation picks it up).
 *
 *   <FormField label="Date of loss" required>{(p) => <DateField {...p} name="f:date_of_loss" defaultValue={v} required />}</FormField>
 */
export function DateField(props: DateFieldProps) {
  return <DateInputBase kind="date" {...props} />;
}

/**
 * dd/mm/yyyy hh:mm (24 hour, India time) that submits "yyyy-mm-ddThh:mm" like type="datetime-local".
 * Typing "201120261430" or "20/11/2026 14:30" works; ↑/↓ also step hours and minutes.
 */
export function DateTimeField(props: DateFieldProps) {
  return <DateInputBase kind="datetime" {...props} />;
}

function DateInputBase({
  kind,
  name,
  id,
  defaultValue,
  value,
  onValueChange,
  required,
  disabled,
  readOnly,
  min,
  max,
  autoFocus,
  className = "",
  ...aria
}: DateFieldProps & { kind: DateKind }) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const errId = `${inputId}-date-err`;
  const controlled = value !== undefined;
  const [text, setText] = useState(() => wireToText(kind, (controlled ? value : defaultValue) ?? ""));
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const caret = useRef<[number, number] | null>(null);

  // Controlled: follow outside changes of `value` that do not match what is typed.
  const [seen, setSeen] = useState(value);
  if (controlled && value !== seen) {
    setSeen(value);
    const p = parseDateText(text, kind);
    if ((p.value ?? text) !== (value ?? "")) setText(wireToText(kind, value ?? ""));
  }

  const parsed = parseDateText(text, kind, { required, min, max });
  const wire = parsed.value ?? text.trim();

  useLayoutEffect(() => {
    if (caret.current && input.current && document.activeElement === input.current) {
      input.current.setSelectionRange(caret.current[0], caret.current[1]);
    }
    caret.current = null;
  });

  // Custom validity, so constraint validation and the error summary see format errors.
  useEffect(() => {
    input.current?.setCustomValidity(parsed.error && parsed.value === null ? parsed.error : "");
  }, [parsed.error, parsed.value]);

  const change = (next: string, sel?: [number, number]) => {
    setText(next);
    if (sel) caret.current = sel;
    if (error) setError(null);
    const p = parseDateText(next, kind, { min, max });
    onValueChange?.(p.value ?? next.trim());
  };

  const commit = () => {
    const p = parseDateText(text, kind, { required, min, max });
    if (p.value) {
      if (p.text !== text) change(p.text);
      setError(p.error);
    } else setError(p.value === "" && !required ? null : p.error);
  };

  const today = istToday();
  const selectedIso = parsed.value ? parsed.value.slice(0, 10) : null;

  return (
    <div className={`relative ${className}`}>
      <input
        ref={input}
        id={inputId}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        placeholder={kind === "date" ? "dd/mm/yyyy" : "dd/mm/yyyy hh:mm"}
        maxLength={kind === "date" ? 10 : 16}
        value={text}
        required={required}
        disabled={disabled}
        readOnly={readOnly}
        autoFocus={autoFocus}
        data-field={name}
        aria-describedby={[aria["aria-describedby"], error ? errId : null].filter(Boolean).join(" ") || undefined}
        aria-invalid={error || aria["aria-invalid"] === true || aria["aria-invalid"] === "true" ? true : undefined}
        aria-required={aria["aria-required"]}
        aria-label={aria["aria-label"]}
        aria-keyshortcuts="Alt+ArrowDown"
        className={CONTROL}
        onChange={(e) => {
          const raw = e.target.value;
          const native = e.nativeEvent as InputEvent;
          if (native.inputType?.startsWith("delete")) {
            change(raw.replace(/[^\d/ :.\-]/g, ""));
            return;
          }
          const pos = e.target.selectionStart ?? raw.length;
          const m = maskWithCaret(raw, pos, kind);
          change(m.text, [m.caret, m.caret]);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (readOnly || disabled) return;
          if (e.key === "ArrowDown" && e.altKey) {
            e.preventDefault();
            setOpen(true);
            return;
          }
          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            const r = stepSegment(text, e.currentTarget.selectionStart ?? 0, e.key === "ArrowUp" ? 1 : -1, kind);
            change(r.text, r.selection);
            return;
          }
          if (e.key === "Enter") commit(); // completes "20/11" before Enter-nav moves on
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={disabled || readOnly}
        aria-label={`Choose ${kind === "date" ? "date" : "date and time"} from a calendar`}
        onClick={() => setOpen((o) => !o)}
        className="absolute inset-y-0 right-0 inline-flex w-11 items-center justify-center rounded-r text-text-muted hover:bg-slate-100 hover:text-text disabled:opacity-50 sm:w-9"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3.5" y="5" width="17" height="15" rx="2" />
          <path d="M3.5 10h17M8 3v4M16 3v4" />
        </svg>
      </button>
      {name !== undefined && <input type="hidden" name={name} value={wire} />}
      {error && (
        <p id={errId} className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
      {open && (
        <CalendarPopover
          anchor={input}
          value={selectedIso}
          todayIso={toIso(today)}
          min={min}
          max={max}
          onClose={() => {
            setOpen(false);
            input.current?.focus();
          }}
          onPick={(iso) => {
            const v = parseIsoDate(iso)!;
            let next: string;
            if (kind === "date") next = wireToText("date", iso);
            else {
              const time = parsed.value ? parsed.value.slice(11, 16) : "09:00";
              next = wireToText("datetime", `${toIso(v)}T${time}`);
            }
            change(next, kind === "datetime" ? [11, 13] : [0, next.length]);
            setError(null);
            setOpen(false);
            input.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function CalendarPopover({
  anchor,
  value,
  todayIso,
  min,
  max,
  onPick,
  onClose,
}: {
  anchor: React.RefObject<HTMLInputElement | null>;
  value: string | null;
  todayIso: string;
  min?: string;
  max?: string;
  onPick: (iso: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({ visibility: "hidden" });

  useLayoutEffect(() => {
    const el = ref.current;
    const a = anchor.current;
    if (!el || !a) return;
    try {
      el.showPopover();
    } catch {
      // no Popover API: the element still renders, positioned fixed
    }
    const place = () => {
      const phone = window.matchMedia("(max-width: 639.98px)").matches;
      if (phone) {
        setStyle({ position: "fixed", inset: "auto 0 0 0", margin: 0, width: "100%", paddingBottom: "calc(1rem + var(--safe-bottom))" });
        return;
      }
      const r = a.getBoundingClientRect();
      const h = el.offsetHeight || 340;
      const below = r.bottom + 4 + h <= window.innerHeight;
      const left = Math.max(8, Math.min(r.left, window.innerWidth - 8 - (el.offsetWidth || 300)));
      setStyle({ position: "fixed", inset: "auto", margin: 0, left, top: below ? r.bottom + 4 : Math.max(8, r.top - 4 - h) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor]);

  return (
    <div
      ref={ref}
      popover="auto"
      role="dialog"
      aria-label="Choose a date"
      style={style}
      onToggle={(e) => {
        if ((e.nativeEvent as ToggleEvent).newState === "closed") onClose();
      }}
      className="z-[80] animate-scale-in rounded-lg border border-border bg-surface p-3 text-text shadow-xl sm:w-[19rem] max-sm:rounded-b-none max-sm:animate-slide-up"
    >
      <Calendar value={value} todayIso={todayIso} min={min} max={max} onPick={onPick} onCancel={onClose} autoFocus />
    </div>
  );
}

/**
 * Month calendar (APG date-picker grid). Reusable on its own, e.g. inline in a filter panel.
 * Keys: arrows ±1 day / ±1 week, Home / End start / end of week, PageUp / PageDown month (Shift: year), Enter picks,
 * Esc calls onCancel.
 */
export function Calendar({
  value,
  todayIso,
  min,
  max,
  onPick,
  onCancel,
  autoFocus = false,
}: {
  value: string | null;
  todayIso: string;
  min?: string;
  max?: string;
  onPick: (iso: string) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
}) {
  const [focused, setFocused] = useState(value ?? todayIso);
  const grid = useRef<HTMLTableElement>(null);
  const shouldFocus = useRef(autoFocus);
  const f = parseIsoDate(focused) ?? parseIsoDate(todayIso)!;
  const weeks = monthGrid(f.y, f.m);
  const monthPrefix = `${String(f.y).padStart(4, "0")}-${String(f.m).padStart(2, "0")}`;
  const outOfRange = (iso: string) => Boolean((min && iso < min.slice(0, 10)) || (max && iso > max.slice(0, 10)));
  const headingId = useId();

  useEffect(() => {
    if (!shouldFocus.current) return;
    grid.current?.querySelector<HTMLButtonElement>(`[data-iso="${focused}"]`)?.focus();
  }, [focused]);

  const move = (iso: string) => {
    shouldFocus.current = true;
    setFocused(iso);
  };
  const shiftMonth = (n: number) => {
    const next = addMonths(f, n);
    shouldFocus.current = false;
    setFocused(toIso(next));
  };

  return (
    <div
      onKeyDown={(e) => {
        if (e.key === "Escape" && onCancel) {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <button type="button" onClick={() => shiftMonth(-1)} aria-label="Previous month" className="inline-flex size-11 items-center justify-center rounded hover:bg-slate-100 sm:size-9">
          ‹
        </button>
        <p id={headingId} aria-live="polite" className="text-sm font-semibold">
          {MONTH_NAMES[f.m - 1]} {f.y}
        </p>
        <button type="button" onClick={() => shiftMonth(1)} aria-label="Next month" className="inline-flex size-11 items-center justify-center rounded hover:bg-slate-100 sm:size-9">
          ›
        </button>
      </div>
      <table ref={grid} role="grid" aria-labelledby={headingId} className="w-full border-collapse text-center text-sm">
        <thead>
          <tr>
            {WEEKDAY_SHORT.map((d, i) => (
              <th key={d} scope="col" abbr={WEEKDAY_LONG[i]} className="pb-1 text-xs font-medium text-text-muted">
                {d}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((w) => (
            <tr key={w[0]}>
              {w.map((iso) => {
                const inMonth = iso.startsWith(monthPrefix);
                const selected = iso === value;
                const isToday = iso === todayIso;
                const disabled = outOfRange(iso);
                return (
                  <td key={iso} className="p-0.5" role="gridcell" aria-selected={selected || undefined}>
                    <button
                      type="button"
                      data-iso={iso}
                      tabIndex={iso === focused ? 0 : -1}
                      disabled={disabled}
                      aria-label={longDateLabel(iso)}
                      aria-current={isToday ? "date" : undefined}
                      aria-pressed={selected || undefined}
                      onClick={() => onPick(iso)}
                      onFocus={() => {
                        if (iso !== focused) setFocused(iso);
                      }}
                      onKeyDown={(e) => {
                        const t = calendarKeyTarget(iso, e.key, e.shiftKey);
                        if (t) {
                          e.preventDefault();
                          move(t);
                        }
                      }}
                      className={`inline-flex h-11 w-full items-center justify-center rounded text-sm sm:h-9 ${
                        selected
                          ? "bg-primary font-semibold text-white"
                          : isToday
                            ? "font-semibold text-primary ring-1 ring-primary ring-inset hover:bg-primary-soft"
                            : inMonth
                              ? "hover:bg-slate-100"
                              : "text-text-muted/70 hover:bg-slate-100"
                      } disabled:cursor-not-allowed disabled:opacity-40`}
                    >
                      {Number(iso.slice(8, 10))}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex justify-between gap-2 border-t border-border pt-2">
        <button
          type="button"
          disabled={outOfRange(todayIso)}
          onClick={() => onPick(todayIso)}
          className="inline-flex min-h-11 items-center rounded px-3 text-sm font-medium text-primary hover:bg-primary-soft disabled:opacity-40 sm:min-h-8"
        >
          Today
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="inline-flex min-h-11 items-center rounded px-3 text-sm hover:bg-slate-100 sm:min-h-8">
            Close
          </button>
        )}
      </div>
    </div>
  );
}
