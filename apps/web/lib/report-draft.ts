/**
 * Phase 2 judgement + whole-report draft in the report workspace (docs/17 §C, D68; brief docs/19): the judgement
 * outcomes of a template, the draft row as polled, the review model (what each suggestion would change), a word diff,
 * the photo plan, and the server-side read of all of it. Pure except `loadAssistState` (which takes the caller's
 * Supabase client; RLS decides). Tested in lib/report-draft.test.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";

// ---------------------------------------------------------------------
// Judgement
// ---------------------------------------------------------------------
export type Outcome = {
  key: string;
  label: string;
  sets: Record<string, string | null>;
};

/** case_templates.judgement → outcomes (malformed entries skipped); null when the template has no judgement. */
export function parseOutcomes(judgement: unknown): Outcome[] | null {
  const list = (judgement as { outcomes?: unknown } | null)?.outcomes;
  if (!Array.isArray(list)) return null;
  const out: Outcome[] = [];
  for (const o of list) {
    if (!o || typeof o !== "object") continue;
    const r = o as Record<string, unknown>;
    if (typeof r.key !== "string" || typeof r.label !== "string") continue;
    const sets: Record<string, string | null> = {};
    if (r.sets && typeof r.sets === "object" && !Array.isArray(r.sets)) {
      for (const [k, v] of Object.entries(r.sets as Record<string, unknown>)) sets[k] = typeof v === "string" ? v : null;
    }
    out.push({ key: r.key, label: r.label, sets });
  }
  return out.length ? out : null;
}

/** What an outcome fixes, as "Label: value" lines ("left empty" for null), in the template's field order. */
export function outcomeEffects(o: Outcome, labels: Map<string, string>): string[] {
  const order = [...labels.keys()];
  return Object.keys(o.sets)
    .sort((a, b) => (order.indexOf(a) + 1 || 1e9) - (order.indexOf(b) + 1 || 1e9))
    .map((k) => `${labels.get(k) ?? k}: ${o.sets[k] ?? "left empty"}`);
}

export type Judgement = {
  id: string;
  outcomeKey: string;
  notes: string;
  by: string | null;
  at: string;
};

export function validateNotes(notes: string): string | null {
  const n = notes.trim().length;
  if (n === 0) return "Write what the investigation found and why this outcome.";
  if (n > 4000) return `Keep the notes under 4 000 characters (now ${n.toLocaleString("en-IN")}).`;
  return null;
}

// ---------------------------------------------------------------------
// Draft row and polling
// ---------------------------------------------------------------------
export type DraftStatus = "queued" | "running" | "done" | "failed";

export type DraftRef = { handle: string; evidenceId: string; label: string };
export type DraftField = {
  key: string;
  value: string;
  kind: "fill" | "change" | "same";
  refs: DraftRef[];
  supported: boolean;
  note: string | null;
};
export type DraftPhoto = {
  handle: string;
  evidenceId: string;
  sectionKey: string;
  position: number;
  caption: string;
};
export type DraftOutput = {
  fields: DraftField[];
  photos: DraftPhoto[];
  gaps: string[];
  dropped: { key: string; reason: string }[];
  context: { files: number; truncated: boolean; redactions: number };
};

export type DraftRow = {
  id: string;
  status: DraftStatus;
  judgementId: string;
  errorCode: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  output: DraftOutput | null;
};

/** The columns the page reads (on load and while polling). */
export const DRAFT_COLUMNS = "id, status, judgement_id, error_code, created_at, started_at, finished_at, output";

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** report_drafts.output → typed (defensive: unknown shapes are dropped, never trusted for rendering HTML). */
export function parseDraftOutput(v: unknown): DraftOutput | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const arr = (x: unknown) => (Array.isArray(x) ? x : []);
  const fields: DraftField[] = arr(o.fields).flatMap((f) => {
    const r = (f ?? {}) as Record<string, unknown>;
    if (typeof r.key !== "string" || typeof r.value !== "string") return [];
    const kind = r.kind === "fill" || r.kind === "change" || r.kind === "same" ? r.kind : "change";
    const refs = arr(r.refs).flatMap((x) => {
      const q = (x ?? {}) as Record<string, unknown>;
      return typeof q.evidence_id === "string"
        ? [
            {
              handle: str(q.handle),
              evidenceId: q.evidence_id,
              label: str(q.label),
            },
          ]
        : [];
    });
    return [
      {
        key: r.key,
        value: r.value,
        kind,
        refs,
        supported: r.supported !== false,
        note: typeof r.note === "string" && r.note.trim() ? r.note : null,
      },
    ];
  });
  const photos: DraftPhoto[] = arr(o.photos).flatMap((p) => {
    const r = (p ?? {}) as Record<string, unknown>;
    if (typeof r.evidence_id !== "string" || typeof r.section_key !== "string") return [];
    return [
      {
        handle: str(r.handle),
        evidenceId: r.evidence_id,
        sectionKey: r.section_key,
        position: Number(r.position) || 0,
        caption: str(r.caption),
      },
    ];
  });
  const ctx = (o.context ?? {}) as Record<string, unknown>;
  return {
    fields,
    photos,
    gaps: arr(o.gaps).filter((g): g is string => typeof g === "string" && g.trim() !== ""),
    dropped: arr(o.dropped).flatMap((d) => {
      const r = (d ?? {}) as Record<string, unknown>;
      return typeof r.key === "string" ? [{ key: r.key, reason: str(r.reason) }] : [];
    }),
    context: {
      files: Number(ctx.files) || 0,
      truncated: ctx.truncated === true,
      redactions: Number(ctx.redactions) || 0,
    },
  };
}

type DraftDbRow = {
  id: string;
  status: string;
  judgement_id: string;
  error_code: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  output: unknown;
};

export function toDraftRow(r: DraftDbRow): DraftRow {
  const status: DraftStatus = r.status === "queued" || r.status === "running" || r.status === "done" || r.status === "failed" ? r.status : "failed";
  return {
    id: r.id,
    status,
    judgementId: r.judgement_id,
    errorCode: r.error_code,
    createdAt: r.created_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    output: status === "done" ? parseDraftOutput(r.output) : null,
  };
}

export const POLL_FAST_MS = 2000;
export const POLL_SLOW_MS = 5000;
export const POLL_SLOW_AFTER_MS = 30_000;
export const POLL_GIVE_UP_MS = 7 * 60_000;

/** Failed reads in a row before polling stops (signed out, offline, RLS refused): "taking longer than expected". */
export const POLL_MAX_ERRORS = 5;
export const POLL_MAX_BACKOFF_MS = 30_000;

/**
 * Delay before the next poll (2 s, then 5 s after 30 s); null = stop and say it is taking too long (7 min).
 * `errors` = failed reads in a row: each doubles the delay (up to 30 s) and the fifth stops polling (SEC-P2W-3).
 */
export function nextPollDelay(elapsedMs: number, errors = 0): number | null {
  if (!(elapsedMs < POLL_GIVE_UP_MS) || errors >= POLL_MAX_ERRORS) return null;
  const base = elapsedMs < POLL_SLOW_AFTER_MS ? POLL_FAST_MS : POLL_SLOW_MS;
  return errors > 0 ? Math.min(base * 2 ** errors, POLL_MAX_BACKOFF_MS) : base;
}

/**
 * Time a poll has run, for nextPollDelay: the larger of the time since polling started in this tab and the time
 * since the draft was created (server time). A browser clock behind the server makes the second negative, so it can
 * never stretch the 2-second phase or the 7-minute budget (SEC-P2W-3); a clock ahead only stops polling earlier.
 */
export function pollElapsed(now: number, localStart: number, createdAtMs: number): number {
  const local = now - localStart;
  const server = Number.isFinite(createdAtMs) ? now - createdAtMs : 0;
  return Math.max(local, server, 0);
}

/** Progress steps: Queued → Writing → Checking (checking = the server validates after the model answered). */
export function draftStep(status: DraftStatus, elapsedRunningMs: number): 0 | 1 | 2 {
  if (status === "queued") return 0;
  if (status === "running") return elapsedRunningMs > 45_000 ? 2 : 1;
  return 2;
}

/** "0:12", "1:05" */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const DRAFT_ERRORS: Record<string, string> = {
  contradicts_judgement:
    "The AI wrote a conclusion that did not match your judgement, so the draft was thrown away. Try again; if it happens again, make the notes clearer.",
  invalid_output: "The AI's answer could not be used. Try again.",
  budget_exhausted: "The monthly AI budget is used up. Ask an admin.",
  rate_limited: "Too many drafts for now.",
  timeout: "The draft took too long and was stopped. Try again.",
  upstream_timeout: "The AI took too long to answer. Try again.",
  upstream_error: "The AI service did not answer properly. Try again.",
  too_large: "This case has too much material for one draft. Mark files that do not matter as not relevant, then try again.",
  judgement_changed: "The judgement changed meanwhile. Draft again for the new judgement.",
  judgement_required: "Record your judgement first.",
  draft_unavailable: "This case type has no AI draft.",
  assist_disabled: "The AI draft is switched off.",
  report_locked: "The report is locked in this status.",
  forbidden: "You cannot draft this report.",
  slow: "Taking longer than expected. Try again.",
};

export function draftErrorText(code: string | null): string {
  return (code && DRAFT_ERRORS[code]) || "The draft failed. Try again.";
}

/** A failure from an earlier visit is shown for an hour, then it is just history. */
export function showFailureOnLoad(row: DraftRow | null, now = Date.now()): boolean {
  return !!row && row.status === "failed" && !!row.finishedAt && now - Date.parse(row.finishedAt) < 60 * 60_000;
}

// ---------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------
export type FieldMeta = {
  key: string;
  label: string;
  type: string;
  sectionKey: string;
  sectionTitle: string;
};

export type Suggestion = DraftField & {
  kind: "fill" | "change" | "same";
  current: string;
  sectionKey: string;
  label: string;
  type: string;
};

/** Values compared the way the server hashes them (CR LF → LF, trimmed); multi-choice as a sorted set. */
export function sameValue(type: string, a: string, b: string): boolean {
  const n = (v: string) => v.replace(/\r\n/g, "\n").trim();
  if (type === "multi_choice") {
    const set = (v: string) => {
      try {
        const x = JSON.parse(v || "[]");
        return Array.isArray(x) ? x.map(String).sort().join("\u0000") : n(v);
      } catch {
        return n(v);
      }
    };
    return set(a) === set(b);
  }
  return n(a) === n(b);
}

/**
 * Each suggestion against the values now (they change as the office saves): fill = field empty, change = differs,
 * same = nothing to do. Fields of other templates' keys (none expected) are skipped.
 */
export function reviewSuggestions(output: DraftOutput, fields: FieldMeta[], current: Record<string, string>): Suggestion[] {
  const meta = new Map(fields.map((f) => [f.key, f]));
  const order = new Map(fields.map((f, i) => [f.key, i]));
  return output.fields
    .flatMap((f) => {
      const m = meta.get(f.key);
      if (!m) return [];
      const cur = current[f.key] ?? "";
      const kind: Suggestion["kind"] = sameValue(m.type, cur, f.value) ? "same" : cur.trim() ? "change" : "fill";
      return [
        {
          ...f,
          kind,
          current: cur,
          sectionKey: m.sectionKey,
          label: m.label,
          type: m.type,
        },
      ];
    })
    .sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));
}

export type ReviewCounts = {
  fill: number;
  change: number;
  same: number;
  pending: number;
};

/** Pending = fill / change not rejected and not taken into the form in this page session. */
export function reviewCounts(s: Suggestion[], decided: ReadonlySet<string>): ReviewCounts {
  const c = { fill: 0, change: 0, same: 0, pending: 0 };
  for (const x of s) {
    c[x.kind] += 1;
    if (x.kind !== "same" && !decided.has(x.key)) c.pending += 1;
  }
  return c;
}

/** Pending suggestions per section key, in section order. */
export function pendingBySection(s: Suggestion[], decided: ReadonlySet<string>): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of s) if (x.kind !== "same" && !decided.has(x.key)) m.set(x.sectionKey, (m.get(x.sectionKey) ?? 0) + 1);
  return m;
}

/** The next pending suggestion after (section, field), wrapping round; null when none is left. */
export function nextPending(
  s: Suggestion[],
  decided: ReadonlySet<string>,
  sectionOrder: string[],
  from: { section: string | null; field: string | null },
): Suggestion | null {
  const pending = s.filter((x) => x.kind !== "same" && !decided.has(x.key));
  if (!pending.length) return null;
  const rank = (x: Suggestion) => sectionOrder.indexOf(x.sectionKey);
  const sorted = [...pending].sort((a, b) => rank(a) - rank(b) || s.indexOf(a) - s.indexOf(b));
  if (!from.section) return sorted[0];
  const here = sectionOrder.indexOf(from.section);
  const idx = from.field ? sorted.findIndex((x) => x.key === from.field) : -1;
  if (idx >= 0) return sorted[(idx + 1) % sorted.length];
  return sorted.find((x) => rank(x) >= here) ?? sorted[0];
}

/** The draft is for the case's latest judgement (else it cannot be accepted: "Judgement changed — draft again"). */
export function draftIsCurrent(row: DraftRow | null, latestJudgementId: string | null): boolean {
  return !!row && !!latestJudgementId && row.judgementId === latestJudgementId;
}

// ---------------------------------------------------------------------
// Word diff
// ---------------------------------------------------------------------
export type DiffPart = { text: string; op: "same" | "add" | "del" };

/**
 * Word-level diff (LCS over words and the spaces between them). Large inputs (> 160 000 cells) come back as one
 * deletion and one addition, which the UI shows as before / after.
 */
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = before.match(/\s+|[^\s]+/g) ?? [];
  const b = after.match(/\s+|[^\s]+/g) ?? [];
  if (a.length * b.length > 160_000) {
    return [...(before ? [{ text: before, op: "del" as const }] : []), ...(after ? [{ text: after, op: "add" as const }] : [])];
  }
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: DiffPart[] = [];
  const push = (text: string, op: DiffPart["op"]) => {
    const last = out[out.length - 1];
    if (last && last.op === op) last.text += text;
    else out.push({ text, op });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push(a[i], "same");
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) push(a[i++], "del");
    else push(b[j++], "add");
  }
  while (i < n) push(a[i++], "del");
  while (j < m) push(b[j++], "add");
  return out;
}

// ---------------------------------------------------------------------
// Photo plan
// ---------------------------------------------------------------------
export type PhotoChoice = {
  sectionKey: string;
  evidenceId: string;
  position: number;
  caption: string | null;
  draftId: string | null;
};

/**
 * The draft's photos of one section in order (positions renumbered 1…n as the server stores them). With `usable`,
 * only those evidence ids are kept: the photos of this case the page loaded that can still be chosen (photo, not
 * withdrawn, not marked not relevant), so Accept photos never sends an id the page did not show (SEC-P2W-2).
 */
export function sectionPlan(output: DraftOutput | null, sectionKey: string, usable?: ReadonlySet<string>): DraftPhoto[] {
  if (!output) return [];
  const seen = new Set<string>();
  return output.photos
    .filter((p) => p.sectionKey === sectionKey && (!usable || usable.has(p.evidenceId)))
    .filter((p) => !seen.has(p.evidenceId) && !!seen.add(p.evidenceId))
    .sort((a, b) => a.position - b.position)
    .map((p, i) => ({ ...p, position: i + 1 }));
}

/** Evidence ids a photo plan may use: photos the page loaded for the case, not marked not relevant (SEC-P2W-2). */
export function choosablePhotoIds(files: Iterable<{ id: string; type: string; relevance?: string | null }>): Set<string> {
  const out = new Set<string>();
  for (const f of files) if (f.type === "photo" && f.relevance !== "not_relevant") out.add(f.id);
  return out;
}

/** Payload of set_report_photo_choices for a plan (or [] = back to automatic placement). */
export function planPayload(plan: DraftPhoto[]): { evidence_id: string; position: number; caption: string | null }[] {
  return plan.slice(0, 60).map((p, i) => ({
    evidence_id: p.evidenceId,
    position: i + 1,
    caption: p.caption.trim() ? p.caption.trim().slice(0, 300) : null,
  }));
}

/** The plan equals what is already chosen for the section (same files, same order): nothing to accept. */
export function planMatchesChoices(plan: DraftPhoto[], choices: PhotoChoice[]): boolean {
  const c = choices.filter((x) => plan.length === 0 || x.sectionKey === plan[0].sectionKey).sort((a, b) => a.position - b.position);
  return plan.length > 0 && plan.length === c.length && plan.every((p, i) => p.evidenceId === c[i].evidenceId);
}

// ---------------------------------------------------------------------
// Server read (RLS) for the page
// ---------------------------------------------------------------------
export type AssistState = {
  /** Long-text field keys with the Format action (case_template_fields.assist_mode = 'format'). */
  formatKeys: string[];
  /** Long-text field keys whose layout prints `**bold**` (text_markup). */
  markupKeys: string[];
  /** Outcomes of the template's judgement; null = the template has no judgement (no Draft). */
  outcomes: Outcome[] | null;
  /** Newest first; [0] counts. */
  judgements: Judgement[];
  /** Latest draft of the case (any judgement). */
  draft: DraftRow | null;
  photoChoices: PhotoChoice[];
};

type Supabase = SupabaseClient<Database>;

/** Everything the assist UI needs, read with the user's session. Failures degrade to "nothing to show". */
export async function loadAssistState(supabase: Supabase, caseId: string, templateId: string | null): Promise<AssistState> {
  const one = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));
  const [fieldsRes, tplRes, judRes, draftRes, choicesRes] = await Promise.all([
    templateId ? supabase.from("case_template_fields").select("key, assist_mode, field_type, text_markup").eq("template_id", templateId) : null,
    templateId ? supabase.from("case_templates").select("judgement").eq("id", templateId).maybeSingle() : null,
    supabase
      .from("case_judgements")
      .select("id, outcome_key, notes, created_at, author:profiles!case_judgements_created_by_fkey(full_name)")
      .eq("case_id", caseId)
      .order("created_at", { ascending: false })
      .limit(20),
    supabase.from("report_drafts").select(DRAFT_COLUMNS).eq("case_id", caseId).order("created_at", { ascending: false }).limit(1),
    supabase.from("report_photo_choices").select("section_key, evidence_id, position, caption, draft_id").eq("case_id", caseId).order("position"),
  ]);
  return {
    formatKeys: (fieldsRes?.data ?? []).filter((f) => f.assist_mode === "format" && f.field_type === "long_text").map((f) => f.key),
    markupKeys: (fieldsRes?.data ?? []).filter((f) => f.text_markup).map((f) => f.key),
    outcomes: parseOutcomes(tplRes?.data?.judgement ?? null),
    judgements: (judRes.data ?? []).map((j) => ({
      id: j.id,
      outcomeKey: j.outcome_key,
      notes: j.notes,
      at: j.created_at,
      by: one(j.author)?.full_name ?? null,
    })),
    draft: draftRes.data?.[0] ? toDraftRow(draftRes.data[0]) : null,
    photoChoices: (choicesRes.data ?? []).map((c) => ({
      sectionKey: c.section_key,
      evidenceId: c.evidence_id,
      position: c.position,
      caption: c.caption,
      draftId: c.draft_id,
    })),
  };
}
