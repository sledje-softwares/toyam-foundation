import { notFound } from "next/navigation";
import { ACCOUNTS_ROLES, requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { loadOpenCases } from "@/lib/accounts/load";
import { ErrorState, PageHeader } from "@/components/ui";
import { ReceiptForm } from "@/components/accounts/receipt-form";

export const metadata = { title: "Record insurer payment" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * D93 "Which cases does this transfer pay?": the transfer (UTR, date, credited, TDS, proof) and the insurer's open
 * cases oldest first, filled from the oldest until the money runs out; what is left stays "on account".
 * `?receipt=<id>` splits the on-account remainder of an earlier transfer instead.
 */
export default async function NewReceiptPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole(ACCOUNTS_ROLES);
  const sp = await searchParams;
  const supabase = await createClient();
  const receiptId = one(sp.receipt);

  if (receiptId) {
    if (!UUID.test(receiptId)) notFound();
    const { data: r, error } = await supabase.from("v_insurer_receipts").select("*").eq("id", receiptId).maybeSingle();
    if (error) return <ErrorState what="This transfer" />;
    if (!r || r.voided) notFound();
    const cases = await loadOpenCases(supabase, r.insurer_id);
    if (cases === "error") return <ErrorState what="The insurer's cases" />;
    return (
      <div>
        <PageHeader
          title="Split to cases"
          breadcrumbs={[{ label: "Accounts", href: "/accounts" }, { label: r.insurer_name, href: `/accounts/insurers/${r.insurer_id}#receipts` }, { label: "Split to cases" }]}
        />
        <ReceiptForm
          insurers={[{ id: r.insurer_id, name: r.insurer_name }]}
          insurer={{ id: r.insurer_id, name: r.insurer_name }}
          cases={cases}
          existing={{ id: r.id, received_on: r.received_on, amount_paise: r.amount_paise, tds_paise: r.tds_paise, method: r.method, transaction_ref: r.transaction_ref, unallocated_paise: r.unallocated_paise ?? 0 }}
        />
      </div>
    );
  }

  const { data: insurers, error } = await supabase.from("insurers").select("id, name").order("name");
  if (error) return <ErrorState what="Insurers" />;
  const insurerId = one(sp.insurer);
  const insurer = insurerId ? (insurers.find((i) => i.id === insurerId) ?? null) : insurers.length === 1 ? insurers[0] : null;
  const cases = insurer ? await loadOpenCases(supabase, insurer.id) : [];
  if (cases === "error") return <ErrorState what="The insurer's cases" />;
  return (
    <div>
      <PageHeader title="Record insurer payment" breadcrumbs={[{ label: "Accounts", href: "/accounts" }, { label: "Record insurer payment" }]} />
      <ReceiptForm key={insurer?.id ?? "none"} insurers={insurers} insurer={insurer} cases={cases} />
    </div>
  );
}
