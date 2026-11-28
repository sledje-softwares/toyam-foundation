/** Command palette: pure matching, ranking, and recents. No React, no Next, no Supabase: unit-tested. */
import { NAV_ITEMS } from "@/lib/nav";
import type { Enums } from "@/lib/database.types";

export type PaletteItem = {
  id: string;
  group: "Actions" | "Go to" | "Cases" | "Recent";
  label: string;
  /** Secondary text (insured, claim no., policy no.). */
  hint?: string;
  href: string;
  /** Extra text that also matches. */
  keywords?: string;
};

export type CaseHit = {
  case_ref: string;
  insurer_claim_no: string;
  policy_no: string | null;
  insured: string | null;
  status: string;
};

export function normalize(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
}

/** Higher is better; 0 = no match. Label prefix > word prefix > substring > keywords > in-order letters. */
export function scoreItem(query: string, item: Pick<PaletteItem, "label" | "keywords" | "hint">): number {
  const q = normalize(query);
  if (!q) return 1;
  const label = normalize(item.label);
  if (label === q) return 100;
  if (label.startsWith(q)) return 90;
  if (label.split(/[\s/\-_.]+/).some((w) => w.startsWith(q))) return 75;
  if (label.includes(q)) return 60;
  const extra = normalize(`${item.keywords ?? ""} ${item.hint ?? ""}`);
  if (extra.split(/[\s/\-_.,]+/).some((w) => w.startsWith(q))) return 50;
  if (extra.includes(q)) return 40;
  const words = q.split(" ");
  const hay = `${label} ${extra}`;
  if (words.length > 1 && words.every((w) => hay.includes(w))) return 30;
  // Letters in order inside the label (short queries only: "nc" matches "New case").
  if (q.length >= 2 && q.length <= 6) {
    let i = 0;
    for (const ch of label) if (ch === q[i]) i++;
    if (i === q.length) return 10;
  }
  return 0;
}

export function rankItems<T extends PaletteItem>(query: string, items: T[]): T[] {
  return items
    .map((item, i) => ({ item, i, s: scoreItem(query, item) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item);
}

/** Splits text into plain and matched parts for highlighting. */
export function highlightParts(text: string, query: string): { text: string; match: boolean }[] {
  const q = query.trim();
  if (!q) return [{ text, match: false }];
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return [{ text, match: false }];
  return [
    { text: text.slice(0, idx), match: false },
    { text: text.slice(idx, idx + q.length), match: true },
    { text: text.slice(idx + q.length), match: false },
  ].filter((p) => p.text);
}

type UserRole = Enums<"user_role">;

/** Actions and navigation the role may use; `caseRef` adds actions for the case page being viewed. */
export function navItems(role: UserRole, caseRef: string | null): PaletteItem[] {
  const items: PaletteItem[] = [];
  if (role === "field") return items;
  items.push({ id: "act:new-case", group: "Actions", label: "New case", href: "/cases/new", keywords: "create add" });
  if (caseRef) {
    const q = encodeURIComponent(caseRef);
    items.push({
      id: "act:assign",
      group: "Actions",
      label: `Assign field task for ${caseRef}`,
      href: `/tasks/new?case=${q}`,
      keywords: "field work operator",
    });
    items.push({ id: "act:report", group: "Actions", label: `Open report for ${caseRef}`, href: `/reports/${q}`, keywords: "write" });
  }
  for (const n of NAV_ITEMS) {
    if (!n.roles.includes(role)) continue;
    items.push({ id: `nav:${n.href}`, group: "Go to", label: n.label, href: n.href, keywords: n.group ?? "" });
  }
  return items;
}

export function caseItems(hits: CaseHit[]): PaletteItem[] {
  return hits.map((c) => {
    const parts = [c.insured, c.insurer_claim_no, c.policy_no].filter((x): x is string => !!x);
    return {
      id: `case:${c.case_ref}`,
      group: "Cases" as const,
      label: c.case_ref,
      hint: parts.join(" · "),
      keywords: parts.join(" "),
      href: `/cases/${encodeURIComponent(c.case_ref)}`,
    };
  });
}

// ---- recents (the component stores them; shaping is pure) --------------------
export const RECENTS_MAX = 6;

export function pushRecent(list: PaletteItem[], item: PaletteItem): PaletteItem[] {
  const entry: PaletteItem = { ...item, group: "Recent" };
  return [entry, ...list.filter((r) => r.href !== item.href)].slice(0, RECENTS_MAX);
}

/** Validates what came back from storage (untrusted). Only same-origin paths are kept. */
export function parseRecents(raw: string | null): PaletteItem[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    const out: PaletteItem[] = [];
    for (const r of v) {
      if (!r || typeof r !== "object") continue;
      const o = r as Record<string, unknown>;
      if (typeof o.id !== "string" || typeof o.label !== "string" || typeof o.href !== "string") continue;
      if (!o.href.startsWith("/") || o.href.startsWith("//")) continue;
      out.push({
        id: o.id.slice(0, 120),
        group: "Recent",
        label: o.label.slice(0, 120),
        hint: typeof o.hint === "string" ? o.hint.slice(0, 160) : undefined,
        href: o.href.slice(0, 300),
      });
    }
    return out.slice(0, RECENTS_MAX);
  } catch {
    return [];
  }
}

/** Case ref in the current path: /cases/INV-…, /reports/INV-… */
export function caseRefFromPath(path: string): string | null {
  const m = /^\/(?:cases|reports)\/([A-Za-z0-9._%-]+)/.exec(path);
  if (!m || m[1] === "new") return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}
