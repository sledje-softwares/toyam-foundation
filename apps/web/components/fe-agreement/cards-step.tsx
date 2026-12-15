"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { reviewCardAction } from "@/app/(app)/field-agreements/actions";
import { formatDate, formatDateTime } from "@/lib/format";
import { CARD_KINDS, CARD_TITLES, cardState, type CardKind } from "@/lib/fe-agreement/status";
import { Badge, Button, InlineAlert, toast, useConfirm } from "@/components/ui";
import { PhotoZoom, photoUrl } from "./photo-zoom";

type Photo = {
  id: string;
  kind: CardKind;
  created_at: string;
  decision: "accepted" | "ask_again" | null;
  reason: string | null;
  reviewed_at: string | null;
  reviewer: string | null;
  ocr_text: string | null;
};
type Slot = { current: Photo | null; lastAsked: Photo | null; earlier: Photo[] };

const STATE_BADGE = {
  to_check: { label: "To check", tone: "warning" },
  accepted: { label: "Accepted", tone: "success" },
  asked_again: { label: "Asked again", tone: "neutral" },
  missing: { label: "Not sent yet", tone: "neutral" },
} as const;

/**
 * Step 1: "Can I read every card clearly?" Three large photos side by side, each with Accept / Ask again. Asking again
 * needs a reason; the FE is told and sends a new photo (the old one is kept, under "Earlier photos").
 */
export function CardsStep({ userId, name, slots }: { userId: string; name: string; slots: Record<CardKind, Slot> }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [, start] = useTransition();
  const states = CARD_KINDS.map((k) => cardState(slots[k]));
  const toCheck = states.filter((s) => s === "to_check").length;
  const accepted = states.filter((s) => s === "accepted").length;
  const waiting = CARD_KINDS.filter((k, i) => states[i] === "missing" || states[i] === "asked_again").map((k) => CARD_TITLES[k]);

  async function review(p: Photo, decision: "accepted" | "ask_again") {
    let reason: string | undefined;
    if (decision === "ask_again") {
      const r = await confirm({
        title: `Ask for the ${CARD_TITLES[p.kind]} again?`,
        body: `${name} is told why and sends a new photo. This photo is kept.`,
        confirmLabel: "Ask again",
        tone: "warning",
        reason: { label: "What is wrong with it?", hint: "For example: blurred, glare on the number, back side missing.", minLength: 3, maxLength: 300 },
      });
      if (r === null) return;
      reason = r;
    }
    setBusy(p.id);
    const res = await reviewCardAction({ userId, photoId: p.id, decision, reason });
    setBusy(null);
    if (!res.ok) {
      toast(res.error, "error");
      return;
    }
    toast(decision === "accepted" ? `${CARD_TITLES[p.kind]} accepted.` : `${name} was asked for a new ${CARD_TITLES[p.kind]}.`);
    start(() => router.refresh());
  }

  return (
    <section aria-labelledby="cards-h" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="cards-h" className="text-lg font-semibold">
          {toCheck ? "Check the ID cards" : "ID cards"}
        </h2>
        <p className="text-sm text-text-muted">{accepted} of 3 accepted</p>
      </div>
      {toCheck === 0 && waiting.length > 0 && (
        <InlineAlert tone="info" title={`Waiting for ${name}`}>
          Still to come from the phone: {waiting.join(", ")}.
        </InlineAlert>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        {CARD_KINDS.map((kind, i) => {
          const slot = slots[kind];
          const st = states[i];
          const p = slot.current;
          const badge = STATE_BADGE[st];
          return (
            <article key={kind} className={`flex flex-col rounded-xl border bg-surface p-3 ${st === "to_check" ? "border-amber-300" : "border-border"}`}>
              <header className="mb-2 flex items-center justify-between gap-2">
                <h3 className="font-medium">{CARD_TITLES[kind]}</h3>
                <Badge tone={badge.tone}>{badge.label}</Badge>
              </header>
              {p ? (
                <PhotoZoom id={p.id} title={`${CARD_TITLES[kind]} of ${name}`} className="aspect-[1.58] w-full" />
              ) : (
                <div className="flex aspect-[1.58] w-full items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-sm text-text-muted">
                  {slot.lastAsked ? `Asked again: “${slot.lastAsked.reason}”. Waiting for a new photo.` : "Not sent yet"}
                </div>
              )}
              {p && <p className="mt-2 text-xs text-text-muted">Sent {formatDateTime(p.created_at)}</p>}

              {p && st === "to_check" && (
                <div className="mt-3 flex gap-2">
                  <Button className="flex-1" disabled={busy !== null} onClick={() => review(p, "accepted")}>
                    {busy === p.id ? "Saving…" : "Accept"}
                  </Button>
                  <Button variant="secondary" className="flex-1" disabled={busy !== null} onClick={() => review(p, "ask_again")}>
                    Ask again
                  </Button>
                </div>
              )}
              {p && st === "accepted" && (
                <p className="mt-1 text-xs text-text-muted">
                  Accepted {formatDate(p.reviewed_at)}
                  {p.reviewer ? ` by ${p.reviewer}` : ""}
                </p>
              )}

              {p && (
                <details className="details-animated mt-3 text-sm">
                  <summary className="cursor-pointer text-text-muted hover:text-text">Text read from the card</summary>
                  <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 font-sans text-xs">
                    {p.ocr_text?.trim() || "No text was read from this photo."}
                  </pre>
                </details>
              )}
              {slot.earlier.length > 0 && (
                <details className="details-animated mt-2 text-sm">
                  <summary className="cursor-pointer text-text-muted hover:text-text">Earlier photos ({slot.earlier.length})</summary>
                  <ul className="mt-2 space-y-2">
                    {slot.earlier.map((e) => (
                      <li key={e.id} className="flex items-start gap-2">
                        <a href={photoUrl("id_photo", e.id)} target="_blank" rel="noreferrer" className="block h-12 w-20 shrink-0 overflow-hidden rounded bg-slate-100">
                          {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed links */}
                          <img src={photoUrl("id_photo", e.id)} alt={`Earlier ${CARD_TITLES[kind]}`} className="h-full w-full object-cover" loading="lazy" />
                        </a>
                        <span className="text-xs text-text-muted">
                          {formatDate(e.created_at)}
                          {e.decision === "ask_again" ? ` · asked again: “${e.reason}”` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
