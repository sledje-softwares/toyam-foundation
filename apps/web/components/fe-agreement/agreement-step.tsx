"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Box } from "@shared/report/aadhaar.ts";
import { agreementUploadAction, cardLinksAction, createAndReleaseAction, releaseAction } from "@/app/(app)/field-agreements/actions";
import { agreementValues, type StoredTemplate } from "@/lib/fe-agreement/code";
import { DETAIL_LABELS } from "@/lib/fe-agreement/prefill";
import { CARD_TITLES, type CardKind } from "@/lib/fe-agreement/status";
import type { BuildCard, BuildResult, BuildStep, MaskNeeded } from "@/lib/fe-agreement/build";
import { formatDateTime, formatDmy } from "@/lib/format";
import { Button, buttonClass, InlineAlert, toast, useConfirm } from "@/components/ui";
import { MaskEditor } from "./mask-editor";
import { PdfPageFrame, usePdfBlob } from "./use-pdf-blob";

type Details = {
  id: string;
  full_name: string;
  father_or_spouse_name: string | null;
  address: string;
  dob: string;
  pan_no: string;
  aadhaar_last4: string;
  start_date: string | null;
};

type Ready = Extract<BuildResult, { ok: true }> & { url: string };
type State =
  | { s: "idle" }
  | { s: "working"; step: BuildStep | "upload" | "release" }
  | { s: "mask"; needed: MaskNeeded[]; index: number; drawn: Partial<Record<CardKind, Box[]>> }
  | { s: "ready"; r: Ready }
  | { s: "error"; message: string };

const STEP_TEXT: Record<BuildStep | "upload" | "release", string> = {
  photos: "Opening the card photos…",
  masking: "Covering the Aadhaar number…",
  pdf: "Writing the PDF…",
  upload: "Storing the PDF…",
  release: "Sending it to the field executive…",
};

const istToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

/**
 * Step 3: "Is the agreement right? Send it." The confirmed details are shown once more; Generate builds the PDF in this
 * browser (masked annexure), shows it, and only Release stores it and tells the FE. If the automatic masking finds no
 * number, the reviewer draws the box first.
 */
export function AgreementStep({
  userId,
  name,
  mobile,
  details,
  template,
  nextVersion,
  pending,
  cards,
}: {
  userId: string;
  name: string;
  mobile: string | null;
  details: Details;
  template: { key: string; version: number; stored: StoredTemplate } | null;
  nextVersion: number;
  pending: { id: string; version: number; page_count: number; page_code: string; created_at: string } | null;
  cards: BuildCard[];
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [state, setState] = useState<State>({ s: "idle" });
  const manual = useRef<Partial<Record<CardKind, Box[]>>>({});
  const urls = useRef<string[]>([]);
  const pendingPdf = usePdfBlob(pending ? `/files/people/agreement/${pending.id}` : null);

  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  const keepUrl = (u: string) => {
    urls.current.push(u);
    return u;
  };

  async function generate(askBoxes: CardKind[] = []) {
    if (!template) return;
    setState({ s: "working", step: "photos" });
    const links = await cardLinksAction({ userId, photoIds: cards.map((c) => c.id) });
    if (!links.ok) {
      setState({ s: "error", message: links.error });
      return;
    }
    try {
      const { buildAgreement } = await import("@/lib/fe-agreement/build");
      const r = await buildAgreement({
        userId,
        version: nextVersion,
        template,
        values: agreementValues({ details, mobile, agreementDate: istToday() }),
        cards,
        links: links.links,
        manualBoxes: manual.current,
        askBoxes,
        now: new Date(),
        onStep: (step) => setState({ s: "working", step }),
      });
      if (r.ok) {
        setState({ s: "ready", r: { ...r, url: keepUrl(URL.createObjectURL(new Blob([r.pdf as Uint8Array<ArrayBuffer>], { type: "application/pdf" }))) } });
      } else if (r.kind === "mask") {
        r.needed.forEach((n) => keepUrl(n.url));
        setState({ s: "mask", needed: r.needed, index: 0, drawn: { ...manual.current } });
      } else setState({ s: "error", message: r.message });
    } catch {
      setState({ s: "error", message: "The agreement could not be made in this browser. Reload the page and try again." });
    }
  }

  async function release(r: Ready) {
    if (!template) return;
    const ok = await confirm({
      title: `Send the agreement to ${name}?`,
      body: `${name} can then download it, print all ${r.pageCount} pages, sign every page and send it back. An earlier unsigned version is withdrawn.`,
      confirmLabel: "Release",
    });
    if (!ok) return;
    setState({ s: "working", step: "upload" });
    const up = await agreementUploadAction({ userId, sha256: r.sha256, size: r.size });
    if (!up.ok) {
      setState({ s: "error", message: up.error });
      return;
    }
    const { putFile } = await import("@/lib/fe-agreement/build");
    if (!(await putFile(up.url, up.headers, r.pdf))) {
      setState({ s: "error", message: "The PDF could not be stored. Check the connection and try again." });
      return;
    }
    setState({ s: "working", step: "release" });
    const res = await createAndReleaseAction({
      userId,
      detailsId: details.id,
      templateKey: template.key,
      templateVersion: template.version,
      pageCount: r.pageCount,
      pageCode: r.pageCode,
      sha256: r.sha256,
      size: r.size,
      expectedVersion: nextVersion,
    });
    if (!res.ok) {
      setState({ s: "error", message: res.error });
      return;
    }
    toast(res.released ? `Agreement sent to ${name}.` : "The agreement is stored but was not sent. Send it from this page.", res.released ? "success" : "warning");
    router.refresh();
  }

  async function releasePending() {
    if (!pending) return;
    setState({ s: "working", step: "release" });
    const res = await releaseAction({ userId, agreementId: pending.id });
    if (!res.ok) {
      setState({ s: "error", message: res.error });
      return;
    }
    toast(`Agreement sent to ${name}.`);
    router.refresh();
  }

  const summary = (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {(
        [
          ["full_name", details.full_name],
          ["father_or_spouse_name", details.father_or_spouse_name || "—"],
          ["dob", formatDmy(details.dob)],
          ["pan_no", details.pan_no],
          ["aadhaar_last4", `XXXX XXXX ${details.aadhaar_last4}`],
          ["start_date", details.start_date ? formatDmy(details.start_date) : "—"],
        ] as const
      ).map(([k, val]) => (
        <div key={k}>
          <dt className="text-xs text-text-muted">{k === "aadhaar_last4" ? "Aadhaar" : DETAIL_LABELS[k]}</dt>
          <dd className="font-medium">{val}</dd>
        </div>
      ))}
      <div className="sm:col-span-2">
        <dt className="text-xs text-text-muted">{DETAIL_LABELS.address}</dt>
        <dd className="whitespace-pre-line font-medium">{details.address}</dd>
      </div>
    </dl>
  );

  if (!template) {
    return (
      <InlineAlert tone="danger" title="The agreement template is not loaded">
        An admin loads it on this server with <code>npm run agreements:load -w services/intake</code>.
      </InlineAlert>
    );
  }

  const working = state.s === "working";
  return (
    <section aria-labelledby="agr-h" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="agr-h" className="text-lg font-semibold">
          {pending && state.s !== "ready" ? `Agreement v${pending.version} is made but not sent` : "Make the agreement"}
        </h2>
        <Link href={`/field-agreements/${userId}?edit=details`} className="text-sm text-primary underline hover:no-underline">
          Correct the details
        </Link>
      </div>

      {state.s !== "ready" && state.s !== "mask" && <div className="rounded-xl border border-border bg-surface p-4 sm:p-5">{summary}</div>}

      {template.stored.draft && state.s !== "mask" && (
        <InlineAlert tone="warning" title="Placeholder text">
          The agreement wording is a DRAFT until the firm sends its own text. Every page says so.
        </InlineAlert>
      )}

      {state.s === "error" && <InlineAlert tone="danger" title="Not done">{state.message}</InlineAlert>}

      {state.s === "mask" && (
        <MaskEditor
          key={state.needed[state.index].kind}
          title={CARD_TITLES[state.needed[state.index].kind]}
          url={state.needed[state.index].url}
          reason={state.needed[state.index].reason}
          initial={state.drawn[state.needed[state.index].kind] ?? []}
          onCancel={() => setState({ s: "idle" })}
          onDone={(boxes) => {
            const kind = state.needed[state.index].kind;
            manual.current = { ...manual.current, [kind]: boxes };
            if (state.index + 1 < state.needed.length) setState({ ...state, index: state.index + 1 });
            else void generate();
          }}
        />
      )}

      {pending && state.s !== "ready" && !working && (
        <div className="space-y-2">
          <p className="text-sm text-text-muted">
            Made {formatDateTime(pending.created_at)} · {pending.page_count} pages · code <span className="font-mono">{pending.page_code}</span>
          </p>
          <PdfPageFrame blob={pendingPdf} title={`Agreement version ${pending.version}`} className="h-[60vh] w-full" />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2" aria-live="polite">
        {working && <p className="mr-auto text-sm text-text-muted">{STEP_TEXT[state.step]}</p>}
        {state.s === "ready" && (
          <>
            {cards.some((c) => c.kind !== "pan") && (
              <Button variant="ghost" onClick={() => void generate(cards.filter((c) => c.kind !== "pan").map((c) => c.kind))}>
                Cover more on the Aadhaar
              </Button>
            )}
            <a href={state.r.url} download={`agreement-v${nextVersion}.pdf`} className={buttonClass("secondary")}>
              Download
            </a>
            <Button onClick={() => void release(state.r)}>Release to {name.split(" ")[0]}</Button>
          </>
        )}
        {state.s !== "ready" && state.s !== "mask" && (
          <>
            {pending && !working && <Button variant="secondary" onClick={() => void generate()}>Make a new version</Button>}
            {pending && !working ? (
              <Button onClick={() => void releasePending()}>Release to {name.split(" ")[0]}</Button>
            ) : (
              <Button disabled={working} onClick={() => void generate()}>
                {working ? "Working…" : state.s === "error" ? "Try again" : "Generate agreement"}
              </Button>
            )}
          </>
        )}
      </div>

      {state.s === "ready" && (
        <div className="space-y-3">
          <p className="text-sm text-text-muted">
            Version {nextVersion} · {state.r.pageCount} pages · code <span className="font-mono">{state.r.pageCode}</span>. Check every page, the
            covered Aadhaar number in the annexure included.
          </p>
          {state.r.warnings.length > 0 && (
            <InlineAlert tone="warning" title="Check these">
              <ul className="list-disc pl-5">
                {state.r.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </InlineAlert>
          )}
          <iframe title="The agreement as it will be sent" src={state.r.url} className="h-[75vh] w-full rounded-xl border border-border bg-white" />
        </div>
      )}
    </section>
  );
}
