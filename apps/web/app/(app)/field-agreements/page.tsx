import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatRelativeDay } from "@/lib/format";
import { loadAgreementList } from "@/lib/fe-agreement/load";
import { groupRows, STATUS_INFO } from "@/lib/fe-agreement/status";
import { Badge, EmptyState, ErrorState, PageHeader } from "@/components/ui";

export const metadata = { title: "FE agreements" };

// D85: the reviewer's question here is "whose papers need me?" — their own work first, then what waits for the FE,
// then the signed ones. Admin + orchestrator only (office employees see the status badge where tasks are assigned).
export default async function FieldAgreementsPage() {
  await requireRole(["admin", "orchestrator"]);
  const supabase = await createClient();
  const rows = await loadAgreementList(supabase);
  if (rows === "error") {
    return (
      <>
        <PageHeader title="Field executive agreements" />
        <ErrorState what="Field executive agreements" />
      </>
    );
  }
  const groups = groupRows(rows);
  const now = new Date();

  return (
    <div className="max-w-3xl">
      <PageHeader title="Field executive agreements" description="ID cards and the joining agreement of every field executive." />
      {groups.length === 0 ? (
        <EmptyState title="No field executives yet" description="An admin adds field executives in Users; they appear here once added." />
      ) : (
        <div className="space-y-8">
          {groups.map((g) => (
            <section key={g.group} aria-labelledby={`grp-${g.group}`}>
              <h2 id={`grp-${g.group}`} className="mb-2 flex items-baseline gap-2 text-sm font-semibold text-text">
                {g.title}
                <span className="font-normal text-text-muted">{g.rows.length}</span>
              </h2>
              <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
                {g.rows.map((r) => {
                  const info = STATUS_INFO[r.status];
                  return (
                    <li key={r.user_id}>
                      <Link
                        href={`/field-agreements/${r.user_id}`}
                        className="flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{r.full_name}</span>
                          <span className="block text-xs text-text-muted">
                            {g.group === "signed" ? "Signed" : "Since"} {formatRelativeDay(r.updated_at, now)}
                          </span>
                        </span>
                        <Badge tone={info.tone}>{info.label}</Badge>
                        <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M6 3.5L10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
