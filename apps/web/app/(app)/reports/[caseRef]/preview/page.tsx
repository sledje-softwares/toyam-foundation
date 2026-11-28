import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { InlineAlert, PageHeader } from "@/components/ui";
import { ReportPreview } from "@/components/reports/report-preview";

export const metadata = { title: "Report preview" };

const CASE_REF = /^[A-Za-z0-9_\-/]{3,40}$/;

/**
 * PDF preview of the report as it would be generated now (nothing is stored). The page only finds the case (RLS); the
 * PDF is built in the browser by ReportPreview from prepare_report_preview with the user's own session (the same
 * access rules as generating, in any case status), so read-only viewers of a locked case can still look at it.
 */
export default async function ReportPreviewPage({ params }: { params: Promise<{ caseRef: string }> }) {
  await requireRole(STAFF_ROLES);
  const { caseRef: raw } = await params;
  let caseRef = raw;
  try {
    caseRef = decodeURIComponent(raw);
  } catch {
    notFound();
  }
  if (!CASE_REF.test(caseRef)) notFound();

  const supabase = await createClient();
  const { data: c, error } = await supabase.from("cases").select("id, case_ref, template_id").eq("case_ref", caseRef).maybeSingle();
  if (error) {
    return (
      <InlineAlert tone="danger" title="The preview could not be loaded">
        Try again in a moment.
      </InlineAlert>
    );
  }
  if (!c) notFound();

  const href = `/reports/${encodeURIComponent(c.case_ref)}`;
  // Section titles and field keys, so each warning can link to the section that fixes it.
  const [secRes, fieldRes] = c.template_id
    ? await Promise.all([
        supabase.from("case_template_sections").select("id, key, title, position").eq("template_id", c.template_id).order("position"),
        supabase.from("case_template_fields").select("section_id, key").eq("template_id", c.template_id),
      ])
    : [null, null];
  const sections = (secRes?.data ?? []).map((s) => ({
    key: s.key,
    title: s.title,
    fields: (fieldRes?.data ?? []).filter((f) => f.section_id === s.id).map((f) => ({ key: f.key })),
  }));
  return (
    <>
      <PageHeader
        title={`Preview · ${c.case_ref}`}
        breadcrumbs={[{ label: "Reports", href: "/reports" }, { label: c.case_ref, href }, { label: "Preview" }]}
        actions={
          <Link href={href} className="text-sm text-primary underline hover:no-underline">
            Back to the report
          </Link>
        }
      />
      <ReportPreview caseId={c.id} caseRef={c.case_ref} workspaceHref={href} sections={sections} />
    </>
  );
}
