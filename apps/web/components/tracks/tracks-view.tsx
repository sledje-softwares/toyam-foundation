"use client";

// D89 /tracks: "Where was this FE between 10 and 13, did they reach the spot?" Left: who and when (FE picker, day or
// task window), the day in one line, then only what needs attention (location off, no updates, late, fake). Right:
// the route on the map. Clicking a line in the list moves the map there. Spec: docs/25-fe-location-trail.md.
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { buttonClass, DateField, InlineAlert } from "@/components/ui";
import {
  addDays,
  analyseTrail,
  dayShort,
  emptyText,
  timeHm,
  tracksHref,
  windowPhrase,
  type Problem,
  type TracksQuery,
  type TrailPoint,
} from "@/lib/location-trail";
import type { TrackMapApi } from "./track-map";

// Leaflet needs `window`: the map is rendered in the browser only.
const TrackMap = dynamic(() => import("./track-map").then((m) => m.TrackMap), {
  ssr: false,
  loading: () => <div className="absolute inset-0 animate-pulse bg-slate-100" />,
});

export type PickerPerson = { profile_id: string; full_name: string; region: string | null; on_duty: boolean; status: string };

const TONE: Record<Problem["kind"], string> = {
  location_off: "bg-amber-500",
  permission_off: "bg-amber-500",
  no_fix: "bg-amber-500",
  no_updates: "bg-slate-500",
  duty_ended: "bg-slate-400",
  late: "bg-blue-500",
  mocked: "bg-red-600",
};

function FePicker({ people, selected, date }: { people: PickerPerson[]; selected: PickerPerson; date: string }) {
  return (
    <details key={selected.profile_id} className="group relative">
      <summary className="flex cursor-pointer list-none items-start gap-3 rounded-xl border border-border bg-surface px-4 py-3 hover:border-slate-300 [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className={`mt-1.5 size-2.5 shrink-0 rounded-full ${selected.on_duty ? "bg-green-600" : "bg-slate-300"}`} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-semibold">{selected.full_name}</span>
          <span className="block truncate text-sm text-text-muted">
            {[selected.region, selected.status].filter(Boolean).join(" · ")}
          </span>
        </span>
        <span className="sr-only">Choose another FE</span>
        <svg aria-hidden="true" viewBox="0 0 20 20" className="mt-1 size-4 shrink-0 text-text-muted transition-transform group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M5 7.5l5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <ul className="absolute inset-x-0 top-full z-[1000] mt-1 max-h-80 overflow-y-auto rounded-xl border border-border bg-surface py-1 shadow-lg">
        {people.map((p) => (
          <li key={p.profile_id}>
            <Link
              href={tracksHref(p.profile_id, date)}
              aria-current={p.profile_id === selected.profile_id ? "true" : undefined}
              className="flex items-start gap-3 px-4 py-2 hover:bg-slate-50 aria-[current=true]:bg-primary-soft"
            >
              <span aria-hidden="true" className={`mt-1.5 size-2 shrink-0 rounded-full ${p.on_duty ? "bg-green-600" : "bg-slate-300"}`} />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{p.full_name}</span>
                <span className="block truncate text-xs text-text-muted">{[p.region, p.status].filter(Boolean).join(" · ")}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}

function DayControl({ fe, date, today }: { fe: string; date: string; today: string }) {
  const router = useRouter();
  const [value, setValue] = useState(date);
  const timer = useRef<number | null>(null);
  const go = useCallback(
    (iso: string) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(iso) && iso !== date && iso <= today) router.push(tracksHref(fe, iso));
    },
    [date, fe, router, today],
  );
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  const arrow = "inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-surface text-slate-700 hover:bg-slate-50 sm:size-9";
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        go(value);
      }}
    >
      <Link href={tracksHref(fe, addDays(date, -1))} className={arrow} aria-label="Previous day">
        <svg aria-hidden="true" viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M12.5 5l-5 5 5 5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Link>
      <DateField
        aria-label="Day"
        value={value}
        max={today}
        className="min-w-0 flex-1"
        onValueChange={(wire) => {
          setValue(wire);
          if (timer.current) window.clearTimeout(timer.current);
          // wait for the typing to stop ("11/12/20" is a valid date on the way to "11/12/2026")
          timer.current = window.setTimeout(() => go(wire), 700);
        }}
      />
      {date < today ? (
        <Link href={tracksHref(fe, addDays(date, 1))} className={arrow} aria-label="Next day">
          <svg aria-hidden="true" viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M7.5 5l5 5-5 5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </Link>
      ) : (
        <span aria-hidden="true" className={`${arrow} opacity-40`}>
          <svg viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M7.5 5l5 5-5 5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      )}
    </form>
  );
}

export function TracksView({
  people,
  selected,
  query,
  today,
  nowIso,
  points,
}: {
  people: PickerPerson[];
  selected: PickerPerson;
  query: TracksQuery;
  today: string;
  nowIso: string;
  points: TrailPoint[] | "error";
}) {
  const router = useRouter();
  const pts = useMemo(() => (points === "error" ? [] : points), [points]);
  const a = useMemo(() => analyseTrail(pts, query.range, new Date(nowIso)), [pts, query.range, nowIso]);
  const api = useRef<TrackMapApi | null>(null);
  const onReady = useCallback((x: TrackMapApi | null) => {
    api.current = x;
  }, []);
  const [dutyLine, countLine] = a.summary ? a.summary.split(" · ") : ["", ""];
  const phrase = windowPhrase(query);
  const gaps = a.problems.filter((p) => p.kind !== "late" && p.kind !== "mocked");
  const notes = a.problems.filter((p) => p.kind === "late" || p.kind === "mocked");
  const legend = [
    a.fixes.some((f) => !f.mocked && !f.received_late) && { key: "dot", label: "Location", swatch: <span className="size-2.5 rounded-full bg-blue-600 ring-1 ring-white" /> },
    a.fixes.some((f) => f.received_late && !f.mocked) && { key: "late", label: "Sent late", swatch: <span className="size-2.5 rounded-full border-2 border-blue-600 bg-white" /> },
    a.fixes.some((f) => f.mocked) && { key: "fake", label: "Fake location", swatch: <span className="size-2.5 rounded-full bg-amber-500 ring-1 ring-amber-800" /> },
    a.lines.some((l) => l.dashed) && { key: "gap", label: "Over 25 min between locations", swatch: <span className="w-5 border-t-2 border-dashed border-slate-500" /> },
    a.offMarkers.length > 0 && {
      key: "off",
      label: "Location went off here",
      swatch: <span className="flex size-3.5 items-center justify-center rounded-full border-2 border-amber-700 bg-white text-[9px] font-bold text-amber-700">!</span>,
    },
  ].filter(Boolean) as { key: string; label: string; swatch: React.ReactNode }[];

  return (
    <div className="flex flex-col gap-4 lg:grid lg:h-[calc(100dvh-4rem)] lg:grid-cols-[320px_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)] lg:gap-x-6 lg:gap-y-5">
      <div className="space-y-3 lg:col-start-1 lg:row-start-1">
        <h1 className="sr-only">FE tracks</h1>
        <FePicker people={people} selected={selected} date={query.date} />
        {query.mode === "day" ? (
          <DayControl fe={selected.profile_id} date={query.date} today={today} />
        ) : (
          <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2.5">
            <div className="min-w-0">
              <p className="text-xs font-medium text-text-muted">Task window</p>
              <p className="text-sm font-medium tabular-nums">
                {dayShort(query.range.from)} {timeHm(query.range.from)} – {dayShort(query.range.to)} {timeHm(query.range.to)}
              </p>
            </div>
            <Link href={tracksHref(selected.profile_id, query.date)} className="shrink-0 text-sm font-medium text-primary underline hover:no-underline">
              Whole day
            </Link>
          </div>
        )}
        <div className="flex items-start justify-between gap-3 pt-1">
          <div className="min-w-0">
            {points === "error" ? (
              <p className="text-sm text-danger">The route could not be loaded.</p>
            ) : a.empty === "no_points" ? (
              <p className="text-base font-semibold">{emptyText("no_points", phrase)}</p>
            ) : (
              <>
                <p className="text-base font-semibold">{dutyLine}</p>
                <p className="text-sm text-text-muted">{countLine}</p>
              </>
            )}
          </div>
          <button type="button" onClick={() => router.refresh()} className={buttonClass("ghost", "shrink-0 px-3!")} aria-label="Reload the route">
            <svg aria-hidden="true" viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M16 10a6 6 0 11-1.8-4.3M16 3.5v3.2h-3.2" />
            </svg>
            Reload
          </button>
        </div>
      </div>

      <section
        aria-label="Route"
        className="relative isolate h-[58vh] min-h-80 overflow-hidden rounded-xl border border-border bg-slate-100 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:h-auto"
      >
        <TrackMap fixes={a.fixes} lines={a.lines} offMarkers={a.offMarkers} onReady={onReady} className="absolute inset-0" />
        {points !== "error" && a.empty && (
          <div className="pointer-events-none absolute inset-0 z-[500] flex items-center justify-center p-6">
            <p className="rounded-xl border border-border bg-surface/95 px-5 py-3 text-sm font-medium shadow-sm">{emptyText(a.empty, phrase)}</p>
          </div>
        )}
        {legend.length > 0 && (
          <ul className="absolute bottom-6 left-2 z-[500] hidden max-w-[calc(100%-1rem)] flex-wrap gap-x-3 gap-y-1 rounded-lg bg-surface/95 px-3 py-1.5 text-xs text-text-muted shadow-sm lg:flex">
            {legend.map((l) => (
              <li key={l.key} className="flex items-center gap-1.5">
                {l.swatch}
                {l.label}
              </li>
            ))}
          </ul>
        )}
      </section>
      {/* phones: the key goes under the map so it does not cover the route */}
      {legend.length > 0 && (
        <ul className="-mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-muted lg:hidden">
          {legend.map((l) => (
            <li key={l.key} className="flex items-center gap-1.5">
              {l.swatch}
              {l.label}
            </li>
          ))}
        </ul>
      )}

      <div className="min-h-0 lg:col-start-1 lg:row-start-2 lg:overflow-y-auto lg:pr-1">
        {points !== "error" && a.empty !== "no_points" && (
          <>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">Gaps and warnings</h2>
            {a.problems.length === 0 ? (
              <p className="text-sm text-text-muted">None: a location came in about every 10 minutes.</p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
                {[...gaps, ...notes].map((p, i) => (
                  <li key={`${p.kind}-${p.from}-${i}`}>
                    <button
                      type="button"
                      disabled={p.focus.length === 0}
                      onClick={() => api.current?.focus(p.focus)}
                      className="flex w-full items-start gap-3 px-4 py-2.5 text-left text-sm hover:bg-slate-50 disabled:cursor-default disabled:hover:bg-transparent"
                    >
                      <span aria-hidden="true" className={`mt-1.5 size-2 shrink-0 rounded-full ${TONE[p.kind]}`} />
                      <span className="min-w-0">
                        {p.when && <span className="block font-medium tabular-nums">{p.when}</span>}
                        <span className={p.when ? "block text-text-muted" : "block"}>{p.text}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {points === "error" && <InlineAlert tone="danger">Reload the page. If it keeps failing, try again later.</InlineAlert>}
      </div>
    </div>
  );
}
