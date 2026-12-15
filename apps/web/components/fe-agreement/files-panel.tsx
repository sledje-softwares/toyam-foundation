import type { AgreementRow, CopyRow, PhotoRow } from "@/lib/fe-agreement/load";
import { CARD_TITLES, SOURCE_LABELS } from "@/lib/fe-agreement/status";
import { formatDateTime } from "@/lib/format";

const dl = (kind: string, id: string) => `/files/people/${kind}/${id}?download=1`;
const link = "text-primary underline hover:no-underline";

function decisionText(d: string | null, reason: string | null): string {
  if (d === "accepted") return "accepted";
  if (d === "ask_again") return `asked again: “${reason ?? ""}”`;
  return "not checked";
}

/** Every file of this FE, every version, one download each (kept for the firm's records; nothing is ever deleted). */
export function FilesPanel({ photos, agreements, copies }: { photos: PhotoRow[]; agreements: AgreementRow[]; copies: CopyRow[] }) {
  const total = photos.length + agreements.length + copies.length + copies.reduce((n, c) => n + c.pages.length, 0);
  if (total === 0) return null;
  return (
    <details className="details-animated mt-10 rounded-xl border border-border bg-surface">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium">All files ({total})</summary>
      <div className="grid gap-6 border-t border-border px-4 py-4 text-sm md:grid-cols-3">
        <section>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">ID cards</h3>
          <ul className="space-y-1.5">
            {photos.map((p) => (
              <li key={p.id}>
                <a href={dl("id_photo", p.id)} className={link}>
                  {CARD_TITLES[p.kind]}
                </a>
                <span className="block text-xs text-text-muted">
                  {formatDateTime(p.created_at)} · {decisionText(p.decision, p.reason)}
                </span>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">Agreements</h3>
          <ul className="space-y-1.5">
            {agreements.map((a) => (
              <li key={a.id}>
                <a href={dl("agreement", a.id)} className={link}>
                  Version {a.version}
                </a>
                <span className="block text-xs text-text-muted">
                  {formatDateTime(a.created_at)} · {a.page_count} pages ·{" "}
                  {a.withdrawn_at ? `withdrawn (${a.withdraw_reason})` : a.released_at ? "sent" : "not sent"}
                </span>
              </li>
            ))}
            {agreements.length === 0 && <li className="text-text-muted">None yet</li>}
          </ul>
        </section>
        <section>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">Signed copies</h3>
          <ul className="space-y-2">
            {copies.map((c) => (
              <li key={c.id}>
                {c.r2_key ? (
                  <a href={dl("signed_copy", c.id)} className={link}>
                    Signed copy, {formatDateTime(c.created_at)}
                  </a>
                ) : (
                  <span>Signed copy, {formatDateTime(c.created_at)} (PDF not made yet)</span>
                )}
                <span className="block text-xs text-text-muted">
                  {SOURCE_LABELS[c.source]} · {c.review_decision ? decisionText(c.review_decision, c.reason) : c.finished_at ? "waiting to be checked" : "still being sent"}
                </span>
                {c.pages.length > 0 && (
                  <span className="mt-1 flex flex-wrap gap-x-2 text-xs">
                    {c.pages.map((p) => (
                      <a key={p.id} href={dl("signed_page", p.id)} className={link}>
                        p{p.page_no}
                      </a>
                    ))}
                  </span>
                )}
              </li>
            ))}
            {copies.length === 0 && <li className="text-text-muted">None yet</li>}
          </ul>
        </section>
      </div>
    </details>
  );
}
