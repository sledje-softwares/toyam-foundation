"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { reviewCopyAction } from "@/app/(app)/field-agreements/actions";
import { checkCode, CODE_CHECK_TEXT } from "@/lib/fe-agreement/code";
import { copyReviewState, SOURCE_LABELS } from "@/lib/fe-agreement/status";
import type { AgreementRow, CopyRow } from "@/lib/fe-agreement/load";
import { formatDate, formatDateTime } from "@/lib/format";
import { Badge, Button, buttonClass, InlineAlert, toast, useConfirm } from "@/components/ui";
import { PhotoZoom } from "./photo-zoom";
import { UploadSigned } from "./upload-signed";
import { PdfPageFrame, usePdfBlob } from "./use-pdf-blob";


/**
 * Step 4. Waiting: when the agreement went out, the last "ask again" reason, and Upload signed copy for paper handed in
 * at the office. Reviewing: "Is every page there and signed?" Generated page k beside signed page k, the code read
 * from each page photo (advice only), the PAN card's signature as reference; then Accept or Ask again.
 */
export function SignedStep({
  userId,
  name,
  agreement,
  copy,
  lastAsked,
  panPhotoId,
}: {
  userId: string;
  name: string;
  agreement: AgreementRow;
  copy: CopyRow | null;
  lastAsked: { reason: string | null; reviewed_at: string | null } | null;
  panPhotoId: string | null;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const first = name.split(" ")[0];
  const generated = usePdfBlob(copy ? `/files/people/agreement/${agreement.id}` : null);
  const scanned = usePdfBlob(copy && copy.source !== "page_photos" && copy.r2_key ? `/files/people/signed_copy/${copy.id}` : null);

  if (!copy) {
    return (
      <section aria-labelledby="wait-h" className="space-y-4">
        <h2 id="wait-h" className="text-lg font-semibold">
          Waiting for {first}&rsquo;s signed copy
        </h2>
        {lastAsked && (
          <InlineAlert tone="warning" title={`You asked for it again${lastAsked.reviewed_at ? ` on ${formatDate(lastAsked.reviewed_at)}` : ""}`}>
            “{lastAsked.reason}”
          </InlineAlert>
        )}
        <div className="rounded-xl border border-border bg-surface p-4 sm:p-5">
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-text-muted">Sent to {first}</dt>
              <dd className="font-medium">{formatDateTime(agreement.released_at)}</dd>
            </div>
            <div>
              <dt className="text-xs text-text-muted">Agreement</dt>
              <dd className="font-medium">
                Version {agreement.version} · {agreement.page_count} pages
              </dd>
            </div>
            <div>
              <dt className="text-xs text-text-muted">Page code</dt>
              <dd className="font-mono text-[13px]">{agreement.page_code}</dd>
            </div>
          </dl>
          <p className="mt-3 text-sm text-text-muted">
            {first} prints all {agreement.page_count} pages, signs at the bottom of every page and sends photos of the pages or a scan from the app.
          </p>
        </div>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <Link href={`/field-agreements/${userId}?edit=details`} className="text-sm text-primary underline hover:no-underline">
            Correct the details and make a new version
          </Link>
          <div className="flex flex-wrap items-start gap-2">
            <a href={`/files/people/agreement/${agreement.id}?download=1`} className={buttonClass("ghost")}>
              Download agreement
            </a>
            <UploadSigned userId={userId} agreementId={agreement.id} />
          </div>
        </div>
        <p className="text-xs text-text-muted">Upload a signed copy only when {first} handed in the paper at the office.</p>
      </section>
    );
  }

  const state = copyReviewState(copy, copy.job);
  const photos = copy.source === "page_photos";
  const sent = photos ? copy.pages.length : null;
  const rows = Math.max(agreement.page_count, sent ?? 0);
  const pageBy = new Map(copy.pages.map((p) => [p.page_no, p]));

  async function decide(decision: "accepted" | "ask_again") {
    let reason: string | undefined;
    if (decision === "ask_again") {
      const r = await confirm({
        title: "Ask for the signed copy again?",
        body: `${name} is told why and sends it again. This copy is kept.`,
        confirmLabel: "Ask again",
        tone: "warning",
        reason: { label: "What is wrong?", hint: "For example: page 3 not signed, page 5 missing, photo of page 2 blurred.", minLength: 3, maxLength: 300 },
      });
      if (r === null) return;
      reason = r;
    } else if (
      !(await confirm({
        title: `Accept ${first}’s signed agreement?`,
        body: `Every page is there and signed. ${name} becomes “Agreement signed”.`,
        confirmLabel: "Accept",
      }))
    ) {
      return;
    }
    setBusy(true);
    const res = await reviewCopyAction({ userId, copyId: copy!.id, decision, reason });
    setBusy(false);
    if (!res.ok) return toast(res.error, "error");
    toast(decision === "accepted" ? `${name}’s agreement is signed.` : `${name} was asked to send it again.`);
    router.refresh();
  }

  return (
    <section aria-labelledby="rev-h" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="rev-h" className="text-lg font-semibold">
          Check the signed copy
        </h2>
        <p className="text-sm text-text-muted">
          {SOURCE_LABELS[copy.source]} · received {formatDateTime(copy.finished_at)}
        </p>
      </div>

      {sent !== null && sent !== agreement.page_count && (
        <InlineAlert tone="warning" title={`${sent} of ${agreement.page_count} pages sent`}>
          The agreement has {agreement.page_count} pages. Ask again if a page is missing.
        </InlineAlert>
      )}
      {state === "compiling" && (
        <InlineAlert tone="info" title="Not ready yet">
          The page photos are being joined into one PDF (about a minute). You can look at the pages now; Accept is possible once it is ready.
        </InlineAlert>
      )}
      {state === "compile_failed" && (
        <InlineAlert tone="danger" title="The pages could not be joined into one PDF">
          {copy.job?.error ?? "The job failed."} Ask {first} to send the pages again.
        </InlineAlert>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <ol className="space-y-4">
          {Array.from({ length: rows }, (_, i) => i + 1).map((k) => {
            const p = pageBy.get(k);
            const check = photos ? checkCode(p?.code_read, agreement.page_code) : null;
            return (
              <li key={k} className="rounded-xl border border-border bg-surface p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">
                    Page {k} of {agreement.page_count}
                  </h3>
                  {check && p && <Badge tone={check === "match" ? "success" : check === "different" ? "danger" : "neutral"}>{CODE_CHECK_TEXT[check]}</Badge>}
                  {photos && !p && <Badge tone="danger">Not sent</Badge>}
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <figure>
                    <figcaption className="mb-1 text-xs text-text-muted">As generated{k > agreement.page_count ? " (no such page)" : ""}</figcaption>
                    {k <= agreement.page_count ? (
                      <PdfPageFrame blob={generated} page={k} title={`Generated page ${k}`} className="aspect-[0.707] w-full" />
                    ) : (
                      <div className="aspect-[0.707] w-full rounded-lg border border-dashed border-slate-300" />
                    )}
                  </figure>
                  <figure>
                    <figcaption className="mb-1 text-xs text-text-muted">As signed</figcaption>
                    {photos ? (
                      p ? (
                        <PhotoZoom kind="signed_page" id={p.id} title={`Signed page ${k}`} className="aspect-[0.707] w-full" />
                      ) : (
                        <div className="flex aspect-[0.707] w-full items-center justify-center rounded-lg border border-dashed border-red-300 text-sm text-danger">Page {k} was not sent</div>
                      )
                    ) : (
                      <PdfPageFrame blob={scanned} page={k} title={`Signed page ${k}`} className="aspect-[0.707] w-full" />
                    )}
                  </figure>
                </div>
                {check && p && check !== "match" && <p className="mt-2 text-xs text-text-muted">Expected code {agreement.page_code}. The phone reads small print poorly; compare the footer yourself.</p>}
              </li>
            );
          })}
        </ol>

        <aside className="space-y-3 lg:sticky lg:top-4 lg:self-start">
          {panPhotoId && (
            <figure className="rounded-xl border border-border bg-surface p-3">
              <figcaption className="mb-2 text-sm font-medium">Signature on the PAN card</figcaption>
              <PhotoZoom id={panPhotoId} title="PAN card" crop="bottom" className="aspect-[2.4] w-full" />
              <p className="mt-2 text-xs text-text-muted">Compare it with the signature on every page.</p>
            </figure>
          )}
          <div className="rounded-xl border border-border bg-surface p-3">
            <p className="text-xs text-text-muted">Expected code on every page</p>
            <p className="font-mono text-[13px]">{agreement.page_code}</p>
            {copy.r2_key && (
              <a href={`/files/people/signed_copy/${copy.id}?download=1`} className="mt-2 inline-block text-sm text-primary underline hover:no-underline">
                Download the signed copy
              </a>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <Button disabled={busy || state !== "accept_ready"} onClick={() => void decide("accepted")}>
              Accept signed copy
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => void decide("ask_again")}>
              Ask again
            </Button>
          </div>
        </aside>
      </div>
    </section>
  );
}
