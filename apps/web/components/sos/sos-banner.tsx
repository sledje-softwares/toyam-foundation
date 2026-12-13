"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/browser";
import { Button, ModalDialog, toast, useConfirm } from "@/components/ui";
import {
  alertView,
  barView,
  canAcknowledgeSos,
  cleanNote,
  newIds,
  openSos,
  parseSosRows,
  stackBars,
  type AlertView,
  type Sos,
} from "@/lib/sos";
import { useAlarm } from "./use-alarm";

const POLL_MS = 30_000;
const TICK_MS = 30_000;

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const rpcOf = (c: unknown): Rpc => (name, args) => (c as { rpc: Rpc }).rpc(name, args);

/** Locations list + call + acknowledgement state of one SOS (same content and wording as the Toyam Alert screen). */
function AlertBody({ v }: { v: AlertView }) {
  return (
    <div className="space-y-3 text-sm">
      <p className="text-text-muted">
        {v.raised}
        {v.bySms && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-700">Sent by SMS</span>}
      </p>
      {v.call && (
        <a href={v.call.url} className="inline-flex min-h-11 items-center rounded-full border border-slate-200 px-4 font-medium text-blue-700 hover:bg-primary-soft sm:min-h-9">
          {v.call.label}
        </a>
      )}
      {v.noLocation ? (
        <p className="rounded border border-dashed border-border px-3 py-3 text-text-muted">{v.noLocation}</p>
      ) : (
        <ul className="divide-y divide-border rounded border border-border">
          {v.locations.map((l) => (
            <li key={l.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className={l.latest ? "font-semibold" : ""}>
                  {l.latest && <span className="mr-1.5 text-xs uppercase tracking-wide text-danger">Latest</span>}
                  {l.when}
                </p>
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
                  {l.label && <span>{l.label}</span>}
                  {l.accuracy && <span>{l.accuracy}</span>}
                  {l.battery && <span>{l.battery}</span>}
                  {l.fake && <span className="rounded bg-warning-soft px-1.5 py-0.5 font-medium text-warning">Fake location</span>}
                </p>
              </div>
              <a href={l.mapsUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 font-medium text-blue-700 underline">
                Open in Maps<span className="sr-only"> (new tab)</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {v.bottom.kind === "office" && <p className="font-medium text-danger">{v.bottom.text}</p>}
      {v.bottom.kind === "acknowledged" && (
        <p className="font-medium text-success">
          {v.bottom.text}
          {v.bottom.note && <span className="block font-normal text-text-muted">{v.bottom.note}</span>}
        </p>
      )}
    </div>
  );
}

export function SosBanner({ role }: { role: string }) {
  const confirm = useConfirm();
  const [list, setList] = useState<Sos[]>([]);
  const [now, setNow] = useState(() => new Date());
  const [viewId, setViewId] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const known = useRef<Set<string>>(new Set());
  const loaded = useRef(false);
  const barRef = useRef<HTMLDivElement>(null);
  const canAck = canAcknowledgeSos(role);

  const reload = useCallback(async () => {
    const { data, error } = await rpcOf(createClient())("active_sos");
    if (error) return; // keep what is shown; the next poll tries again
    const next = openSos(parseSosRows(data));
    const fresh = newIds(known.current, next);
    if (fresh.length) {
      const first = next.find((s) => s.id === fresh[0]);
      setAnnounce(first ? `SOS from ${first.feName}. Open the SOS bar at the top of the page.` : "SOS raised.");
    }
    known.current = new Set(next.map((s) => s.id));
    loaded.current = true;
    setList(next);
  }, []);

  // Load, realtime, fallback poll.
  useEffect(() => {
    void reload();
    const supabase = createClient();
    let timer: number | undefined;
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void reload(), 250);
    };
    const channel = supabase
      .channel("sos-banner")
      .on("postgres_changes", { event: "*", schema: "public", table: "sos_alerts" }, soon)
      .on("postgres_changes", { event: "*", schema: "public", table: "sos_locations" }, soon)
      .subscribe();
    const poll = window.setInterval(() => void reload(), POLL_MS);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(poll);
      void supabase.removeChannel(channel);
    };
  }, [reload]);

  // "x min ago" stays fresh.
  useEffect(() => {
    if (!list.length) return;
    const t = window.setInterval(() => setNow(new Date()), TICK_MS);
    return () => window.clearInterval(t);
  }, [list.length]);

  const active = list.length > 0;
  const { soundOn, supported, enable } = useAlarm(active);

  // Reserve the bar's height so sticky page chrome sits below it (--sos-bar-height, read by AppShell).
  useEffect(() => {
    const root = document.documentElement;
    const el = barRef.current;
    if (!active || !el) {
      root.style.removeProperty("--sos-bar-height");
      return;
    }
    const set = () => root.style.setProperty("--sos-bar-height", `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--sos-bar-height");
    };
  }, [active]);

  const acknowledge = async (s: Sos) => {
    const note = await confirm({
      title: `Acknowledge SOS from ${s.feName}?`,
      body: "This stops the ringing on every phone and page. It cannot be undone.",
      confirmLabel: "Acknowledge SOS",
      tone: "danger",
      reason: { label: "Note (optional)", required: false, maxLength: 500, placeholder: "Calling him now" },
    });
    if (note === null) return;
    setBusy(s.id);
    const { data, error } = await rpcOf(createClient())("acknowledge_sos", { p_sos_id: s.id, p_note: cleanNote(note) });
    setBusy(null);
    if (error) {
      toast(`Could not acknowledge: ${error.message}`, "error");
      return;
    }
    const already = (data as { already_acknowledged?: boolean } | null)?.already_acknowledged === true;
    toast(already ? "Someone else had already acknowledged this SOS." : "SOS acknowledged. The ringing stops.", already ? "info" : "success");
    setViewId(null);
    void reload();
  };

  const { shown, more } = useMemo(() => stackBars(list), [list]);
  const viewed = viewId ? list.find((s) => s.id === viewId) ?? null : null;
  const viewedView = viewed ? alertView(viewed, role, now) : null;

  return (
    <>
      <div role="alert" className="sr-only">
        {announce}
      </div>
      {active && (
        <div ref={barRef} className="sticky top-0 z-[60]">
          <section aria-label="Emergency SOS" className="divide-y divide-red-800 bg-red-700 text-white shadow-lg">
            {shown.map((s) => {
              const b = barView(s, now);
              return (
                <div key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
                  <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-white motion-safe:animate-pulse" />
                  <div className="min-w-0 flex-1 basis-64">
                    <p className="font-semibold">
                      {b.title}
                      {b.bySms && <span className="ml-2 rounded bg-white/20 px-1.5 py-0.5 text-xs font-medium">by SMS</span>}
                    </p>
                    <p className="text-sm text-red-50">
                      {b.latestText}
                      {b.latestMapsUrl && (
                        <>
                          {" · "}
                          <a href={b.latestMapsUrl} target="_blank" rel="noopener noreferrer" className="font-medium underline">
                            Open in Maps<span className="sr-only"> (new tab)</span>
                          </a>
                        </>
                      )}
                    </p>
                    {!canAck && <p className="text-xs text-red-100">Ringing until an orchestrator acknowledges.</p>}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setViewId(s.id)}
                      className="min-h-11 rounded-full border border-white/70 px-4 text-sm font-medium hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:min-h-9"
                    >
                      View
                    </button>
                    {canAck && (
                      <button
                        type="button"
                        disabled={busy === s.id}
                        onClick={() => void acknowledge(s)}
                        className="min-h-11 rounded-full bg-white px-4 text-sm font-semibold text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-60 sm:min-h-9"
                      >
                        Acknowledge
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {(more > 0 || (supported && !soundOn)) && (
              <div className="flex flex-wrap items-center gap-3 bg-red-800 px-4 py-1.5 text-sm">
                {more > 0 && (
                  <button type="button" onClick={() => setListOpen(true)} className="min-h-9 font-medium underline focus-visible:outline-2 focus-visible:outline-white">
                    +{more} more
                  </button>
                )}
                {supported && !soundOn && (
                  <button type="button" onClick={enable} className="min-h-9 font-medium underline focus-visible:outline-2 focus-visible:outline-white">
                    Click to turn on sound
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      <ModalDialog
        open={viewedView !== null}
        onClose={() => setViewId(null)}
        title={viewedView?.title ?? "SOS"}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setViewId(null)}>
              Close
            </Button>
            {viewed && canAck && viewedView?.bottom.kind === "acknowledge" && (
              <Button variant="danger" disabled={busy === viewed.id} onClick={() => void acknowledge(viewed)}>
                Acknowledge
              </Button>
            )}
          </>
        }
      >
        {viewedView && <AlertBody v={viewedView} />}
      </ModalDialog>

      <ModalDialog open={listOpen} onClose={() => setListOpen(false)} title={`${list.length} open SOS`} footer={<Button variant="secondary" onClick={() => setListOpen(false)}>Close</Button>}>
        <ul className="divide-y divide-border">
          {list.map((s) => {
            const b = barView(s, now);
            return (
              <li key={s.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{b.title}</p>
                  <p className="text-sm text-text-muted">{b.latestText}</p>
                </div>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setListOpen(false);
                    setViewId(s.id);
                  }}
                >
                  View
                </Button>
              </li>
            );
          })}
        </ul>
      </ModalDialog>
    </>
  );
}
