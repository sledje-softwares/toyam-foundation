/**
 * Files office staff add to a case from their computer (D92), pure part: which files are accepted, limits, and what is
 * sent to the edge function / database. Types and caps are the shared lists of `evidence-upload`.
 */
import { checkOfficeFile, OFFICE_MIME_EXT } from "@shared/evidence-upload/office.ts";
import { MAX_FILES, normaliseMime } from "@shared/evidence-upload/logic.ts";

export { MAX_FILES };
/** post_office_files(): the note's limit. */
export const NOTE_MAX = 500;

/** Types browsers report under another name. */
const ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/mp3": "audio/mpeg",
};
/** By extension, for files the system gives no type (HEIC on Windows, often AMR / OPUS). Video wins for 3gp / webm. */
const BY_EXT: Record<string, string> = { jpeg: "image/jpeg" };
for (const [mime, ext] of Object.entries(OFFICE_MIME_EXT)) {
  if (!BY_EXT[ext] || mime.startsWith("video/")) BY_EXT[ext] = mime;
}

/** `accept` of the file input: every type, and the extensions for systems that know only those. */
export const ACCEPT = [...Object.keys(OFFICE_MIME_EXT), ...Object.keys(BY_EXT).map((e) => `.${e}`)].join(",");

/** The type a file is stored as, or null when it is not accepted. */
export function officeMime(type: string, name: string): string | null {
  const t = normaliseMime(type);
  const known = ALIASES[t] ?? t;
  if (Object.prototype.hasOwnProperty.call(OFFICE_MIME_EXT, known)) return known;
  // a type the browser does know but we do not take (text/html named .pdf) is not rescued by its name
  if (t && t !== "application/octet-stream") return null;
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "";
  return BY_EXT[ext] ?? null;
}

/** Why a chosen file cannot be added, in the words shown on its row; null = fine. */
export function fileProblem(f: { name: string; type: string; size: number }): string | null {
  const mime = officeMime(f.type, f.name);
  if (!mime) return "This file type can't be added";
  if (f.size <= 0) return "This file is empty";
  const r = checkOfficeFile("file", mime, f.size);
  return r.ok ? null : r.code === "file_too_large" ? r.message.replace("This file is larger", "Larger") : r.message;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export type PreparedCopy = { width: number; sha256: string; blob: Blob; pixelWidth: number; pixelHeight: number };
/** A chosen file once the browser has read it: hash, copies, capture facts. */
export type Prepared = {
  sha256: string;
  mime: string;
  copies: PreparedCopy[];
  capturedAt: string;
  capturedFrom: "exif" | "file";
  latitude: number | null;
  longitude: number | null;
  media: { duration_ms: number; width: number; height: number } | null;
};

/** One file of the signing request. */
export function linkRequest(p: Prepared, size: number) {
  return { sha256: p.sha256, mime: p.mime, size, copies: p.copies.map((c) => ({ width: c.width, sha256: c.sha256, size: c.blob.size })) };
}

export type SignedPut = { url: string; headers: Record<string, string>; storage_path: string };
export type FileLink =
  | { sha256: string; status: "already_stored"; storage_path: string }
  | ({ sha256: string; status: "upload"; copies: (SignedPut & { width: number; sha256: string })[] } & SignedPut);

/** One file of post_office_files(). */
export function recordItem(p: Prepared, file: { name: string; size: number }, link: FileLink) {
  return {
    sha256: p.sha256,
    mime_type: p.mime,
    size_bytes: file.size,
    storage_path: link.storage_path,
    original_filename: file.name,
    device_captured_at: p.capturedAt,
    capture_time_source: p.capturedFrom,
    latitude: p.latitude,
    longitude: p.longitude,
    media: p.media,
    copies:
      link.status === "upload"
        ? p.copies.flatMap((c) => {
            const l = link.copies.find((x) => x.width === c.width);
            return l
              ? [{ width: c.width, sha256: c.sha256, size_bytes: c.blob.size, storage_path: l.storage_path, pixel_width: c.pixelWidth, pixel_height: c.pixelHeight }]
              : [];
          })
        : [],
  };
}
export type RecordItem = ReturnType<typeof recordItem>;

const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;
/** The toast after an upload. */
export function doneMessage(added: number, alreadyThere: number): string {
  if (added === 0) return alreadyThere === 1 ? "This file is already on the case." : "These files are already on the case.";
  const skipped = alreadyThere > 0 ? ` ${files(alreadyThere)} already on the case.` : "";
  return `${files(added)} added.${skipped}`;
}
