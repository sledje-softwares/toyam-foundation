import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { ButtonLink, EmptyState, ErrorState, PageHeader } from "@/components/ui";
import { dayClock, locationRow, parseSosRows, sourceLabel, stateText } from "@/lib/sos";

export const metadata = { title: "SOS" };

const PAGE = 20;

// D90: every SOS an FE raised, newest first. Visible to all staff (docs/26-sos.md decision 7). The list shows the
// latest locations the server returns per SOS (up to 6), newest first, each with a Maps link.
export default async function SosPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole(STAFF_ROLES);
  const raw = (await searchParams).before;
  const beforeParam = typeof raw === "string" && !Number.isNaN(Date.parse(raw)) ? raw : null;
  const supabase = await createClient();
  const { data, error } = await (supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc("sos_history", { p_limit: PAGE + 1, p_before: beforeParam });
  if (error) return <ErrorState what="SOS history" />;

  const all = parseSosRows(data);
  const rows = all.slice(0, PAGE);
  const last = rows[rows.length - 1];
  const nextBefore = all.length > PAGE && last?.receivedAt ? last.receivedAt : null;
  const now = new Date();

  return (
    <>
      <PageHeader title="SOS" description="Emergency alerts raised by field operators. Open ones ring on every office page and phone until an orchestrator acknowledges." />
      {rows.length === 0 ? (
        <EmptyState title={beforeParam ? "No older SOS" : "No SOS so far"} description="An SOS raised from a field phone appears here and rings in the office." />
      ) : (
        <ul className="space-y-3">
          {rows.map((s) => {
            const open = s.acknowledgedAt === null;
            return (
              <li key={s.id} className={`rounded-2xl border bg-surface p-4 ${open ? "border-red-300" : "border-border"}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold">{s.feName}</p>
                    <p className="text-sm text-text-muted">
                      Raised {dayClock(s.raisedAt, now)}
                      {sourceLabel(s.source) && ` · ${sourceLabel(s.source)}`}
                    </p>
                  </div>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${open ? "bg-danger text-white" : "bg-success-soft text-success"}`}>
                    {stateText(s, now)}
                  </span>
                </div>
                {s.ackNote && <p className="mt-2 text-sm">Note: {s.ackNote}</p>}
                <details className="mt-3">
                  <summary className="min-h-9 cursor-pointer text-sm font-medium text-blue-700">
                    {s.locations.length === 0 ? "No locations" : `${s.locations.length} location${s.locations.length === 1 ? "" : "s"}`}
                  </summary>
                  {s.locations.length > 0 && (
                    <ul className="mt-2 divide-y divide-border rounded border border-border text-sm">
                      {s.locations.map((l, i) => {
                        const r = locationRow(l, i === 0, now);
                        return (
                          <li key={r.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                            <span className="min-w-0 flex-1">
                              {dayClock(l.recordedAt, now)}
                              {[r.label, r.accuracy, r.battery].filter(Boolean).map((t) => ` · ${t}`)}
                              {r.fake && <span className="ml-2 rounded bg-warning-soft px-1.5 py-0.5 text-xs font-medium text-warning">Fake location</span>}
                            </span>
                            <a href={r.mapsUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 underline">
                              Open in Maps<span className="sr-only"> (new tab)</span>
                            </a>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </details>
              </li>
            );
          })}
        </ul>
      )}
      <nav aria-label="Pagination" className="mt-4 flex gap-2">
        {beforeParam && (
          <ButtonLink variant="secondary" href="/sos">
            Newest
          </ButtonLink>
        )}
        {nextBefore && (
          <ButtonLink variant="secondary" href={`/sos?before=${encodeURIComponent(nextBefore)}`}>
            Older
          </ButtonLink>
        )}
      </nav>
    </>
  );
}
