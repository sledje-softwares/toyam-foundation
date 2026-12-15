/**
 * Browser part of office uploads (D92): reads a chosen file once (SHA-256, EXIF position and time, the 512 / 1024 px
 * copies or a video's poster frame, as the field app makes them, D73 / D74) and PUTs it to storage with progress.
 */
import { EXIF_HEAD_BYTES, exifTimeToIso, readJpegExifLocation } from "@shared/location/exif.ts";
import { officeCopyWidths } from "@shared/evidence-upload/office.ts";
import { officeMime, type Prepared, type PreparedCopy, type SignedPut } from "./files";

/** A file that cannot be added; `message` is shown on its row. */
export class FileProblem extends Error {}

const JPEG_QUALITY = 0.82;

async function sha256Hex(data: Blob): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A JPEG of the picture with the given long edge (never enlarged), upright, without metadata. */
async function makeCopy(source: CanvasImageSource, w: number, h: number, edge: number): Promise<PreparedCopy> {
  const k = Math.min(1, edge / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  ctx.fillStyle = "#fff"; // transparent PNGs: white paper, not black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", JPEG_QUALITY));
  if (!blob) throw new Error("no copy");
  return { width: edge, sha256: await sha256Hex(blob), blob, pixelWidth: canvas.width, pixelHeight: canvas.height };
}

async function photoCopies(file: File, mime: string): Promise<PreparedCopy[]> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    // HEIC opens only in some browsers: the original is stored without copies
    if (mime === "image/heic" || mime === "image/heif") return [];
    throw new FileProblem("This picture can't be opened");
  }
  try {
    const out: PreparedCopy[] = [];
    for (const edge of officeCopyWidths(mime)) out.push(await makeCopy(bitmap, bitmap.width, bitmap.height, edge));
    return out;
  } finally {
    bitmap.close();
  }
}

const VIDEO_TIMEOUT_MS = 15_000;

/** Length, size and the middle frame of a video; nothing when this browser cannot play it (the file is still stored). */
async function videoFacts(file: File): Promise<Pick<Prepared, "copies" | "media">> {
  const none = { copies: [], media: null };
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  const wait = (event: string) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timeout")), VIDEO_TIMEOUT_MS);
      video.addEventListener(event, () => (clearTimeout(t), resolve()), { once: true });
      video.addEventListener("error", () => (clearTimeout(t), reject(new Error("unplayable"))), { once: true });
    });
  try {
    const loaded = wait("loadeddata");
    video.src = url;
    await loaded;
    const { videoWidth: w, videoHeight: h, duration } = video;
    if (!w || !h) return none;
    const known = Number.isFinite(duration) && duration > 0;
    if (known) {
      const seeked = wait("seeked");
      video.currentTime = duration / 2;
      await seeked;
    }
    const copies: PreparedCopy[] = [];
    for (const edge of officeCopyWidths("video/mp4")) copies.push(await makeCopy(video, w, h, edge));
    const media = known && duration <= 86_400 && w <= 8192 && h <= 8192 ? { duration_ms: Math.round(duration * 1000), width: w, height: h } : null;
    return { copies, media };
  } catch {
    return none;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

export async function prepareFile(file: File): Promise<Prepared> {
  const mime = officeMime(file.type, file.name);
  if (!mime) throw new FileProblem("This file type can't be added");
  let head: Uint8Array;
  let sha256: string;
  try {
    head = new Uint8Array(await file.slice(0, EXIF_HEAD_BYTES).arrayBuffer());
    sha256 = await sha256Hex(file);
  } catch {
    throw new FileProblem("This file can't be read. Is it still open or on a removed drive?");
  }
  if (mime === "application/pdf" && !new TextDecoder("latin1").decode(head.subarray(0, 1024)).includes("%PDF-")) {
    throw new FileProblem("This is not a PDF, only named like one");
  }
  const exif = mime === "image/jpeg" ? readJpegExifLocation(head) : null;
  const taken = exif ? exifTimeToIso(exif.dateTime, exif.offset, 330, Date.now()) : null;
  const picture = mime.startsWith("image/")
    ? { copies: await photoCopies(file, mime), media: null }
    : mime.startsWith("video/")
      ? await videoFacts(file)
      : { copies: [], media: null };
  return {
    sha256,
    mime,
    ...picture,
    capturedAt: taken ?? new Date(file.lastModified || Date.now()).toISOString(),
    capturedFrom: taken ? "exif" : "file",
    latitude: exif?.latitude ?? null,
    longitude: exif?.longitude ?? null,
  };
}

/** PUT with progress (fetch reports none for uploads). Resolves to the HTTP status; 0 = no connection or aborted. */
export function putBlob(link: SignedPut, body: Blob, signal: AbortSignal, onProgress?: (fraction: number) => void): Promise<number> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(0);
    const x = new XMLHttpRequest();
    const abort = () => x.abort();
    x.open("PUT", link.url);
    for (const [k, v] of Object.entries(link.headers)) x.setRequestHeader(k, v);
    if (onProgress) x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onloadend = () => {
      signal.removeEventListener("abort", abort);
      resolve(x.status);
    };
    signal.addEventListener("abort", abort, { once: true });
    x.send(body);
  });
}
