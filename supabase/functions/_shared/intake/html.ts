// Tolerant HTML helpers for email bodies (Outlook / Gmail / insurer systems).
// No DOM: emails are small and table markup is regular enough for this.
//
// SEC-IN-3: everything here is a single left-to-right scan (`walk`), linear in the input. The earlier
// regexes (`<[^>]+>`, `<style…[\s\S]*?</style>`, `<!--[\s\S]*?-->`, `<tr[^>]*>`) restarted at every "<"
// and took seconds on 100 KB of unclosed tags. Inputs are also capped (MAX_HTML) before conversion.

/** Longest HTML body converted (code units). Longer bodies are cut first; a cut tag is just text. */
export const MAX_HTML = 1_000_000;

const NAMED: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—',
  rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', bull: '•', hellip: '…', rupee: '₹', middot: '·',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z][a-z0-9]{0,31});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      // no NUL and no lone surrogates from numeric references (Postgres refuses both)
      return Number.isFinite(code) && code > 0 && code < 0x110000 && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** Elements whose content is never text. */
const RAW_TEXT = new Set(['style', 'script', 'head', 'title', 'xml']);
const TAG_NAME = /^<(\/?)([a-z][a-z0-9:]*)/i;

interface Tag { name: string; close: boolean }

/**
 * Linear scan: calls `text` for text runs and `tag` for each tag. Comments and the content of
 * style / script / head / title / xml are dropped. A "<" with no later ">" is text.
 * Each search that fails is remembered, so no position is scanned more than a few times.
 */
function walk(html: string, text: (s: string) => void, tag: (t: Tag) => void): void {
  const n = html.length;
  let i = 0;
  let gt = -1;                      // next ">" at or after the current "<" (cached)
  let commentsClosed = true;        // false once a "<!--" had no "-->" after it
  const unclosed = new Set<string>();
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { text(html.slice(i)); return; }
    if (lt > i) text(html.slice(i, lt));
    if (commentsClosed && html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end >= 0) { i = end + 3; continue; }
      commentsClosed = false;       // treated as an ordinary tag from now on
    }
    if (gt <= lt) gt = html.indexOf('>', lt + 1);
    if (gt < 0) { text(html.slice(lt)); return; }   // no ">" anywhere after: the rest is text
    if (gt === lt + 1) { text('<'); i = lt + 1; continue; }   // "<>" is not a tag
    const m = TAG_NAME.exec(html.slice(lt, Math.min(gt, lt + 64)));
    i = gt + 1;
    if (!m) { tag({ name: '', close: false }); continue; }
    const name = m[2].toLowerCase();
    const close = m[1] === '/';
    if (!close && RAW_TEXT.has(name) && !unclosed.has(name)) {
      const re = new RegExp(`</${name}\\s*>`, 'gi');
      re.lastIndex = i;
      const end = re.exec(html);
      if (end) { i = end.index + end[0].length; continue; }
      unclosed.add(name);           // no closing tag: just drop the tag itself, as before
    }
    tag({ name, close });
  }
}

const BLOCK_END = /^(p|div|tr|li|h[1-6]|table|blockquote|ul|ol)$/;
const INVISIBLE_CELL = /[ ​‌‍﻿]/g;
const INVISIBLE_TEXT = /[ ​﻿]/g;

function tidyCell(raw: string): string {
  return decodeEntities(raw).replace(INVISIBLE_CELL, ' ').replace(/\s+/g, ' ').trim();
}

/** Collapse whitespace inside one table cell / inline fragment. */
export function cellText(fragment: string): string {
  const out: string[] = [];
  walk(fragment.length > MAX_HTML ? fragment.slice(0, MAX_HTML) : fragment, (s) => out.push(s), (t) => {
    if ((t.name === 'br' && !t.close) || (t.close && /^(p|div|li)$/.test(t.name))) out.push(' ');
  });
  return tidyCell(out.join(''));
}

/** Readable plain text, keeping line structure (rows -> lines, cells -> tabs). */
export function htmlToText(html: string): string {
  const out: string[] = [];
  walk(html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html, (s) => out.push(s), (t) => {
    if (t.name === 'br' && !t.close) out.push('\n');
    else if (t.close && BLOCK_END.test(t.name)) out.push('\n');
    else if (!t.close && (t.name === 'td' || t.name === 'th')) out.push('\t');
    else if (!t.close && t.name === 'li') out.push('\n• ');
  });
  return decodeEntities(out.join(''))
    .replace(INVISIBLE_TEXT, ' ')
    .split('\n')
    .map((l) => l.replace(/[ \f\v]+/g, ' ').replace(/\t[ ]+/g, '\t').replace(/[ ]+\t/g, '\t').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Innermost table rows as arrays of cell texts. Empty cells are kept so that
 * "label | value | label | value" positions stay aligned. Rows of layout tables that
 * contain nested tables are skipped (their inner rows are returned instead).
 */
export function htmlRows(html: string): string[][] {
  const rows: string[][] = [];
  let row: string[][] | null = null;    // cells of the open row, each a list of raw pieces
  let cell: string[] | null = null;
  walk(html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html, (s) => { cell?.push(s); }, (t) => {
    if (t.name === 'tr') {
      if (!t.close) { row = []; cell = null; return; }   // a nested <tr> drops the outer row
      if (row) {
        const cells = row.map((c) => tidyCell(c.join('')));
        if (cells.length > 0 && cells.some((c) => c !== '')) rows.push(cells);
      }
      row = null; cell = null;
      return;
    }
    if (t.name === 'td' || t.name === 'th') {
      if (t.close) cell = null;
      else if (row) { cell = []; row.push(cell); }
      return;
    }
    if (cell && ((t.name === 'br' && !t.close) || (t.close && /^(p|div|li)$/.test(t.name)))) cell.push(' ');
  });
  return rows;
}

/** Fallback for text/plain bodies: cells separated by tabs or 2+ spaces. */
export function textRows(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .map((l) => l.split(/\t+| {2,}/).map((c) => c.trim()).filter((c) => c !== ''))
    .filter((r) => r.length > 0);
}
