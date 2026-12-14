// D85 page mode of the camera (pure, tested): the FE photographs the N printed, signed pages in order.
//   "Page k of N" above the shutter; tap a thumbnail to retake that page (it is replaced in place, so the pages never
//   have a gap: finish_fe_signed_copy refuses pages 1..n with a hole); Send when N pages are taken, fewer after a
//   confirm ("You took 5 of 6 pages. Send anyway?").

/** finish_fe_signed_copy / fe_signed_pages: page_no 1..60. */
export const MAX_PAGES = 60;

export type PageEntry<F> =
  | { key: string; status: 'preparing' }
  | { key: string; status: 'ready'; file: F }
  | { key: string; status: 'error'; message: string };

export interface PageMode<F> {
  /** pages of the agreement (N) */
  total: number;
  /** taken pages in page order (index 0 = page 1) */
  pages: PageEntry<F>[];
  /** index of the page the shutter takes next: pages.length = a new page; less = retaking that page */
  current: number;
}

export function startPages<F>(total: number): PageMode<F> {
  const n = Number.isInteger(total) && total > 0 ? Math.min(total, MAX_PAGES) : 1;
  return { total: n, pages: [], current: 0 };
}

/** The shutter can take a photo: a retake, or a new page while fewer than N are taken. */
export const canShoot = <F>(m: PageMode<F>): boolean => m.current < m.pages.length || m.pages.length < m.total;

/**
 * Shutter pressed: the new entry (preparing) goes into the current slot. A retake replaces that page and returns the
 * old entry (its file is deleted by the caller); then the shutter moves on to the next new page.
 */
export function shoot<F>(m: PageMode<F>, key: string): { mode: PageMode<F>; replaced: PageEntry<F> | null } {
  if (!canShoot(m)) return { mode: m, replaced: null };
  const entry: PageEntry<F> = { key, status: 'preparing' };
  if (m.current < m.pages.length) {
    const pages = [...m.pages];
    const replaced = pages[m.current]!;
    pages[m.current] = entry;
    return { mode: { ...m, pages, current: pages.length }, replaced };
  }
  const pages = [...m.pages, entry];
  return { mode: { ...m, pages, current: pages.length }, replaced: null };
}

/** The photo of entry `key` is ready (or failed). Unknown keys (replaced meanwhile) are ignored: the caller drops the file. */
export function settle<F>(m: PageMode<F>, key: string, result: { file: F } | { message: string }): { mode: PageMode<F>; kept: boolean } {
  const i = m.pages.findIndex((p) => p.key === key);
  if (i < 0) return { mode: m, kept: false };
  const pages = [...m.pages];
  pages[i] = 'file' in result ? { key, status: 'ready', file: result.file } : { key, status: 'error', message: result.message };
  return { mode: { ...m, pages }, kept: 'file' in result };
}

/** Tap a thumbnail: the next shot retakes that page. Tapping it again (or the current page) goes back to new pages. */
export function retake<F>(m: PageMode<F>, index: number): PageMode<F> {
  if (index < 0 || index >= m.pages.length) return m;
  return { ...m, current: m.current === index ? m.pages.length : index };
}

/** Remove the last page (only the last: removing one in the middle would leave a gap). Returns the removed entry. */
export function dropLast<F>(m: PageMode<F>): { mode: PageMode<F>; removed: PageEntry<F> | null } {
  const removed = m.pages[m.pages.length - 1] ?? null;
  if (!removed) return { mode: m, removed: null };
  const pages = m.pages.slice(0, -1);
  return { mode: { ...m, pages, current: pages.length }, removed };
}

/** Text above the shutter. */
export function shutterLabel<F>(m: PageMode<F>): string {
  if (m.current < m.pages.length) return `Retake page ${m.current + 1} of ${m.total}`;
  if (m.pages.length < m.total) return `Page ${m.pages.length + 1} of ${m.total}`;
  return m.total === 1 ? 'Page taken' : `All ${m.total} pages taken`;
}

export type SendCheck<F> =
  | { kind: 'none' }
  /** a page is still being saved */
  | { kind: 'wait' }
  /** a page could not be saved: retake it first */
  | { kind: 'retake'; page: number; message: string }
  | { kind: 'ready'; files: F[] }
  | { kind: 'confirm'; files: F[]; title: string; body: string; confirmLabel: string };

export function sendCheck<F>(m: PageMode<F>): SendCheck<F> {
  if (m.pages.length === 0) return { kind: 'none' };
  const bad = m.pages.findIndex((p) => p.status === 'error');
  if (bad >= 0) {
    const e = m.pages[bad] as { message: string };
    return { kind: 'retake', page: bad + 1, message: `Page ${bad + 1} was not saved. Retake it. ${e.message}`.trim() };
  }
  if (m.pages.some((p) => p.status === 'preparing')) return { kind: 'wait' };
  const files = m.pages.map((p) => (p as { file: F }).file);
  if (files.length >= m.total) return { kind: 'ready', files };
  return {
    kind: 'confirm', files,
    title: `You took ${files.length} of ${m.total} pages. Send anyway?`,
    body: 'The office checks every page. Missing pages may be asked for again.',
    confirmLabel: 'Send anyway',
  };
}

/** Label of the camera's Send button. */
export function sendLabel<F>(m: PageMode<F>): string {
  const n = m.pages.length;
  return n === 0 ? 'Send' : `Send ${n} ${n === 1 ? 'page' : 'pages'}`;
}
