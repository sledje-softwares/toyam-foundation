import { notFound } from "next/navigation";
import { z } from "zod";
import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatPhone } from "@/lib/format";
import { loadAgreementDetail } from "@/lib/fe-agreement/load";
import { cardSlots, currentStep, STATUS_INFO, type CardKind } from "@/lib/fe-agreement/status";
import { prefillFromOcr, detailsFromRow } from "@/lib/fe-agreement/prefill";
import { Badge, ErrorState, PageHeader } from "@/components/ui";
import { Stepper } from "@/components/fe-agreement/stepper";
import { CardsStep } from "@/components/fe-agreement/cards-step";
import { DetailsStep } from "@/components/fe-agreement/details-step";
import { AgreementStep } from "@/components/fe-agreement/agreement-step";
import { SignedStep } from "@/components/fe-agreement/signed-step";
import { DoneStep } from "@/components/fe-agreement/done-step";
import { FilesPanel } from "@/components/fe-agreement/files-panel";

export const metadata = { title: "FE agreement" };

// D85: one field executive's joining papers, one step at a time (docs/22 "Screens → Web"). Admin + orchestrator.
export default async function FieldAgreementPage({
  params,
  searchParams,
}: {
  params: Promise<{ userId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireRole(["admin", "orchestrator"]);
  const { userId } = await params;
  if (!z.guid().safeParse(userId).success) notFound();
  const sp = await searchParams;
  const supabase = await createClient();
  const d = await loadAgreementDetail(supabase, userId.toLowerCase());
  const crumbs = [{ label: "FE agreements", href: "/field-agreements" }];
  if (d === "error") {
    return (
      <>
        <PageHeader title="Field executive" breadcrumbs={crumbs} />
        <ErrorState what="This field executive's papers" />
      </>
    );
  }
  if (!d) notFound();

  const slots = cardSlots(d.photos);
  const editDetails = sp.edit === "details" && d.status !== "active" && d.status !== "signed_review";
  const step = currentStep({ status: d.status, hasDetails: !!d.details, editDetails });
  const info = STATUS_INFO[d.status];
  const live = d.agreements.filter((a) => !a.withdrawn_at);
  const released = live.find((a) => a.released_at) ?? null;
  const pending = live.find((a) => !a.released_at) ?? null;
  const nextVersion = (d.agreements[0]?.version ?? 0) + 1;
  const accepted = Object.fromEntries(
    (Object.keys(slots) as CardKind[]).map((k) => [k, slots[k].current?.decision === "accepted" ? slots[k].current : null]),
  ) as Record<CardKind, (typeof d.photos)[number] | null>;
  const cardRefs = (Object.keys(accepted) as CardKind[]).flatMap((k) => (accepted[k] ? [{ id: accepted[k]!.id, kind: k }] : []));
  const ocr = Object.fromEntries((Object.keys(accepted) as CardKind[]).map((k) => [k, accepted[k]?.ocr_text ?? null]));

  const signedCopy = d.copies.find((c) => c.review_decision === "accepted") ?? null;
  const signedAgreement = signedCopy ? d.agreements.find((a) => a.id === signedCopy.agreement_id) ?? null : null;
  const agreementFor = (id: string) => d.agreements.find((a) => a.id === id) ?? null;
  const underReview = d.copies.find((c) => c.finished_at && !c.review_decision && agreementFor(c.agreement_id) && !agreementFor(c.agreement_id)!.withdrawn_at) ?? null;
  const lastAskedCopy = released ? d.copies.find((c) => c.agreement_id === released.id && c.review_decision === "ask_again") ?? null : null;

  return (
    <div className="max-w-6xl">
      <PageHeader
        title={d.person.full_name}
        breadcrumbs={[...crumbs, { label: d.person.full_name }]}
        badges={
          <>
            <Badge tone={info.tone}>{info.label}</Badge>
            {!d.person.is_active && <Badge>Inactive</Badge>}
          </>
        }
        description={[d.person.phone ? formatPhone(d.person.phone) : null, d.person.region].filter(Boolean).join(" · ") || undefined}
      />
      <Stepper current={step} />

      <div className="mt-6">
        {step === "cards" && <CardsStep userId={d.person.id} name={d.person.full_name} slots={slots} />}
        {step === "details" && (
          <DetailsStep
            userId={d.person.id}
            prefilled={prefillFromOcr(ocr)}
            current={d.details ? detailsFromRow(d.details) : null}
            cards={cardRefs}
            editing={editDetails}
          />
        )}
        {step === "agreement" && d.details && (
          <AgreementStep
            userId={d.person.id}
            name={d.person.full_name}
            mobile={d.person.phone ? formatPhone(d.person.phone) : null}
            details={d.details}
            template={d.template}
            nextVersion={nextVersion}
            pending={pending ? { id: pending.id, version: pending.version, page_count: pending.page_count, page_code: pending.page_code, created_at: pending.created_at } : null}
            cards={(Object.keys(accepted) as CardKind[]).flatMap((k) => {
              const p = accepted[k];
              return p ? [{ id: p.id, kind: k, sha256: p.sha256, mime: p.mime, ocr_text: p.ocr_text, ocr_blocks: p.ocr_blocks, ocr_source_width: p.ocr_source_width }] : [];
            })}
          />
        )}
        {step === "signed" && released && (
          <SignedStep
            userId={d.person.id}
            name={d.person.full_name}
            agreement={released}
            copy={underReview && underReview.agreement_id === released.id ? underReview : null}
            lastAsked={lastAskedCopy ? { reason: lastAskedCopy.reason, reviewed_at: lastAskedCopy.reviewed_at } : null}
            panPhotoId={accepted.pan?.id ?? slots.pan.current?.id ?? null}
          />
        )}
        {step === "signed" && !released && <ErrorState what="The released agreement" />}
        {step === "done" && (
          <DoneStep
            name={d.person.full_name}
            signedAt={signedCopy?.reviewed_at ?? null}
            agreement={signedAgreement ? { id: signedAgreement.id, version: signedAgreement.version } : null}
            copyId={signedCopy?.id ?? null}
          />
        )}
      </div>

      <FilesPanel photos={d.photos} agreements={d.agreements} copies={d.copies} />
      {d.details && step !== "details" && (
        <p className="mt-4 text-xs text-text-muted">
          Details confirmed {formatDate(d.details.created_at)}
          {d.details.confirmed_by_name ? ` by ${d.details.confirmed_by_name}` : ""}.
        </p>
      )}
    </div>
  );
}
