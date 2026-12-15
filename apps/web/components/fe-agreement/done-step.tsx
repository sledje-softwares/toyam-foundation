import { formatDate } from "@/lib/format";
import { buttonClass } from "@/components/ui";

/** Signed: nothing left to do; the two documents the firm keeps, one click each. */
export function DoneStep({
  name,
  signedAt,
  agreement,
  copyId,
}: {
  name: string;
  signedAt: string | null;
  agreement: { id: string; version: number } | null;
  copyId: string | null;
}) {
  return (
    <section aria-labelledby="done-h" className="rounded-xl border border-green-200 bg-success-soft p-4 sm:p-5">
      <h2 id="done-h" className="text-lg font-semibold text-success">
        Agreement signed{signedAt ? ` on ${formatDate(signedAt)}` : ""}
      </h2>
      <p className="mt-1 text-sm text-text">{name} can take field tasks without the warning.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {copyId && (
          <a href={`/files/people/signed_copy/${copyId}?download=1`} className={buttonClass("primary")}>
            Download signed copy
          </a>
        )}
        {agreement && (
          <a href={`/files/people/agreement/${agreement.id}?download=1`} className={buttonClass("secondary")}>
            Download agreement v{agreement.version}
          </a>
        )}
      </div>
    </section>
  );
}
