"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { confirmDetailsAction } from "@/app/(app)/field-agreements/actions";
import {
  DETAIL_LABELS,
  FULL_AADHAAR_MESSAGE,
  hasFullAadhaar,
  SOURCE_TEXT,
  validateDetails,
  type DetailKey,
  type Details,
  type Prefilled,
} from "@/lib/fe-agreement/prefill";
import { CARD_TITLES, type CardKind } from "@/lib/fe-agreement/status";
import { Button, buttonClass, DateField, FormField, InlineAlert, Textarea, TextInput, toast, useUnsavedChangesGuard } from "@/components/ui";
import { PhotoZoom } from "./photo-zoom";

const ORDER: DetailKey[] = ["full_name", "father_or_spouse_name", "dob", "address", "pan_no", "aadhaar_last4", "start_date"];
const REQUIRED = new Set<DetailKey>(["full_name", "address", "dob", "pan_no", "aadhaar_last4"]);

/**
 * Step 2: "Are these the details on the cards?" The form starts from the cards' text (rules, not AI) or from the details
 * confirmed before; each field says where its value came from, and turns to "Typed" once changed. The cards stay
 * beside the form to compare. Confirm writes a new details row (the old ones are kept).
 */
export function DetailsStep({
  userId,
  prefilled,
  current,
  cards,
  editing,
}: {
  userId: string;
  prefilled: Prefilled;
  current: Details | null;
  cards: { id: string; kind: CardKind }[];
  editing: boolean;
}) {
  const router = useRouter();
  const start = useMemo<Details>(
    () => current ?? (Object.fromEntries(ORDER.map((k) => [k, prefilled[k].value])) as Details),
    [current, prefilled],
  );
  const [v, setV] = useState<Details>(start);
  const [errors, setErrors] = useState<Partial<Record<DetailKey, string>>>({});
  const [busy, setBusy] = useState(false);
  const dirty = ORDER.some((k) => v[k] !== start[k]);
  useUnsavedChangesGuard(dirty && !busy, { title: "Leave without confirming the details?" });

  const source = (k: DetailKey): string => {
    if (v[k] !== start[k]) return "Typed";
    if (current) return "Confirmed earlier";
    const s = prefilled[k].source;
    if (s && v[k]) return SOURCE_TEXT[s];
    return v[k] ? "Typed" : k === "start_date" ? "Optional" : "Not read from the cards: type it";
  };

  const set = (k: DetailKey, value: string) => {
    setV((o) => ({ ...o, [k]: value }));
    // the full Aadhaar number never stays in a box (rule 7): say so at once
    setErrors((e) => ({ ...e, [k]: hasFullAadhaar(value) ? FULL_AADHAAR_MESSAGE : undefined }));
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const found = validateDetails(v);
    setErrors(found);
    if (Object.keys(found).length) {
      const first = ORDER.find((k) => found[k]);
      if (first) document.getElementById(`fd-${first}`)?.focus();
      return;
    }
    setBusy(true);
    const res = await confirmDetailsAction({ userId, values: v });
    setBusy(false);
    if (!res.ok) {
      setErrors(res.fieldErrors ?? {});
      toast(res.error, "error");
      return;
    }
    toast("Details confirmed.");
    router.replace(`/field-agreements/${userId}`);
    router.refresh();
  }

  const field = (k: DetailKey) => {
    const hint = source(k);
    const common = { id: `fd-${k}`, value: v[k] };
    return (
      <FormField key={k} id={`fd-${k}`} label={DETAIL_LABELS[k]} required={REQUIRED.has(k)} hint={hint} error={errors[k]}>
        {(p) =>
          k === "address" ? (
            <Textarea {...p} {...common} rows={3} maxLength={500} onChange={(e) => set(k, e.target.value)} />
          ) : k === "dob" || k === "start_date" ? (
            <DateField {...p} value={v[k]} onValueChange={(w) => set(k, w)} />
          ) : k === "aadhaar_last4" ? (
            <TextInput
              {...p}
              {...common}
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              className="w-28 font-mono tracking-widest"
              onChange={(e) => set(k, e.target.value.replace(/\D/g, "").slice(0, 4))}
            />
          ) : k === "pan_no" ? (
            <TextInput {...p} {...common} autoComplete="off" maxLength={10} className="w-40 font-mono uppercase tracking-wider" onChange={(e) => set(k, e.target.value.toUpperCase().replace(/\s/g, ""))} />
          ) : (
            <TextInput {...p} {...common} maxLength={120} onChange={(e) => set(k, e.target.value)} />
          )
        }
      </FormField>
    );
  };

  return (
    <section aria-labelledby="details-h" className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <form onSubmit={submit} noValidate className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-5">
        <div>
          <h2 id="details-h" className="text-lg font-semibold">
            Confirm the details on the cards
          </h2>
          <p className="mt-1 text-sm text-text-muted">These are printed in the agreement. Only the last 4 digits of the Aadhaar are kept.</p>
        </div>
        {Object.values(errors).some(Boolean) && (
          <InlineAlert tone="danger" title="Check the highlighted details" />
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">{field("full_name")}</div>
          {field("father_or_spouse_name")}
          {field("dob")}
          <div className="sm:col-span-2">{field("address")}</div>
          {field("pan_no")}
          {field("aadhaar_last4")}
          {field("start_date")}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          {editing && (
            <Link href={`/field-agreements/${userId}`} className={buttonClass("ghost")}>
              Cancel
            </Link>
          )}
          <Button type="submit" disabled={busy}>
            {busy ? "Confirming…" : "Confirm details"}
          </Button>
        </div>
      </form>

      <aside aria-label="The accepted cards" className="space-y-3 lg:sticky lg:top-4 lg:self-start">
        {cards.map((c) => (
          <figure key={c.id}>
            <PhotoZoom id={c.id} title={CARD_TITLES[c.kind]} className="aspect-[1.58] w-full" />
            <figcaption className="mt-1 text-xs text-text-muted">{CARD_TITLES[c.kind]}</figcaption>
          </figure>
        ))}
      </aside>
    </section>
  );
}
