"use client";

// D89: the FE's route on a free map (Leaflet + OpenStreetMap tiles). Leaflet touches `window`, so it is imported
// inside an effect (client only, never during server rendering). Fixes are dots joined in time order; a gap of more
// than 25 minutes is dashed; a fake-GPS fix is amber; a fix sent late is hollow; a location-off span is a small
// marker at the last known fix. A dot opens a popup with the time, accuracy, battery and a shareable Google Maps link.
import "leaflet/dist/leaflet.css";
import { useEffect, useRef } from "react";
import type * as Leaflet from "leaflet";
import { popupLines, timeHm, type Fix, type MapLine, type OffMarker } from "@/lib/location-trail";

export type TrackMapApi = {
  /** Fit the map to these fixes (one fix: zoom in and open its popup). */
  focus(fixes: Fix[]): void;
};

const ROUTE = "#2563eb"; // blue-600
const GAP = "#64748b"; // slate-500
const FAKE_FILL = "#f59e0b"; // amber-500
const FAKE_STROKE = "#92400e"; // amber-800
const INDIA: [number, number] = [22.5, 79];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Popup content built as DOM (no HTML strings): time, late sending, accuracy / battery, fake, link, Copy / Open. */
function popupContent(f: Fix): HTMLElement {
  const p = popupLines(f);
  const root = el("div", "min-w-56 space-y-1 text-[13px] leading-snug text-text");
  root.append(el("div", "text-sm font-semibold", p.when));
  if (p.sent) root.append(el("div", "text-warning", p.sent));
  const facts = [p.accuracy, p.battery].filter(Boolean).join(" · ");
  if (facts) root.append(el("div", "text-text-muted", facts));
  if (p.fake) root.append(el("div", "font-medium text-warning", "Fake location (mock app)"));
  const url = el("div", "select-all whitespace-nowrap rounded bg-slate-50 px-2 py-1 font-mono text-[11px] text-text", p.url);
  root.append(url);
  const row = el("div", "flex items-center gap-2 pt-1");
  const copy = el("button", "rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50", "Copy link");
  copy.type = "button";
  copy.addEventListener("click", () => {
    void navigator.clipboard?.writeText(p.url).then(
      () => {
        copy.textContent = "Copied";
        window.setTimeout(() => (copy.textContent = "Copy link"), 1500);
      },
      () => {
        copy.textContent = "Select the link to copy";
      },
    );
  });
  const open = el("a", "rounded-full bg-blue-600 px-3 py-1 text-xs font-medium hover:bg-blue-700", "Open");
  open.style.color = "#fff"; // beats Leaflet's `.leaflet-container a` colour
  open.href = p.url;
  open.target = "_blank";
  open.rel = "noopener noreferrer";
  row.append(copy, open);
  root.append(row);
  return root;
}

export function TrackMap({
  fixes,
  lines,
  offMarkers,
  onReady,
  className,
}: {
  fixes: Fix[];
  lines: MapLine[];
  offMarkers: OffMarker[];
  onReady?: (api: TrackMapApi | null) => void;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let map: Leaflet.Map | null = null;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled || !box.current) return;
      map = L.map(box.current, { zoomControl: true, attributionControl: true, preferCanvas: false });
      // the view first: Leaflet adds layers only once the map has one (whenReady)
      if (fixes.length > 1) map.fitBounds(L.latLngBounds(fixes.map((f) => [f.lat, f.lon] as [number, number])), { padding: [40, 40], maxZoom: 16 });
      else if (fixes.length === 1) map.setView([fixes[0].lat, fixes[0].lon], 15);
      else map.setView(INDIA, 5);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
      }).addTo(map);

      for (const l of lines) {
        L.polyline(l.coords, l.dashed
          ? { color: GAP, weight: 2.5, opacity: 0.9, dashArray: "6 8", interactive: false }
          : { color: ROUTE, weight: 3.5, opacity: 0.75, interactive: false }).addTo(map);
      }

      for (const o of offMarkers) {
        const icon = L.divIcon({
          className: "",
          html: '<span style="display:flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:9999px;background:#fff;border:2px solid #b45309;color:#b45309;font:700 12px/1 system-ui">!</span>',
          iconSize: [22, 22],
          iconAnchor: [11, 30],
        });
        const what = o.kind === "location_off" ? "Location off" : "Location permission removed";
        L.marker([o.lat, o.lon], { icon, keyboard: false })
          .bindTooltip(`${what} ${timeHm(o.from)} – ${o.to ? timeHm(o.to) : "now"}`, { direction: "top", offset: [0, -28] })
          .addTo(map);
      }

      let accuracy: Leaflet.Circle | null = null;
      const markers = new Map<number, Leaflet.CircleMarker>();
      fixes.forEach((f, i) => {
        const last = i === fixes.length - 1;
        const firstDot = i === 0;
        const m = L.circleMarker([f.lat, f.lon], {
          radius: last ? 8 : firstDot ? 6 : 4.5,
          weight: f.received_late ? 2 : 1.5,
          color: f.mocked ? FAKE_STROKE : f.received_late ? ROUTE : "#ffffff",
          fillColor: f.mocked ? FAKE_FILL : f.received_late ? "#ffffff" : ROUTE,
          fillOpacity: 1,
        });
        m.bindPopup(() => popupContent(f), { maxWidth: 380, autoPanPadding: [24, 24] });
        m.on("popupopen", () => {
          accuracy?.remove();
          if (f.accuracy_m && f.accuracy_m > 0 && map) {
            accuracy = L.circle([f.lat, f.lon], { radius: f.accuracy_m, color: ROUTE, weight: 1, fillOpacity: 0.08, interactive: false }).addTo(map);
          }
        });
        m.on("popupclose", () => {
          accuracy?.remove();
          accuracy = null;
        });
        if (firstDot && fixes.length > 1) m.bindTooltip("Start", { permanent: true, direction: "left", offset: [-8, 0] });
        if (last) m.bindTooltip(fixes.length > 1 ? "Latest" : "Only location", { permanent: true, direction: "right", offset: [10, 0] });
        m.addTo(map!);
        markers.set(f.id, m);
      });
      // the latest dot on top
      if (fixes.length) markers.get(fixes[fixes.length - 1].id)?.bringToFront();


      onReady?.({
        focus(list) {
          if (!map || list.length === 0) return;
          if (list.length === 1) {
            map.setView([list[0].lat, list[0].lon], Math.max(map.getZoom(), 16));
            markers.get(list[0].id)?.openPopup();
            return;
          }
          map.fitBounds(L.latLngBounds(list.map((f) => [f.lat, f.lon] as [number, number])), { padding: [60, 60], maxZoom: 17 });
        },
      });
    })();
    return () => {
      cancelled = true;
      onReady?.(null);
      map?.remove();
    };
  }, [fixes, lines, offMarkers, onReady]);

  return <div ref={box} className={className} role="region" aria-label="Map of the route" />;
}
