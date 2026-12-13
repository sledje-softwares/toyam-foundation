// Native adapter (untested here; logic lives in the pure modules next to it): compress → copy into the
// sandbox → size check → SHA-256 of the sandbox copy, i.e. exactly the bytes the outbox uploads.
import { File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { newUuid } from '../outbox/runtime';
import { adoptIntoSandbox, freeDiskBytes, removeSandboxFile } from '../outbox/transport';
import type { CaptureSource, CaptureTimeSource, Gps } from '../outbox/types';
import { needsCompression, nextPass, PASSES, resizeFor } from './compress';
import { cleanExif, pickCaptureTimeWithSource } from './exif';
import { mergeFileExif } from './place';
import { lookupPlaceQuick, readFileExif } from './placeNative';
import { SELF_TEST_BYTES, SELF_TEST_SHA256, sha256OfFile, type FileDigester } from './hash';
import type { ScannedPage } from '../scan/native';
import { originalName, sandboxName, scanName, type PreparedFile } from './item';
import { checkFile, evidenceTypeFor, extFor, mimeOf } from './limits';
import { screenVideo } from './video';
import { videoEngine } from '../media/native';
import { LOW_STORAGE_BLOCK_BYTES } from '../outbox/selectors';

/** Native streaming digest over the file on disk (lower-case hex). */
export const nativeDigest: FileDigester = (uri) => new File(uri).digest('SHA-256');

let selfTest: Promise<void> | null = null;

/** Once per process: hash a known 256-byte vector written to disk and compare. Refuse to queue on mismatch. */
export function ensureDigestWorks(): Promise<void> {
  selfTest ??= (async () => {
    const f = new File(Paths.cache, `sha256-selftest-${newUuid()}.bin`);
    try {
      f.create();
      await f.write(SELF_TEST_BYTES());
      const h = await sha256OfFile(f.uri, nativeDigest);
      if (h !== SELF_TEST_SHA256) throw new Error('File check failed on this phone. Please update the app.');
    } finally {
      if (f.exists) f.delete();
    }
  })().catch((e: unknown) => {
    selfTest = null;
    throw e;
  });
  return selfTest;
}

export class CaptureError extends Error {}

/** Deletes our own cache copies only (camera output, picker copies, manipulator output); never a gallery file. */
const deleteQuietly = (uri: string) => {
  if (!uri.startsWith(Paths.cache.uri)) return;
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // cache files are cleaned by the system anyway
  }
};

/** JPEG re-encode with the stepped plan; returns a cache file (or the input when no compression is due). */
async function compress(uri: string, source: 'camera' | 'picked', mime: string, size: number, width: number, height: number) {
  if (!needsCompression(source, mime, size, width, height)) return { uri, mime, temp: false };
  let index = 0;
  let out: string | null = null;
  for (;;) {
    const pass = PASSES[index]!;
    const ctx = ImageManipulator.manipulate(uri);
    const resize = resizeFor(width, height, pass.maxEdge);
    if (resize) ctx.resize(resize);
    const ref = await ctx.renderAsync();
    const res = await ref.saveAsync({ compress: pass.quality, format: SaveFormat.JPEG });
    if (out) deleteQuietly(out);
    out = res.uri;
    const next = nextPass(index, new File(out).size);
    if (next === null) return { uri: out, mime: 'image/jpeg', temp: true };
    index = next;
  }
}

/** D79: a quick place name for the coordinates (the outbox tries again before upload when this misses). */
const placeFor = async (gps: Gps | null): Promise<string | null> => (gps ? lookupPlaceQuick(gps.latitude, gps.longitude) : null);

async function finish(args: {
  uri: string; mime: string; source: CaptureSource; capturedAt: string; gps: Gps | null; pickedName: string | null;
  exif: Record<string, unknown> | null | undefined; tempUris: string[];
  /** D79 */
  timeSource: CaptureTimeSource; place: string | null;
}): Promise<PreparedFile> {
  const ext = extFor(args.mime);
  if (!ext) throw new CaptureError('This type of file cannot be sent. Send photos or PDF documents.');
  await ensureDigestWorks();
  const local = await adoptIntoSandbox(args.uri, sandboxName(newUuid(), ext));
  for (const t of args.tempUris) deleteQuietly(t);
  const size = new File(local).size;
  const check = checkFile(args.mime, size);
  if (!check.ok) {
    await removeSandboxFile(local);
    throw new CaptureError(check.message);
  }
  const sha256 = await sha256OfFile(local, nativeDigest); // the sandbox copy = the uploaded bytes
  return {
    local_path: local,
    sha256,
    size_bytes: size,
    mime_type: args.mime,
    ext,
    evidence_type: evidenceTypeFor(args.mime),
    device_captured_at: args.capturedAt,
    // D79: camera = the phone fix at the shutter; gallery / share = the file's own EXIF GPS only (never the phone)
    gps: args.gps,
    ...(args.gps && args.place ? { capture_place: args.place } : {}),
    capture_time_source: args.timeSource,
    capture_source: args.source,
    original_filename: originalName(args.source, args.pickedName, args.capturedAt, ext),
    checklist_item_id: null,
    ...(cleanExif(args.exif) ? { exif: cleanExif(args.exif) } : {}),
  };
}

export interface Shot {
  uri: string;
  width: number;
  height: number;
  exif?: Record<string, unknown> | null;
  /** Device clock at the shutter. */
  capturedAt: string;
  gps: Gps | null;
  /** D88: the fix came from a mock-location app. */
  locationMocked?: boolean;
  /** D88: newest network token (<= 5 min old). */
  geoToken?: string | null;
}

export async function prepareCameraShot(shot: Shot): Promise<PreparedFile> {
  const size = new File(shot.uri).size;
  const c = await compress(shot.uri, 'camera', 'image/jpeg', size, shot.width, shot.height);
  const file = await finish({
    uri: c.uri, mime: c.mime, source: 'camera', capturedAt: shot.capturedAt, gps: shot.gps, pickedName: null,
    exif: shot.exif, tempUris: c.temp ? [c.uri, shot.uri] : [shot.uri], timeSource: 'shutter', place: await placeFor(shot.gps),
  });
  return {
    ...file,
    ...(shot.gps && shot.locationMocked ? { location_mocked: true } : {}),
    ...(shot.geoToken ? { geo_token: shot.geoToken } : {}),
  };
}

/**
 * One page from the document scanner. The scanner's gallery import is off, so it is a camera capture;
 * it carries no GPS. `capturedAt` is the device clock when the scanner returned the pages.
 */
export async function prepareScanPage(page: ScannedPage, capturedAt: string, pageNumber: number): Promise<PreparedFile> {
  const size = new File(page.uri).size;
  const c = await compress(page.uri, 'camera', 'image/jpeg', size, page.width, page.height);
  return finish({
    uri: c.uri, mime: c.mime, source: 'camera', capturedAt, gps: null, pickedName: scanName(capturedAt, pageNumber),
    exif: null, tempUris: c.temp ? [c.uri, page.uri] : [page.uri], timeSource: 'shutter', place: null,
  });
}

export interface Picked {
  uri: string;
  mimeType?: string | null;
  name?: string | null;
  size?: number | null;
  width?: number;
  height?: number;
  exif?: Record<string, unknown> | null;
  /** Document picker's lastModified (ms); the image picker gives none. */
  lastModified?: number | null;
}

/** Gallery and document files: accepted like camera files (D18), origin kept in capture_source. */
export async function preparePicked(p: Picked, source: CaptureSource = 'gallery'): Promise<PreparedFile> {
  const mime = mimeOf(p.mimeType, p.name);
  if (videoEngine && evidenceTypeFor(mime) === 'video') return prepareVideoPick(p, source, mime);
  const size = p.size ?? new File(p.uri).size;
  const pre = checkFile(mime, Math.max(size, 1));
  if (!pre.ok && pre.reason === 'unsupported') throw new CaptureError(pre.message);
  // D79: GPS and date from the file itself when the picker gave none (share sheet, document picker); read before
  // compressing, which drops the EXIF. Never the phone's position: a picked file was not taken here and now.
  const own = mergeFileExif(p.exif, await readFileExif(p.uri, mime));
  const t = pickCaptureTimeWithSource(own.exif, p.lastModified ?? null, Date.now(), new Date().getTimezoneOffset());
  const capturedAt = t.iso;
  const c = await compress(p.uri, 'picked', mime, size, p.width ?? 0, p.height ?? 0);
  return finish({
    uri: c.uri, mime: c.mime, source, capturedAt, gps: own.gps, pickedName: p.name ?? null, exif: own.exif,
    timeSource: t.source, place: await placeFor(own.gps),
    // picker copies live in the app cache; delete them once the sandbox copy exists
    tempUris: c.temp ? [c.uri, p.uri] : [p.uri],
  });
}

/**
 * D74: a picked / shared video goes into the sandbox as it is (up to 2 GB); the outbox compresses it before upload.
 * Refused here, at once, when it can never be sent (too long even compressed) or the phone has no room to compress it.
 */
async function prepareVideoPick(p: Picked, source: CaptureSource, mime: string): Promise<PreparedFile> {
  const engine = videoEngine!;
  const ext = extFor(mime);
  if (!ext) throw new CaptureError('This type of file cannot be sent. Send photos or PDF documents.');
  const size = p.size ?? new File(p.uri).size;
  const pre = checkFile(mime, size, true);
  if (!pre.ok) throw new CaptureError(pre.message);
  let probe;
  try {
    probe = await engine.probe(p.uri);
  } catch {
    throw new CaptureError('This video could not be read. Try another copy of the video.');
  }
  // our own picker / inbox copies are moved, not copied (no second 2 GB on the phone)
  const movable = p.uri.startsWith(Paths.cache.uri) || (p.uri.startsWith(Paths.document.uri) && p.uri.includes('/share-inbox/'));
  const screen = screenVideo(probe, size, mime, await freeDiskBytes(), LOW_STORAGE_BLOCK_BYTES, movable ? 0 : size);
  if (!screen.ok) throw new CaptureError(screen.message);
  await ensureDigestWorks();
  const local = await adoptIntoSandbox(p.uri, sandboxName(newUuid(), ext), movable);
  try {
    const real = new File(local).size;
    const check = checkFile(mime, real, true);
    if (!check.ok) throw new CaptureError(check.message);
    const sha256 = await sha256OfFile(local, nativeDigest); // the file as picked = media.original_sha256
    const t = pickCaptureTimeWithSource(null, p.lastModified ?? null, Date.now(), new Date().getTimezoneOffset());
    const capturedAt = t.iso;
    return {
      local_path: local,
      sha256,
      size_bytes: real,
      mime_type: mime,
      ext,
      evidence_type: 'video',
      device_captured_at: capturedAt,
      gps: null,
      capture_time_source: t.source, // D79: the location line shows the video's own creation time (media) instead
      capture_source: source,
      original_filename: originalName(source, p.name ?? null, capturedAt, ext),
      checklist_item_id: null,
    };
  } catch (e) {
    await removeSandboxFile(local);
    throw e;
  }
}

/** A picked / shot file the operator removed before Send. */
export const discardPrepared = (f: PreparedFile): Promise<void> => removeSandboxFile(f.local_path);
