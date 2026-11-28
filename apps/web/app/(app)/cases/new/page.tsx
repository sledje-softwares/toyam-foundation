import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import type { SearchParams } from "@/lib/list-params";
import { canChooseOwner, initialSelection } from "@/lib/new-case";
import { EmptyState, ErrorState, PageHeader } from "@/components/ui";
import { loadInsurerTemplates, loadOwnerOptions, loadTemplateFields } from "./load";
import { NewCaseForm } from "./new-case-form";

export const metadata = { title: "New case" };

function one(v: string | string[] | undefined): string {
  return ((Array.isArray(v) ? v[0] : v) ?? "").trim();
}

/**
 * Create a case without an email (D49), on one page: insurer, then its template (picked automatically when it has
 * only one in use), then the template's intake fields, owner and note. `?insurer=` / `?template=` preselect.
 */
export default async function NewCasePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const me = await requireRole(STAFF_ROLES);
  const sp = await searchParams;
  const supabase = await createClient();
  const crumbs = [{ label: "Cases", href: "/cases" }, { label: "New case" }];

  const insurers = await loadInsurerTemplates(supabase);
  if (!insurers) return <ErrorState what="The templates" />;
  if (!insurers.length) {
    return (
      <>
        <PageHeader title="New case" breadcrumbs={crumbs} />
        <EmptyState title="No templates in use" description="An admin loads and puts in use a template for each insurer and claim type." />
      </>
    );
  }

  const chooseOwner = canChooseOwner(me.role);
  const [fields, owners] = await Promise.all([
    loadTemplateFields(
      supabase,
      insurers.flatMap((i) => i.templates.map((t) => t.id)),
    ),
    chooseOwner ? loadOwnerOptions(supabase, new Date()) : Promise.resolve(null),
  ]);
  if (!fields) return <ErrorState what="The template fields" />;
  if (chooseOwner && !owners) return <ErrorState what="The staff list" />;

  const initial = initialSelection(insurers, { insurerId: one(sp.insurer), templateId: one(sp.template) });

  return (
    <>
      <PageHeader title="New case" breadcrumbs={crumbs} />
      <p className="mb-5 max-w-3xl text-sm text-text-muted">
        For a case that did not arrive by email. Cases from insurer emails are created automatically or in Intake review.
      </p>
      <NewCaseForm insurers={insurers} fields={fields} owners={owners} initial={initial} cancelHref="/cases" />
    </>
  );
}
