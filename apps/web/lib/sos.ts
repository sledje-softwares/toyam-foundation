// Emergency SOS (D90) on the office web: pure view logic for the banner, its dialogs and the /sos history page.
// Wording and ordering match the Toyam Alert phone app (apps/alert/src/sos/view.ts). Server shape: the rows of
// active_sos() / sos_history() (migration 20261213100000_sos.sql). docs/26-sos.md "Office web".

export type SosRole = "admin" | "orchestrator" | "office" | "field";

export type SosLocation = {
  key: string;
  recordedAt: string;
  lat: number;
  lon: number;
  accuracyM: number | null;
  mocked: boolean;
  batteryPct: number | null;
  /** 'sos_fix' | 'trail' | 'update' */
  source: string | null;
};

export type Sos = {
  id: string;
  feName: string;
  fePhone: string | null;
  raisedAt: string;
  receivedAt: string | null;
  /** 'notification' | 'app' | 'sms' */
  source: string | null;
  batteryPct: number | null;
  acknowledgedAt: string | null;
  acknowledgedByName: string | null;
  ackNote: string | null;
  /** newest first */
  locations: SosLocation[];
};

export const OFFICE_WAIT_TEXT = "Ringing until an orchestrator acknowledges.";
export const NO_LOCATION_TEXT = "No location yet. Their phone sends one every minute while the SOS is open.";
export const ACK_NOTE_MAX = 500;
/** Stacked bars before "+N more". */
export const MAX_BARS = 3;

/** Roles that may acknowledge (Q38); the server's acknowledge_sos() enforces its own list. */
export function canAcknowledgeSos(role: string | null | undefined): boolean {
  return role === "orchestrator" || role === "admin";
}

// ---------- parsing ----------

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 500): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const time = (v: unknown): string | null => {
  const s = str(v, 64);
  return s && !Number.isNaN(Date.parse(s)) ? s : null;
};

export function parseLocation(v: unknown, i = 0): SosLocation | null {
  if (!isRow(v)) return null;
  const lat = num(v.lat);
  const lon = num(v.lon);
  if (lat === null || lon === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const recordedAt = time(v.recorded_at ?? v.received_at);
  if (!recordedAt) return null;
  const acc = num(v.accuracy_m);
  const battery = num(v.battery_pct);
  return {
    key: v.id !== undefined && v.id !== null ? String(v.id) : `${recordedAt}-${i}`,
    recordedAt,
    lat,
    lon,
    accuracyM: acc !== null && acc >= 0 ? acc : null,
    mocked: v.mocked === true,
    batteryPct: battery !== null && battery >= 0 && battery <= 100 ? Math.round(battery) : null,
    source: str(v.source, 20),
  };
}

/** Locations newest first, each key once. */
export function sortLocations(list: SosLocation[]): SosLocation[] {
  const seen = new Set<string>();
  return list
    .filter((l) => (seen.has(l.key) ? false : (seen.add(l.key), true)))
    .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt));
}

export function parseSos(v: unknown): Sos | null {
  if (!isRow(v)) return null;
  const id = str(v.sos_id ?? v.id, 64);
  const raisedAt = time(v.raised_at ?? v.received_at);
  if (!id || !raisedAt) return null;
  const locs = Array.isArray(v.locations) ? v.locations : [];
  return {
    id,
    feName: str(v.fe_name, 120) ?? "Field operator",
    fePhone: str(v.fe_phone, 40),
    raisedAt,
    receivedAt: time(v.received_at),
    source: str(v.source, 20),
    batteryPct: num(v.battery_pct),
    acknowledgedAt: time(v.acknowledged_at),
    acknowledgedByName: str(v.acknowledged_by_name, 120),
    ackNote: str(v.ack_note, ACK_NOTE_MAX),
    locations: sortLocations(locs.map((l, i) => parseLocation(l, i)).filter((l): l is SosLocation => l !== null)),
  };
}

/** Rows from an rpc answer; open (not yet acknowledged) first for the banner, otherwise newest raised first. */
export function parseSosRows(data: unknown): Sos[] {
  if (!Array.isArray(data)) return [];
  return data.map(parseSos).filter((s): s is Sos => s !== null);
}

/** Open SOS, newest raised first. */
export function openSos(list: Sos[]): Sos[] {
  return list.filter((s) => s.acknowledgedAt === null).sort((a, b) => Date.parse(b.raisedAt) - Date.parse(a.raisedAt));
}

// ---------- links ----------

/** https://www.google.com/maps?q=<lat>,<lon> (docs/26 decision 6). */
export function mapsUrl(lat: number, lon: number): string {
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lon.toFixed(6)}`;
}

/** tel: link, digits and a leading + only; null when there is no usable number. */
export function telUrl(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const clean = phone.replace(/[^\d+]/g, "").replace(/(?!^)\+/g, "");
  return clean.replace(/\D/g, "").length >= 6 ? `tel:${clean}` : null;
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

// ---------- India time ----------

const IST_MS = 330 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");
const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

/** "10:41" (24 h, India time); "" when unreadable. */
export function clock(iso: string | null | undefined): string {
  const t = ms(iso);
  if (t === null) return "";
  const d = new Date(t + IST_MS);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** "10:41" today, "Yesterday 22:10", "12 Dec 10:41" earlier (India dates). */
export function dayClock(iso: string | null | undefined, now: Date = new Date()): string {
  const t = ms(iso);
  if (t === null) return "";
  const d = new Date(t + IST_MS);
  const n = new Date(now.getTime() + IST_MS);
  const dayIndex = (x: Date) => Math.floor(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()) / 86_400_000);
  const diff = dayIndex(n) - dayIndex(d);
  const hm = clock(iso);
  if (diff === 0) return hm;
  if (diff === 1) return `Yesterday ${hm}`;
  const sameYear = d.getUTCFullYear() === n.getUTCFullYear();
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${sameYear ? "" : ` ${d.getUTCFullYear()}`} ${hm}`;
}

/** "just now", "3 min ago", "2 h 5 min ago", "Yesterday", "3 days ago"; "" when unreadable. */
export function ago(iso: string | null | undefined, now: Date = new Date()): string {
  const t = ms(iso);
  if (t === null) return "";
  const sec = Math.max(0, Math.floor((now.getTime() - t) / 1000));
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 === 0 ? `${h} h ago` : `${h} h ${min % 60} min ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "Yesterday" : `${d} days ago`;
}

export function accuracyText(m: number | null): string | null {
  if (m === null) return null;
  if (m >= 1000) return `± ${(m / 1000).toFixed(m >= 10_000 ? 0 : 1)} km`;
  return `± ${Math.max(1, Math.round(m))} m`;
}

// ---------- view models ----------

export type LocationRow = {
  key: string;
  latest: boolean;
  /** "10:46 · 1 min ago" */
  when: string;
  accuracy: string | null;
  battery: string | null;
  /** "At the SOS" for the fix taken when the SOS was sent */
  label: string | null;
  fake: boolean;
  mapsUrl: string;
};

export function locationRow(l: SosLocation, latest: boolean, now: Date): LocationRow {
  return {
    key: l.key,
    latest,
    when: [dayClock(l.recordedAt, now), ago(l.recordedAt, now)].filter(Boolean).join(" · "),
    accuracy: accuracyText(l.accuracyM),
    battery: l.batteryPct === null ? null : `Battery ${l.batteryPct} %`,
    label: l.source === "sos_fix" ? "At the SOS" : null,
    fake: l.mocked,
    mapsUrl: mapsUrl(l.lat, l.lon),
  };
}

export type BarView = {
  id: string;
  /** "SOS · Feroz Khan · 10:41" */
  title: string;
  /** "Latest location 10:46 · ± 12 m" | "No location yet" */
  latestText: string;
  latestMapsUrl: string | null;
  bySms: boolean;
};

export function barView(s: Sos, now: Date = new Date()): BarView {
  const l = s.locations[0];
  const latestText = l
    ? ["Latest location " + (dayClock(l.recordedAt, now) || "unknown time"), accuracyText(l.accuracyM)].filter(Boolean).join(" · ")
    : "No location yet";
  return {
    id: s.id,
    title: `SOS · ${s.feName} · ${dayClock(s.raisedAt, now)}`,
    latestText,
    latestMapsUrl: l ? mapsUrl(l.lat, l.lon) : null,
    bySms: s.source === "sms",
  };
}

export type Bottom =
  | { kind: "acknowledge" }
  | { kind: "office"; text: string }
  | { kind: "acknowledged"; text: string; note: string | null };

export type AlertView = {
  id: string;
  acknowledged: boolean;
  title: string;
  raised: string;
  bySms: boolean;
  call: { label: string; url: string } | null;
  locations: LocationRow[];
  noLocation: string | null;
  bottom: Bottom;
};

export function alertView(s: Sos, role: string | null | undefined, now: Date = new Date()): AlertView {
  const acknowledged = s.acknowledgedAt !== null;
  const tel = telUrl(s.fePhone);
  let bottom: Bottom;
  if (acknowledged) {
    const by = s.acknowledgedByName ? `Acknowledged by ${firstName(s.acknowledgedByName)}` : "Acknowledged";
    const at = dayClock(s.acknowledgedAt, now);
    bottom = { kind: "acknowledged", text: at ? `${by} at ${at}` : by, note: s.ackNote };
  } else if (canAcknowledgeSos(role)) {
    bottom = { kind: "acknowledge" };
  } else {
    bottom = { kind: "office", text: OFFICE_WAIT_TEXT };
  }
  return {
    id: s.id,
    acknowledged,
    title: `SOS · ${s.feName}`,
    raised: ["Raised " + dayClock(s.raisedAt, now), ago(s.raisedAt, now)].filter(Boolean).join(" · "),
    bySms: s.source === "sms",
    call: tel ? { label: `Call ${firstName(s.feName)}`, url: tel } : null,
    locations: s.locations.map((l, i) => locationRow(l, i === 0, now)),
    noLocation: s.locations.length === 0 ? NO_LOCATION_TEXT : null,
    bottom,
  };
}

/** Note box: trimmed, <= 500 characters, null when empty (acknowledge_sos p_note). */
export function cleanNote(v: string): string | null {
  const t = v.trim().slice(0, ACK_NOTE_MAX);
  return t ? t : null;
}

/** Several open SOS: the first MAX_BARS get a bar, the rest are counted ("+N more"). */
export function stackBars<T>(open: T[], max: number = MAX_BARS): { shown: T[]; more: number } {
  if (open.length <= max) return { shown: open, more: 0 };
  return { shown: open.slice(0, max), more: open.length - max };
}

/** Ids in `next` that were not in `prev` (a new SOS announces itself once). */
export function newIds(prev: Set<string>, next: Sos[]): string[] {
  return next.filter((s) => !prev.has(s.id)).map((s) => s.id);
}

/** What the history page shows for the source column. */
export function sourceLabel(source: string | null): string {
  if (source === "sms") return "By SMS";
  if (source === "notification") return "Notification bar";
  if (source === "app") return "In the app";
  return "";
}

/** History row: state text. */
export function stateText(s: Sos, now: Date = new Date()): string {
  if (!s.acknowledgedAt) return "Open";
  const by = s.acknowledgedByName ? `Acknowledged by ${firstName(s.acknowledgedByName)}` : "Acknowledged";
  return `${by} · ${dayClock(s.acknowledgedAt, now)}`;
}
