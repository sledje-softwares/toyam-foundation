"use client";

import { useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui";
import { AiChip, CategoryTag, PENDING_TEXT, SuggestionReason } from "@/components/mail-suggestions/mail-suggestions-panel";
import { ITEM_MAX, ITEMS_MAX, itemSummary, type CategoryOption, type ChecklistItemOption, type ItemErrors, type PayloadItem } from "@/lib/task-items";
import { linkRefs, newTaskRows, suggestionRowKey, type MailJobState, type MailSuggestion, type NewTaskRow } from "@/lib/mail-suggestions";

type Pick = { checked: boolean; description: string; is_mandatory: boolean };
type Custom = { key: string; description: string; category_id: string; is_mandatory: boolean };

/**
 * Starting picks for a checklist. The first field task of a case starts with the standard items ticked; a later task
 * (`untickAll`: the case already has a field task) starts with nothing ticked, so the office picks only what is still
 * needed.
 */
function defaults(items: ChecklistItemOption[], checklistId: string, untickAll = false): Record<string, Pick> {
  const out: Record<string, Pick> = {};
  for (const i of items) if (i.checklist_id === checklistId) out[i.id] = { checked: !untickAll && !i.is_extra, description: i.description, is_mandatory: i.is_mandatory };
  return out;
}

const NO_SUGGESTIONS: MailSuggestion[] = [];
const NO_IDS: ReadonlySet<string> = new Set();

/** D77: suggestions start unticked; ticked ones are optional items unless the office marks them required. */
function suggestionDefaults(suggestions: MailSuggestion[]): Record<string, Pick> {
  return Object.fromEntries(suggestions.map((s) => [s.id, { checked: false, description: s.action, is_mandatory: false }]));
}

/**
 * State of the item editor (D57): the picks on the chosen checklist's items, the AI suggestions from the insurer's mail
 * (D77) and the custom items. The form owns it so it can ask before a checklist switch throws the edits away. Custom
 * items and ticked suggestions belong to the task, so a switch keeps them. `activeCategoryIds`: a suggestion whose
 * category is not active is sent without one (the server accepts only active categories).
 */
export function useItemSelection(
  items: ChecklistItemOption[],
  initialChecklistId: string,
  suggestions: MailSuggestion[] = NO_SUGGESTIONS,
  activeCategoryIds: ReadonlySet<string> = NO_IDS,
  untickAll = false,
) {
  const [checklistId, setChecklistId] = useState(initialChecklistId);
  const [picks, setPicks] = useState(() => defaults(items, initialChecklistId, untickAll));
  const [customs, setCustoms] = useState<Custom[]>([]);
  const [sugg, setSugg] = useState(() => suggestionDefaults(suggestions));
  const seq = useRef(0);

  const own = useMemo(() => items.filter((i) => i.checklist_id === checklistId), [items, checklistId]);
  const standard = own.filter((i) => !i.is_extra);
  const extra = own.filter((i) => i.is_extra);

  const edited = useMemo(() => {
    const base = defaults(items, checklistId, untickAll);
    return own.some((i) => {
      const p = picks[i.id];
      const b = base[i.id];
      return !p || p.checked !== b.checked || p.description.trim() !== b.description || p.is_mandatory !== b.is_mandatory;
    });
  }, [items, checklistId, own, picks, untickAll]);

  /** How each suggestion shows against the chosen checklist (its own item, ticks a checklist item, already on it). */
  const mailRows = useMemo(
    () => newTaskRows(suggestions, own.map((i) => ({ id: i.id, description: i.description, is_extra: i.is_extra, checked: Boolean(picks[i.id]?.checked) }))),
    [suggestions, own, picks],
  );
  const mailTicked = useMemo(() => mailRows.filter((r) => r.kind === "custom" && sugg[r.s.id]?.checked).map((r) => r.s), [mailRows, sugg]);

  /**
   * Payload in the order the database stores (the operator's checklist order): custom, ticked standard, ticked extra,
   * ticked suggestions. Each entry remembers its row.
   */
  const entries = useMemo(() => {
    const out: { rowKey: string; item: PayloadItem }[] = [];
    for (const c of customs) out.push({ rowKey: c.key, item: { source_item_id: null, description: c.description, category_id: c.category_id || null, is_mandatory: c.is_mandatory } });
    for (const i of [...standard, ...extra]) {
      const p = picks[i.id];
      if (p?.checked) out.push({ rowKey: i.id, item: { source_item_id: i.id, description: p.description, category_id: i.category_id, is_mandatory: p.is_mandatory } });
    }
    for (const s of mailTicked) {
      const p = sugg[s.id];
      const category = s.category_id && activeCategoryIds.has(s.category_id) ? s.category_id : null;
      out.push({ rowKey: suggestionRowKey(s.id), item: { source_item_id: null, description: p.description, category_id: category, is_mandatory: p.is_mandatory } });
    }
    return out;
  }, [standard, extra, picks, mailTicked, sugg, activeCategoryIds, customs]);

  /** Which entries came from which suggestions (linked after the task is created, D77). */
  const links = useMemo(() => linkRefs(entries, mailRows), [entries, mailRows]);

  const summary = itemSummary({
    standardTotal: standard.length,
    standardTicked: standard.filter((i) => picks[i.id]?.checked).length,
    extraTicked: extra.filter((i) => picks[i.id]?.checked).length,
    custom: customs.length,
    fromMail: mailTicked.length,
  });

  return {
    checklistId,
    standard,
    extra,
    picks,
    customs,
    mailRows,
    sugg,
    edited,
    entries,
    links,
    summary,
    switchTo: (id: string) => {
      setChecklistId(id);
      setPicks(defaults(items, id, untickAll));
    },
    setPick: (id: string, patch: Partial<Pick>) => setPicks((p) => ({ ...p, [id]: { ...p[id], ...patch } })),
    /** Ticking a suggestion that repeats a checklist item ticks that item (never the same thing twice). */
    tickSuggestion: (r: NewTaskRow, checked: boolean) => {
      if (r.kind === "item") setPicks((p) => ({ ...p, [r.item.id]: { ...p[r.item.id], checked } }));
      else if (r.kind === "custom") setSugg((x) => ({ ...x, [r.s.id]: { ...x[r.s.id], checked } }));
    },
    setSuggestion: (id: string, patch: Partial<Pick>) => setSugg((x) => ({ ...x, [id]: { ...x[id], ...patch } })),
    addCustom: () => {
      const key = `custom-${seq.current++}`;
      setCustoms((c) => [...c, { key, description: "", category_id: "", is_mandatory: true }]);
    },
    setCustom: (key: string, patch: Partial<Custom>) => setCustoms((c) => c.map((x) => (x.key === key ? { ...x, ...patch } : x))),
    removeCustom: (key: string) => setCustoms((c) => c.filter((x) => x.key !== key)),
  };
}

export type ItemSelection = ReturnType<typeof useItemSelection>;

const FIELD =
  "h-11 w-full rounded border border-border-input bg-surface px-3 text-base sm:h-9 sm:text-sm text-text placeholder:text-text-muted aria-[invalid=true]:border-danger";

function RequiredToggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 text-sm sm:min-h-9">
      <input type="checkbox" className="size-4 accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={`${label}: required`} />
      Required
    </label>
  );
}

export function ItemsEditor({
  selection: s,
  categories,
  categoryNames,
  errors,
  onChange,
  mailJob = "none",
}: {
  selection: ItemSelection;
  categories: CategoryOption[];
  categoryNames: ReadonlyMap<string, string>;
  errors?: ItemErrors;
  onChange: () => void;
  /** D77: state of the AI's reading of the insurer's mail (a line while it is pending and nothing is suggested yet). */
  mailJob?: MailJobState;
}) {
  const uid = useId();
  // Server errors are by payload index; show them on the row they came from.
  const rowError = new Map<string, string>();
  s.entries.forEach((e, i) => {
    const m = errors?.rows[i];
    if (m) rowError.set(e.rowKey, m);
  });
  const full = s.entries.length >= ITEMS_MAX;
  const inTemplate = categories.filter((c) => c.in_template);
  const others = categories.filter((c) => !c.in_template);
  const change = (fn: () => void) => () => {
    fn();
    onChange();
  };

  const row = (i: ChecklistItemOption) => {
    const p = s.picks[i.id];
    if (!p) return null;
    const err = rowError.get(i.id);
    const cat = i.category_id ? categoryNames.get(i.category_id) : undefined;
    return (
      <li key={i.id} className="rounded-lg border border-border bg-surface px-3 py-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="inline-flex min-h-11 flex-1 basis-56 cursor-pointer items-center gap-2 text-sm sm:min-h-9">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={p.checked}
              onChange={(e) => {
                s.setPick(i.id, { checked: e.target.checked });
                onChange();
              }}
            />
            {p.checked ? (
              <span className="sr-only">Include: {i.description}</span>
            ) : (
              <span className="text-text-muted">{i.description}</span>
            )}
          </label>
          {p.checked && (
            <>
              <input
                type="text"
                aria-label={`Description of: ${i.description}`}
                aria-invalid={err ? true : undefined}
                aria-describedby={err ? `${uid}-${i.id}` : undefined}
                value={p.description}
                maxLength={ITEM_MAX}
                autoComplete="off"
                onChange={(e) => {
                  s.setPick(i.id, { description: e.target.value });
                  onChange();
                }}
                className={`${FIELD} order-last basis-full sm:order-none sm:basis-auto sm:flex-[3]`}
              />
              <RequiredToggle checked={p.is_mandatory} label={i.description} onChange={(v) => { s.setPick(i.id, { is_mandatory: v }); onChange(); }} />
            </>
          )}
          {cat && <span className="shrink-0 rounded bg-slate-100 px-2 py-0.5 text-xs text-text-muted">{cat}</span>}
        </div>
        {err && (
          <p id={`${uid}-${i.id}`} className="mt-1 text-sm text-danger">
            {err}
          </p>
        )}
      </li>
    );
  };

  // D77: the AI's suggestions, unticked until the office ticks them (rule 5, D70).
  const showMail = new Set(s.mailRows.map((r) => r.s.email_id)).size > 1;
  const mailRow = (r: NewTaskRow) => {
    const sg = r.s;
    const key = suggestionRowKey(sg.id);
    if (r.kind === "on_checklist") {
      return (
        <li key={sg.id} className="rounded-lg border border-border bg-surface px-3 py-2 text-sm">
          <p className="text-text-muted">{sg.action}</p>
          <p className="mt-0.5 text-xs">Already on the checklist: “{r.item.description}”</p>
        </li>
      );
    }
    const p = r.kind === "custom" ? s.sugg[sg.id] : undefined;
    const checked = r.kind === "item" ? r.item.checked : Boolean(p?.checked);
    const err = rowError.get(key);
    return (
      <li key={sg.id} className="rounded-lg border border-border bg-surface px-3 py-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="inline-flex min-h-11 flex-1 basis-56 cursor-pointer items-center gap-2 text-sm sm:min-h-9">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={checked}
              disabled={full && !checked}
              onChange={(e) => {
                s.tickSuggestion(r, e.target.checked);
                onChange();
              }}
            />
            {checked && r.kind === "custom" ? <span className="sr-only">Include: {sg.action}</span> : <span className={checked ? "" : "text-text-muted"}>{sg.action}</span>}
          </label>
          {checked && p && (
            <>
              <input
                type="text"
                aria-label={`Description of: ${sg.action}`}
                aria-invalid={err ? true : undefined}
                aria-describedby={err ? `${uid}-${key}` : undefined}
                value={p.description}
                maxLength={ITEM_MAX}
                autoComplete="off"
                onChange={(e) => {
                  s.setSuggestion(sg.id, { description: e.target.value });
                  onChange();
                }}
                className={`${FIELD} order-last basis-full sm:order-none sm:basis-auto sm:flex-[3]`}
              />
              <RequiredToggle checked={p.is_mandatory} label={sg.action} onChange={(v) => { s.setSuggestion(sg.id, { is_mandatory: v }); onChange(); }} />
            </>
          )}
          {sg.category_name && <CategoryTag name={sg.category_name} />}
        </div>
        <div className="pl-6">
          <SuggestionReason s={sg} showMail={showMail} />
          {r.kind === "item" && (
            <p className="mt-0.5 text-xs">
              {r.item.is_extra
                ? `Same as “${r.item.description}” under More items: ticking one ticks both.`
                : `Same as the checklist item “${r.item.description}”: ticking it puts that item back on the task.`}
            </p>
          )}
        </div>
        {err && (
          <p id={`${uid}-${key}`} className="mt-1 text-sm text-danger">
            {err}
          </p>
        )}
      </li>
    );
  };

  const hasChecklist = s.standard.length + s.extra.length > 0;
  return (
    <div className="mt-3 space-y-3" data-items-editor>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">Items on this task</h3>
        <p className="text-xs text-text-muted" aria-live="polite">
          {hasChecklist ? s.summary : s.entries.length ? s.summary.replace(/^0 of 0 items · /, "") : "No items yet"}
        </p>
      </div>
      {errors?.list && (
        <p role="alert" className="text-sm text-danger">
          {errors.list}
        </p>
      )}

      {s.customs.length > 0 && (
        <ul className="space-y-2">
          {s.customs.map((c) => {
            const err = rowError.get(c.key);
            return (
              <li key={c.key} className="rounded-lg border border-border bg-surface px-3 py-2">
                <div className="grid gap-2 sm:grid-cols-[1fr_14rem]">
                  <input
                    type="text"
                    aria-label="Custom item description"
                    aria-invalid={err ? true : undefined}
                    aria-describedby={err ? `${uid}-${c.key}` : undefined}
                    placeholder="What should the operator collect?"
                    value={c.description}
                    maxLength={ITEM_MAX}
                    autoComplete="off"
                    onChange={(e) => {
                      s.setCustom(c.key, { description: e.target.value });
                      onChange();
                    }}
                    className={FIELD}
                  />
                  <select
                    aria-label="Evidence category of the custom item"
                    value={c.category_id}
                    onChange={(e) => {
                      s.setCustom(c.key, { category_id: e.target.value });
                      onChange();
                    }}
                    className={FIELD}
                  >
                    <option value="">No category (does not tick itself)</option>
                    {inTemplate.length > 0 && (
                      <optgroup label="Used by this case's report">
                        {inTemplate.map((k) => (
                          <option key={k.id} value={k.id}>
                            {k.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {others.length > 0 && (
                      <optgroup label={inTemplate.length ? "Other categories" : "Categories"}>
                        {others.map((k) => (
                          <option key={k.id} value={k.id}>
                            {k.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <RequiredToggle checked={c.is_mandatory} label="Custom item" onChange={(v) => { s.setCustom(c.key, { is_mandatory: v }); onChange(); }} />
                  <Button type="button" variant="secondary" className="min-h-11 sm:min-h-9" onClick={change(() => s.removeCustom(c.key))}>
                    Remove
                  </Button>
                </div>
                {err && (
                  <p id={`${uid}-${c.key}`} className="mt-1 text-sm text-danger">
                    {err}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <Button type="button" variant="secondary" className="min-h-11 sm:min-h-9" disabled={full} onClick={change(s.addCustom)}>
        Add custom item
      </Button>
      {full && <p className="text-xs text-text-muted">A task can have at most {ITEMS_MAX} items.</p>}

      {s.standard.length > 0 && <ul className="space-y-2">{s.standard.map(row)}</ul>}

      {s.extra.length > 0 && (
        <details className="rounded-lg border border-dashed border-border px-3 py-1" open={s.extra.some((i) => s.picks[i.id]?.checked || rowError.has(i.id))}>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium sm:min-h-9">More items (used less often)</summary>
          <ul className="space-y-2 pb-2">{s.extra.map(row)}</ul>
        </details>
      )}

      {(s.mailRows.length > 0 || mailJob === "pending") && (
        <section aria-labelledby={`${uid}-mail`} className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 id={`${uid}-mail`} className="text-sm font-medium">
              Suggested from the insurer&apos;s mail
            </h4>
            <AiChip />
          </div>
          {s.mailRows.length === 0 ? (
            <p className="text-sm text-text-muted">{PENDING_TEXT}</p>
          ) : (
            <ul className="space-y-2">{s.mailRows.map(mailRow)}</ul>
          )}
        </section>
      )}

      <input type="hidden" name="items_json" value={JSON.stringify(s.entries.map((e) => e.item))} />
      {s.links.length > 0 && <input type="hidden" name="mail_links_json" value={JSON.stringify(s.links)} />}
    </div>
  );
}
