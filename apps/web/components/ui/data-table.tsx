import Link from "next/link";
import { buildHref, nextSort, type ListParams, type SearchParams } from "@/lib/list-params";
import { RovingRows } from "./roving";

export type Column<Row> = {
  key: string;
  header: string;
  /** Renders the cell. Default: String(row[key]). */
  cell?: (row: Row) => React.ReactNode;
  /** Sort by this column (key must be in the page's ListConfig.sortable). */
  sortable?: boolean;
  align?: "left" | "right";
  /** Tailwind width class, e.g. "w-32". */
  width?: string;
  /**
   * Phone card view (below md). Default: a labelled value in a two-column grid.
   * "badge": next to the card title, unlabelled (statuses, due chips). "wide": a full-width row (subjects, actions).
   * "hide": left out of the card.
   */
  mobile?: "badge" | "wide" | "hide";
};

/**
 * Server-rendered table. Below md each row becomes a card (first column as the title, the rest as label: value),
 * with the sortable columns offered as links above the cards. Sorting is by links (so it survives reload and the back button).
 * The first column's cell is rendered as a link to rowHref(row) when rowHref is given.
 */
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  rowHref,
  basePath,
  searchParams,
  list,
  caption,
  empty,
}: {
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  rowHref?: (row: Row) => string;
  basePath: string;
  searchParams: SearchParams;
  /** Result of parseListParams (current sort). */
  list: Pick<ListParams, "sort" | "dir">;
  /** Accessible name of the table (visually hidden). */
  caption: string;
  /** Shown instead of the table when rows is empty. */
  empty?: React.ReactNode;
}) {
  if (rows.length === 0 && empty) return <>{empty}</>;
  const cell = (row: Row, c: Column<Row>) => (c.cell ? c.cell(row) : String((row as Record<string, unknown>)[c.key] ?? "—"));
  const [first, ...rest] = columns;
  const sortable = columns.filter((c) => c.sortable);
  return (
    <>
      {/* Phones: cards. */}
      <div className="md:hidden">
        {sortable.length > 0 && (
          <nav aria-label={`Sort ${caption}`} className="mb-2 flex flex-wrap items-center gap-x-1 gap-y-1 text-sm">
            <span className="text-text-muted">Sort:</span>
            {sortable.map((c) => {
              const active = list.sort === c.key;
              const n = nextSort(list, c.key);
              return (
                <Link
                  key={c.key}
                  href={buildHref(basePath, searchParams, { sort: n.sort, dir: n.dir })}
                  aria-current={active ? "true" : undefined}
                  className={`inline-flex min-h-8 items-center gap-1 rounded-full border px-3 text-[13px] transition-colors ${
                    active ? "border-primary/40 bg-primary-soft font-medium text-primary" : "border-slate-200 bg-surface text-text hover:border-slate-300"
                  }`}
                >
                  {c.header}
                  {active && (
                    <span role="img" aria-label={list.dir === "asc" ? "ascending" : "descending"}>
                      {list.dir === "asc" ? <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3"><path d="M6 3l3.5 5h-7z" fill="currentColor" /></svg> : <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3"><path d="M6 9L2.5 4h7z" fill="currentColor" /></svg>}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
        )}
        <RovingRows>
        <ul aria-label={caption} className="space-y-2">
          {rows.map((row) => (
            <li key={rowKey(row)} data-roving-item={rowHref ? "" : undefined} className="relative rounded-xl border border-slate-200/90 bg-surface p-3.5 shadow-[0_1px_2px_rgb(15_23_42/0.04)] transition-colors hover:border-slate-300 [&_a:not([data-roving-target])]:relative [&_a:not([data-roving-target])]:z-10 [&_button]:relative [&_button]:z-10">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {first && (
                  <p className="mr-auto min-w-0 break-words text-sm font-semibold">
                    {rowHref ? (
                      // The link covers the card (after:inset-0), so the whole card is the tap target.
                      <Link href={rowHref(row)} data-roving-target className="text-primary after:absolute after:inset-0 after:rounded-xl hover:underline">
                        {cell(row, first)}
                      </Link>
                    ) : (
                      cell(row, first)
                    )}
                  </p>
                )}
                {rest
                  .filter((c) => c.mobile === "badge")
                  .map((c) => (
                    <span key={c.key} className="text-sm">
                      {cell(row, c)}
                    </span>
                  ))}
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                {rest
                  .filter((c) => c.mobile !== "hide" && c.mobile !== "badge")
                  .map((c) => (
                    <div key={c.key} className={`min-w-0 ${c.mobile === "wide" ? "col-span-2" : ""}`}>
                      {c.header && <dt className="text-xs text-text-muted">{c.header}</dt>}
                      <dd className="break-words">{cell(row, c)}</dd>
                    </div>
                  ))}
              </dl>
            </li>
          ))}
        </ul>
        </RovingRows>
      </div>
      {/* Tablets and up: the table. */}
      <RovingRows className="dash-card hidden overflow-x-auto md:block">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead className="sticky top-0 border-b border-slate-200 bg-slate-50/90 text-left text-[11px] uppercase tracking-[0.06em] text-slate-500 backdrop-blur">
            <tr>
              {columns.map((c) => {
                const active = c.sortable && list.sort === c.key;
                const ariaSort = c.sortable ? (active ? (list.dir === "asc" ? "ascending" : "descending") : "none") : undefined;
                const n = nextSort(list, c.key);
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={ariaSort}
                    className={`px-4 py-2.5 font-semibold first:pl-5 last:pr-5 ${c.align === "right" ? "text-right" : ""} ${c.width ?? ""}`}
                  >
                    {c.sortable ? (
                      <Link
                        href={buildHref(basePath, searchParams, { sort: n.sort, dir: n.dir })}
                        className={`group/sort inline-flex min-h-8 items-center gap-1 uppercase transition-colors hover:text-text ${active ? "text-text" : ""}`}
                      >
                        {c.header}
                        <span className={active ? "text-primary" : "text-slate-300 opacity-0 group-hover/sort:opacity-100"}>
                          {active && list.dir === "desc" ? <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3"><path d="M6 9L2.5 4h7z" fill="currentColor" /></svg> : <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3"><path d="M6 3l3.5 5h-7z" fill="currentColor" /></svg>}
                        </span>
                      </Link>
                    ) : (
                      c.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={rowKey(row)} data-roving-item={rowHref ? "" : undefined} className="border-t border-slate-100 transition-colors first:border-t-0 hover:bg-slate-50/80">
                {columns.map((c, i) => {
                  const content = cell(row, c);
                  return (
                    <td key={c.key} className={`h-12 px-4 py-2.5 align-middle first:pl-5 last:pr-5 ${c.align === "right" ? "text-right" : ""}`}>
                      {i === 0 && rowHref ? (
                        <Link href={rowHref(row)} data-roving-target className="font-medium text-primary hover:underline">
                          {content}
                        </Link>
                      ) : (
                        content
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </RovingRows>
    </>
  );
}
