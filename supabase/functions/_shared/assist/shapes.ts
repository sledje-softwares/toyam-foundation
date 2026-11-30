// Text shapes (docs/17 "Template attributes", docs/13 "Splitting"): model prose is reshaped so the report writers
// print it correctly. The writers split lists at lines starting with `1.` `1)` `•` `-` `*` (else one item per line),
// statements at a line `---`. Pure, no npm imports.
import { stripControls, tidyLines } from './text.ts';

export type TextShape = 'paragraphs' | 'ordered_list' | 'bullet_list' | 'lines' | 'sections' | 'merged_cell';
export const TEXT_SHAPES: readonly TextShape[] = ['paragraphs', 'ordered_list', 'bullet_list', 'lines', 'sections', 'merged_cell'];
export const isTextShape = (v: unknown): v is TextShape => typeof v === 'string' && (TEXT_SHAPES as readonly string[]).includes(v);

const MARKER = /^\s*(?:\d{1,3}[.)]|[•\-*‣◦·])\s+/;
const SEPARATOR = /^\s*(?:-{3,}|—{1,}|_{3,}|\*{3,}|={3,})\s*$/;
const HEADING = /^\s{0,3}#{1,6}\s+/;
const HTML_TAG = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/g;

/** `E3` / `[E3, E17]` / `(E3)` handles (the draft's evidence references) removed from prose. */
export function stripHandles(s: string): string {
  return s
    .replace(/\s*[[(]\s*(?:refs?:?\s*)?E\d{1,4}(?:\s*[,;/&]\s*E\d{1,4})*\s*[\])]/gi, '')
    .replace(/(^|[\s,;])E\d{1,4}(?=[\s.,;:)]|$)/g, '$1')
    .replace(/[ \t]+([.,;:])/g, '$1');
}

/** Removes `**` markup (bold) when the field does not print it. */
export function stripMarkup(s: string): string {
  return s.replace(/\*\*/g, '');
}

interface Item {
  lines: string[];
}

/** Items of a list text: marker lines start an item; without any marker, paragraphs (or lines) are the items. */
function listItems(text: string): Item[] {
  const lines = text.split('\n');
  const hasMarkers = lines.some((l) => MARKER.test(l));
  const items: Item[] = [];
  if (hasMarkers) {
    for (const l of lines) {
      if (MARKER.test(l)) items.push({ lines: [l.replace(MARKER, '').trim()] });
      else if (items.length) items[items.length - 1].lines.push(l.trim());
      else if (l.trim()) items.push({ lines: [l.trim()] });
    }
  } else {
    const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    const src = paras.length > 1 ? paras : lines.map((l) => l.trim()).filter(Boolean);
    for (const p of src) items.push({ lines: p.split('\n').map((l) => l.trim()) });
  }
  // trim blank lines at item ends; keep at most one blank line inside an item
  return items
    .map((it) => {
      const out: string[] = [];
      for (const l of it.lines) {
        if (!l && (!out.length || !out[out.length - 1])) continue;
        out.push(l);
      }
      while (out.length && !out[out.length - 1]) out.pop();
      return { lines: out };
    })
    .filter((it) => it.lines.length > 0);
}

/** A continuation line must not look like a new item to the writer's splitter. */
const safeContinuation = (l: string) => (MARKER.test(l) ? l.replace(MARKER, (m) => m.trim().replace(/[.)]$/, '') + ' ') : l);

function shapeOrdered(text: string): string {
  return listItems(text)
    .map((it, i) => [`${i + 1}. ${it.lines[0]}`, ...it.lines.slice(1).map(safeContinuation)].join('\n'))
    .join('\n');
}

function shapeBullets(text: string): string {
  return listItems(text)
    .map((it) => it.lines.filter(Boolean).join(' '))
    .filter(Boolean)
    .join('\n');
}

function shapeLines(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(MARKER, '').trim())
    .filter(Boolean)
    .join('\n');
}

function shapeSections(text: string): string {
  const blocks: string[][] = [[]];
  for (const l of text.split('\n')) {
    if (SEPARATOR.test(l)) blocks.push([]);
    else blocks[blocks.length - 1].push(l);
  }
  return blocks
    .map((b) => b.join('\n').replace(/\n{3,}/g, '\n\n').trim())
    .filter(Boolean)
    .join('\n---\n');
}

function shapeParagraphs(text: string): string {
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Model prose → the field's shape: controls removed, HTML tags and headings dropped, `**` kept only with markup,
 * handles removed (`handles`), spacing tidied, list markers / separators made what the writers split on.
 */
export function reshapeText(raw: string, shape: TextShape, markup: boolean, opts: { handles?: boolean } = {}): string {
  let s = stripControls(raw).replace(HTML_TAG, '');
  if (opts.handles) s = stripHandles(s);
  if (!markup) s = stripMarkup(s);
  s = tidyLines(s)
    .split('\n')
    .map((l) => l.replace(HEADING, ''))
    .join('\n')
    .trim();
  switch (shape) {
    case 'ordered_list': return shapeOrdered(s);
    case 'bullet_list': return shapeBullets(s);
    case 'lines': return shapeLines(s);
    case 'sections': return shapeSections(s);
    case 'merged_cell': return shapeLines(s);
    default: return shapeParagraphs(s);
  }
}

/** One-line description of a shape for prompts. */
export const SHAPE_RULES: Record<TextShape, string> = {
  paragraphs: 'paragraphs: plain paragraphs separated by one blank line; no headings, no list markers.',
  ordered_list: 'ordered_list: a numbered list "1." "2." …, one item per number; continuation lines of an item are not numbered; a blank line separates paragraphs inside an item.',
  bullet_list: 'bullet_list: one item per line, no markers, no blank lines.',
  lines: 'lines: one entry per line (e.g. one document per line), no markers, no blank lines.',
  sections: 'sections: one block per person or topic, blocks separated by a line containing only ---; the first line of a block is the name and relation, the following lines the account.',
  merged_cell: 'merged_cell: a few short lines for a table cell; no headings, no blank lines.',
};
