// D85 joining files on the phone (thin native adapter, untested here; plans and guards in files.ts):
//   - card / page photo → JPEG, long edge ≤ 2048 px, stepped down to a byte budget → app folder → SHA-256 of exactly
//     the bytes that are uploaded (native streaming digest, as the outbox)
//   - device OCR (ML Kit, modules/toyam-ocr) of a card, and of a page's footer code
//   - a picked scanned PDF → app folder → SHA-256
//   - which agreement PDFs were downloaded on this phone (so the agreement screen reopens on "send")
// Files live in documentDirectory/joining/{cards|pages|scan}/ only while they are being sent: Aadhaar photos are
// never kept on the phone after the upload, and each screen clears its folder when it opens and closes.
import { File, Paths } from 'expo-file-system';
import * as FS from 'expo-file-system/legacy';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { ensureDigestWorks, nativeDigest } from '../capture/prepare';
import { sha256OfFile } from '../capture/hash';
import { safeClip } from '../lib/safeText';
import { mergeReadings } from '../ocr/blocks';
import { ocrEngine } from '../ocr/native';
import { OCR_MAX_BLOCKS, OCR_MAX_BLOCK_TEXT, OCR_MAX_TEXT, sourceEdge } from '../ocr/read';
import { newUuid } from '../outbox/runtime';
import { checkScannedPdf, nextJpegPass, readPageCode, resizeTo, type JpegPass } from './files';
import type { CardOcr, PreparedPdf, PreparedPhoto } from './flow';

export const JOINING_DIR = `${FS.documentDirectory ?? ''}joining/`;
export type JoiningFolder = 'cards' | 'pages' | 'scan';
const folder = (f: JoiningFolder) => `${JOINING_DIR}${f}/`;

export class PrepareError extends Error {}

/** Deletes one of our own files (joining folder or the app cache); never anything else. */
export function deleteOwn(uri: string | null | undefined): void {
  if (!uri || !(uri.startsWith(JOINING_DIR) || uri.startsWith(Paths.cache.uri))) return;
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // the system clears the cache anyway
  }
}

/** Empties one joining folder (screen open / close). */
export async function clearFolder(f: JoiningFolder): Promise<void> {
  await FS.deleteAsync(folder(f), { idempotent: true }).catch(() => undefined);
}

async function intoFolder(uri: string, f: JoiningFolder, ext: 'jpg' | 'pdf', move: boolean): Promise<string> {
  await FS.makeDirectoryAsync(folder(f), { intermediates: true }).catch(() => undefined);
  const to = `${folder(f)}${newUuid()}.${ext}`;
  if (move) await FS.moveAsync({ from: uri, to });
  else await FS.copyAsync({ from: uri, to });
  return to;
}

/**
 * A camera shot or gallery pick → JPEG ≤ 2048 px long edge, stepped down until it fits `budget` bytes. Always
 * re-encoded (a PNG / HEIC pick becomes a JPEG), so the compile job can embed every page.
 */
export async function preparePhoto(
  src: { uri: string; width?: number; height?: number }, passes: readonly JpegPass[], budget: number, f: JoiningFolder,
): Promise<PreparedPhoto> {
  await ensureDigestWorks();
  let index = 0;
  let out: string | null = null;
  try {
    for (;;) {
      const pass = passes[index]!;
      const ctx = ImageManipulator.manipulate(src.uri);
      const r = resizeTo(src.width ?? 0, src.height ?? 0, pass.maxEdge);
      if (r) ctx.resize(r);
      const ref = await ctx.renderAsync();
      const res = await ref.saveAsync({ compress: pass.quality, format: SaveFormat.JPEG });
      deleteOwn(out);
      out = res.uri;
      const next = nextJpegPass(passes, index, new File(out).size, budget);
      if (next === null) break;
      index = next;
    }
  } catch {
    deleteOwn(out);
    throw new PrepareError('This photo could not be prepared. Please take it again.');
  }
  deleteOwn(src.uri); // camera output / picker copy in the cache (never a gallery file: deleteOwn checks)
  const local = await intoFolder(out, f, 'jpg', true);
  const size = new File(local).size;
  const sha256 = await sha256OfFile(local, nativeDigest);
  return { uri: local, sha256, size, mime: 'image/jpeg' };
}

/** A picked scan (document picker copy in the cache) → the joining folder, hashed. */
export async function preparePdf(asset: { uri: string; mimeType?: string | null; name?: string | null; size?: number | null }): Promise<PreparedPdf> {
  const pre = checkScannedPdf(asset.mimeType, asset.name, asset.size ?? null);
  if (!pre.ok) {
    deleteOwn(asset.uri);
    throw new PrepareError(pre.message);
  }
  await ensureDigestWorks();
  const local = await intoFolder(asset.uri, 'scan', 'pdf', asset.uri.startsWith(Paths.cache.uri));
  const size = new File(local).size;
  const post = checkScannedPdf('application/pdf', null, size);
  if (!post.ok) {
    deleteOwn(local);
    throw new PrepareError(post.message);
  }
  return { uri: local, sha256: await sha256OfFile(local, nativeDigest), size };
}

/** Device OCR of a card photo (null without the OCR module or when nothing could be read). */
export async function readCard(uri: string): Promise<CardOcr | null> {
  if (!ocrEngine) return null;
  try {
    const raw = await ocrEngine.recognize(uri);
    const read = mergeReadings(raw);
    const blocks = read.blocks.slice(0, OCR_MAX_BLOCKS).map((b) => ({ ...b, text: safeClip(b.text, OCR_MAX_BLOCK_TEXT) }));
    return { text: safeClip(read.text, OCR_MAX_TEXT), blocks, sourceWidth: sourceEdge(raw) };
  } catch {
    return null;
  }
}

/** Best effort: the footer code of a page photo, read by device OCR. */
export async function readFooter(uri: string): Promise<string | null> {
  if (!ocrEngine) return null;
  try {
    const read = mergeReadings(await ocrEngine.recognize(uri));
    return readPageCode(read.blocks.map((b) => b.text));
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ downloaded on this phone

const DOWNLOADS = `${FS.documentDirectory ?? ''}joining-downloads.json`;

export async function readDownloaded(): Promise<Set<string>> {
  try {
    const list = JSON.parse(await FS.readAsStringAsync(DOWNLOADS)) as unknown;
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export async function markDownloaded(agreementId: string): Promise<void> {
  const set = await readDownloaded();
  if (set.has(agreementId)) return;
  set.add(agreementId);
  await FS.writeAsStringAsync(DOWNLOADS, JSON.stringify([...set].slice(-20))).catch(() => undefined);
}
