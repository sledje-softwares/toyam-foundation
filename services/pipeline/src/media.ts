// Image and PDF helpers shared by the container (Node) and the edge function (Deno, D76): no npm or node: imports
// here. The heavy libraries are loaded by the caller: media-node.ts (sharp, pdfjs-dist, @napi-rs/canvas) for the
// container, npm: specifiers in supabase/functions/pipeline-run for the edge function (pdf.js only; no resizer,
// no renderer).
import type { OcrBlock } from './types.ts';

export interface ResizedImage { bytes: Uint8Array; width: number; height: number }

/** Shrinks an image to a JPEG with the given long edge. Metadata (EXIF, GPS) is dropped. */
export interface ImageResizer {
  toJpeg(bytes: Uint8Array, longEdge: number): Promise<ResizedImage>;
}

export interface PdfPageText {
  page_no: number;
  text: string;
  blocks: OcrBlock[];
}

export interface PdfTools {
  /** Text layer of the first `maxPages` pages (empty text for pages without one). */
  textPages(bytes: Uint8Array, maxPages: number): Promise<{ pages: PdfPageText[]; pageCount: number }>;
  /** First page rendered to JPEG (for scanned PDFs, which have no text to label from). Null when no renderer. */
  renderFirstPage(bytes: Uint8Array, longEdge: number): Promise<ResizedImage | null>;
  /** false: renderFirstPage always answers null (edge function, D76); the label stage then does not download a
   *  PDF it cannot send. Absent = may render. */
  canRender?: boolean;
  version: string;
}

/** Image types the resizer and the providers accept. */
export const RESIZABLE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/tiff', 'image/avif']);

/** Group pdf.js text items into lines and blocks in top-left page coordinates (points at scale 1). */
const MAX_PAGE_BLOCKS = 5000;
const MAX_PAGE_CHARS = 200_000;
const MAX_BLOCK_CHARS = 2000;

/** No NUL / other C0 controls, no lone surrogates, bounded: evidence_ocr (jsonb / text) rejects the rest (SEC-IN-4). */
function cleanPdfText(s: string): string {
  const t = s.length > MAX_BLOCK_CHARS ? s.slice(0, MAX_BLOCK_CHARS) : s;
  return t.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

export function textItemsToPage(items: Array<{ str: string; transform: number[]; width: number; height: number; hasEOL?: boolean }>,
                                pageHeight: number, pageNo: number): PdfPageText {
  const blocks: OcrBlock[] = [];
  const lines: string[] = [];
  let current: string[] = [];
  let line = 1;
  let lastY: number | null = null;
  let chars = 0;
  for (const it of items) {
    if (blocks.length >= MAX_PAGE_BLOCKS || chars >= MAX_PAGE_CHARS) break;
    const str = cleanPdfText(it.str ?? '');
    const h = Math.abs(it.height || it.transform[3] || 0);
    const y = pageHeight - it.transform[5] - h;
    if (lastY !== null && Math.abs(y - lastY) > Math.max(h, 1) / 2 && current.length) {
      lines.push(current.join(' '));
      current = [];
      line++;
    }
    lastY = y;
    if (str.trim() !== '') {
      chars += str.length;
      blocks.push({ text: str.trim(), bbox: [round(it.transform[4]), round(y), round(it.width), round(h)], conf: 1, line });
      current.push(str.trim());
    }
    if (it.hasEOL && current.length) {
      lines.push(current.join(' '));
      current = [];
      line++;
      lastY = null;
    }
  }
  if (current.length) lines.push(current.join(' '));
  return { page_no: pageNo, text: lines.join('\n'), blocks };
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * pdf.js behind loaders, so the same code runs in Node (bare specifier, media-node.ts) and in the Deno edge function
 * (npm: specifier). Without `loadCanvas` (Deno) no page is rendered: renderFirstPage answers null.
 */
export interface PdfLoaders {
  loadPdfjs: () => Promise<any>;
  loadCanvas?: () => Promise<any>;
}

export function createPdfTools(loaders: PdfLoaders): PdfTools {
  let pdfjs: Promise<any> | null = null;
  const load = () => (pdfjs ??= loaders.loadPdfjs());
  const open = async (bytes: Uint8Array) => {
    const lib = await load();
    // version known once pdf.js is loaded (lazily: an edge isolate that never sees a PDF never loads it)
    tools.version = `pdfjs-dist ${lib.version ?? ''}`.trim();
    // pdf.js may transfer the buffer: give it a copy so the caller's bytes stay usable
    return lib.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0, useSystemFonts: false });
  };
  const tools: PdfTools = {
    version: 'pdfjs-dist',
    canRender: !!loaders.loadCanvas,
    async textPages(bytes, maxPages) {
      const task = await open(bytes);
      try {
        const doc = await task.promise;
        const pages: PdfPageText[] = [];
        for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
          const page = await doc.getPage(p);
          const vp = page.getViewport({ scale: 1 });
          const tc = await page.getTextContent();
          pages.push(textItemsToPage(tc.items.filter((i: any) => typeof i.str === 'string'), vp.height, p));
          page.cleanup();
        }
        return { pages, pageCount: doc.numPages };
      } finally {
        await task.destroy();
      }
    },
    async renderFirstPage(bytes, longEdge) {
      if (!loaders.loadCanvas) return null;
      let canvasMod: any;
      try {
        canvasMod = await loaders.loadCanvas();
      } catch {
        return null;
      }
      const task = await open(bytes);
      try {
        const doc = await task.promise;
        const page = await doc.getPage(1);
        const base = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: longEdge / Math.max(base.width, base.height) });
        const canvas = canvasMod.createCanvas(Math.max(1, Math.ceil(vp.width)), Math.max(1, Math.ceil(vp.height)));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
        return { bytes: new Uint8Array(canvas.toBuffer('image/jpeg', 80)), width: canvas.width, height: canvas.height };
      } finally {
        await task.destroy();
      }
    },
  };
  return tools;
}

export function isPdf(mime: string | null): boolean {
  return (mime ?? '').toLowerCase() === 'application/pdf';
}
