// D83 compiled PDF: the page plan and the A4 builder. Pure (no node: or npm imports): pdf-lib is handed in by the
// caller (jsDelivr ESM in the edge function, the npm package in tests), so the same code runs in Deno and Node.
//
// One photo per page: A4 portrait (landscape for a wide photo), the photo fitted inside 28 pt margins above a
// small footer "<name> · Page n of m · Taken dd/mm/yyyy hh:mm IST". JPEG and PNG are embedded as they are (no
// re-encoding); EXIF orientation 3 / 6 / 8 of a JPEG is applied by rotating the drawing. The document dates are
// the request's time, so building the same request twice gives the same bytes (same hash, same R2 key).

/** The part of pdf-lib this module uses (structural, so no npm types are needed). */
export interface PdfLibLike {
  PDFDocument: { create(opts?: { updateMetadata?: boolean }): Promise<PdfDocLike> };
  StandardFonts: { Helvetica: string };
  rgb(r: number, g: number, b: number): unknown;
  degrees(d: number): unknown;
}
interface PdfImageLike { width: number; height: number }
interface PdfPageLike {
  drawImage(img: PdfImageLike, o: { x: number; y: number; width: number; height: number; rotate?: unknown }): void;
  drawText(t: string, o: { x: number; y: number; size: number; font: unknown; color?: unknown }): void;
}
interface PdfDocLike {
  embedJpg(b: Uint8Array): Promise<PdfImageLike>;
  embedPng(b: Uint8Array): Promise<PdfImageLike>;
  embedFont(name: string): Promise<{ widthOfTextAtSize(t: string, s: number): number }>;
  addPage(size: [number, number]): PdfPageLike;
  setTitle(t: string): void;
  setAuthor(t: string): void;
  setProducer(t: string): void;
  setCreator(t: string): void;
  setCreationDate(d: Date): void;
  setModificationDate(d: Date): void;
  save(o?: { useObjectStreams?: boolean }): Promise<Uint8Array>;
}

/** Total output cap (the PDF cap of evidence-upload). */
export const PDF_MAX_BYTES = 25 * 1024 * 1024;
/** Plan budget: the PDF adds a little to the images. */
export const PLAN_BUDGET_BYTES = PDF_MAX_BYTES - 512 * 1024;
/** An original is embedded only up to this size (a PNG is decoded by pdf-lib: keep it smaller). */
export const ORIGINAL_MAX_BYTES = 12 * 1024 * 1024;
export const PNG_ORIGINAL_MAX_BYTES = 4 * 1024 * 1024;

export type Variant = 'original' | 'w1024' | 'w1600';

/** One page as compiled_pdf_context() returns it. */
export interface ContextPage {
  page_no: number;
  evidence_id: string;
  problem: string | null;
  storage_backend: string | null;
  storage_path: string | null;
  sha256: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  captured_at: string | null;
  received_at: string | null;
  document: boolean;
  copy: { width: number; storage_path: string; sha256: string; size_bytes: number | null } | null;
}

export interface PlannedPage {
  evidence_id: string;
  variant: Variant;
  backend: string;
  path: string;
  sha256: string;
  estBytes: number;
  capturedAt: string | null;
  receivedAt: string | null;
  /** alternative when the original must give way to the size cap */
  fallback: PlannedPage | null;
}

export interface Skip { evidence_id: string; reason: string }

const EMBEDDABLE = new Set(['image/jpeg', 'image/jpg', 'image/png']);

function copyPage(p: ContextPage): PlannedPage | null {
  if (!p.copy) return null;
  return { evidence_id: p.evidence_id, variant: p.copy.width === 1600 ? 'w1600' : 'w1024', backend: 'r2', path: p.copy.storage_path,
    sha256: p.copy.sha256, estBytes: p.copy.size_bytes ?? 400_000, capturedAt: p.captured_at, receivedAt: p.received_at, fallback: null };
}

function originalPage(p: ContextPage): PlannedPage | null {
  const mime = (p.mime_type ?? '').toLowerCase();
  if (!EMBEDDABLE.has(mime) || !p.storage_path || !p.sha256 || !p.storage_backend) return null;
  const size = p.size_bytes ?? 0;
  if (size > (mime === 'image/png' ? PNG_ORIGINAL_MAX_BYTES : ORIGINAL_MAX_BYTES)) return null;
  return { evidence_id: p.evidence_id, variant: 'original', backend: p.storage_backend, path: p.storage_path, sha256: p.sha256,
    estBytes: size || 2_000_000, capturedAt: p.captured_at, receivedAt: p.received_at, fallback: null };
}

/**
 * Which bytes each page shows: documents (category needs OCR, D73) the original, else the 1024 copy, else the
 * original. Over the budget, document originals with a copy give way to it, largest first. `tooLarge` when even
 * then the plan is over the budget.
 */
export function planPages(pages: readonly ContextPage[], budget = PLAN_BUDGET_BYTES): { pages: PlannedPage[]; skipped: Skip[]; tooLarge: boolean } {
  const out: PlannedPage[] = [];
  const skipped: Skip[] = [];
  for (const p of [...pages].sort((a, b) => a.page_no - b.page_no)) {
    if (p.problem) { skipped.push({ evidence_id: p.evidence_id, reason: p.problem }); continue; }
    const orig = originalPage(p);
    const copy = copyPage(p);
    let pick: PlannedPage | null;
    if (p.document && orig) pick = { ...orig, fallback: copy };
    else pick = copy ?? orig;
    if (!pick) { skipped.push({ evidence_id: p.evidence_id, reason: 'unsupported_type' }); continue; }
    out.push(pick);
  }
  let total = out.reduce((s, p) => s + p.estBytes, 0);
  if (total > budget) {
    const order = out.map((p, i) => i).filter((i) => out[i].fallback).sort((a, b) => out[b].estBytes - out[a].estBytes);
    for (const i of order) {
      if (total <= budget) break;
      const fb = out[i].fallback as PlannedPage;
      total += fb.estBytes - out[i].estBytes;
      out[i] = fb;
    }
  }
  return { pages: out, skipped, tooLarge: total > budget };
}

// ------------------------------------------------------------------ images

export type ImageKind = 'jpeg' | 'png';

export function sniffImageKind(b: Uint8Array): ImageKind | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  return null;
}

/** EXIF orientation of a JPEG (1 when absent or unreadable). */
export function jpegOrientation(b: Uint8Array): number {
  let i = 2;
  while (i + 4 < b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xda || len < 2) break;                       // start of scan: no more metadata
    if (marker === 0xe1 && i + 10 + 8 < b.length && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66) {
      const t = i + 10;                                          // TIFF header
      const le = b[t] === 0x49;
      const u16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
      const u32 = (o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000
                                     : ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) + b[o] * 0x1000000);
      const ifd = t + u32(t + 4);
      if (ifd + 2 > b.length) return 1;
      const n = u16(ifd);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + k * 12;
        if (e + 12 > b.length) return 1;
        if (u16(e) === 0x0112) {
          const v = u16(e + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

// ------------------------------------------------------------------ footer text

/** Standard-font text is WinAnsi: anything outside printable Latin-1 becomes '?'. */
export function winAnsi(s: string): string {
  return s.replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
}

/** "08/12/2026 14:05 IST" (India time, no DST). */
export function istStamp(iso: string | null): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const d = new Date(t + 5.5 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} IST`;
}

export function footerText(title: string, n: number, m: number, capturedAt: string | null, receivedAt: string | null): string {
  const taken = istStamp(capturedAt);
  const got = taken ? null : istStamp(receivedAt);
  const when = taken ? ` · Taken ${taken}` : got ? ` · Received ${got}` : '';
  return winAnsi(`${title} · Page ${n} of ${m}${when}`);
}

// ------------------------------------------------------------------ build

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 28;
const FOOTER = 22;
const FONT_SIZE = 8;

export interface BuildPage { bytes: Uint8Array; kind: ImageKind; capturedAt: string | null; receivedAt: string | null }

export async function buildPdf(lib: PdfLibLike, input: { title: string; author: string; createdAt: Date; pages: BuildPage[] }): Promise<Uint8Array> {
  const doc = await lib.PDFDocument.create({ updateMetadata: false });
  doc.setTitle(winAnsi(input.title));
  doc.setAuthor(winAnsi(input.author));
  doc.setProducer('Toyam compiled PDF (D83)');
  doc.setCreator('Toyam');
  doc.setCreationDate(input.createdAt);
  doc.setModificationDate(input.createdAt);
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const grey = lib.rgb(0.35, 0.35, 0.35);
  const m = input.pages.length;
  for (let i = 0; i < m; i++) {
    const pg = input.pages[i];
    const img = pg.kind === 'png' ? await doc.embedPng(pg.bytes) : await doc.embedJpg(pg.bytes);
    const orient = pg.kind === 'jpeg' ? jpegOrientation(pg.bytes) : 1;
    const quarter = orient === 6 || orient === 8 || orient === 5 || orient === 7;
    // displayed size (after orientation)
    const dw = quarter ? img.height : img.width;
    const dh = quarter ? img.width : img.height;
    const size: [number, number] = dw > dh ? [A4[1], A4[0]] : A4;
    const page = doc.addPage(size);
    const boxW = size[0] - 2 * MARGIN;
    const boxH = size[1] - 2 * MARGIN - FOOTER;
    const scale = Math.min(boxW / dw, boxH / dh);
    const w = dw * scale;                                         // drawn box, as displayed
    const h = dh * scale;
    const x0 = MARGIN + (boxW - w) / 2;
    const y0 = MARGIN + FOOTER + (boxH - h) / 2;
    // pdf-lib rotates the image counter-clockwise about its lower-left corner (x, y)
    if (orient === 6 || orient === 5) {                           // displayed = stored rotated 90° clockwise
      page.drawImage(img, { x: x0, y: y0 + h, width: h, height: w, rotate: lib.degrees(-90) });
    } else if (orient === 8 || orient === 7) {                    // 90° counter-clockwise
      page.drawImage(img, { x: x0 + w, y: y0, width: h, height: w, rotate: lib.degrees(90) });
    } else if (orient === 3 || orient === 4) {                    // 180°
      page.drawImage(img, { x: x0 + w, y: y0 + h, width: w, height: h, rotate: lib.degrees(180) });
    } else {
      page.drawImage(img, { x: x0, y: y0, width: w, height: h });
    }
    let text = footerText(input.title, i + 1, m, pg.capturedAt, pg.receivedAt);
    const maxW = size[0] - 2 * MARGIN;
    while (text.length > 10 && font.widthOfTextAtSize(text, FONT_SIZE) > maxW) text = text.slice(0, -2);
    page.drawText(text, { x: MARGIN, y: MARGIN, size: FONT_SIZE, font, color: grey });
  }
  return await doc.save({ useObjectStreams: false });
}
