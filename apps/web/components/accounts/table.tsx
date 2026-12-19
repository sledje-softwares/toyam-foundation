import Link from "next/link";

/**
 * Quiet money tables for the accounts pages: a card with an optional header row, tabular numbers right-aligned.
 * `hideSm` columns drop out below sm so a phone keeps the name and the one figure that matters.
 */
export function Card({ id, title, aside, children, className = "" }: { id?: string; title: React.ReactNode; aside?: React.ReactNode; children: React.ReactNode; className?: string }) {
  const hid = id ? `${id}-h` : undefined;
  return (
    <section id={id} aria-labelledby={hid} className={`dash-card scroll-mt-20 overflow-hidden ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 pb-2 pt-4 sm:px-5">
        <h2 id={hid} className="text-base font-semibold">
          {title}
        </h2>
        {aside && <div className="flex flex-wrap items-center gap-2 text-sm text-text-muted">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

export type Col = { label: string; right?: boolean; hideSm?: boolean; className?: string };

const hide = (c: Col) => (c.hideSm ? "max-sm:hidden" : "");

export function Table({ cols, caption, children, foot }: { cols: Col[]; caption: string; children: React.ReactNode; foot?: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-y border-slate-100 bg-slate-50/80 text-[11px] uppercase tracking-[0.06em] text-slate-500">
          <tr>
            {cols.map((c, i) => (
              <th
                key={c.label}
                scope="col"
                className={`whitespace-nowrap py-2 font-semibold ${c.right ? "text-right" : "text-left"} ${i === 0 ? "pl-4 sm:pl-5" : "pl-3"} ${i === cols.length - 1 ? "pr-4 sm:pr-5" : "pr-1"} ${hide(c)} ${c.className ?? ""}`}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
        {foot && <tfoot className="border-t border-slate-200">{foot}</tfoot>}
      </table>
    </div>
  );
}

/** A cell; first / last get the card's side padding. */
export function Td({ col, first, last, children, className = "" }: { col?: Col; first?: boolean; last?: boolean; children?: React.ReactNode; className?: string }) {
  return (
    <td className={`py-2.5 align-middle ${col?.right ? "text-right" : ""} ${first ? "pl-4 sm:pl-5" : "pl-3"} ${last ? "pr-4 sm:pr-5" : "pr-1"} ${col ? hide(col) : ""} ${className}`}>
      {children}
    </td>
  );
}

/** The row's main link; the whole row is the click target. */
export function RowLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="font-medium text-text after:absolute after:inset-0 hover:text-primary focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary">
      {children}
    </Link>
  );
}

export const ROW = "relative transition-colors hover:bg-slate-50";
