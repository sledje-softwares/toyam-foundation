/**
 * D81: insurer mail files that the office shares with the operator of a field task (task_shared_files; written only by
 * public.share_task_files / public.unshare_task_files). Pure helpers; the reads are in insurer-files-load.ts.
 */
import { isGuid } from "./tasks";
import type { CachedFile } from "./file-cache/view-core";

/** One insurer mail attachment of the case (evidence with capture_source 'email_attachment'). */
export type InsurerFile = {
  id: string;
  name: string;
  mime: string | null;
  type: "photo" | "document" | "audio" | "video" | "note";
  size: number | null;
  /** AI / rule category of the active label (first one), null when not labelled yet. */
  category: string | null;
  mailSubject: string | null;
  mailReceivedAt: string | null;
  file: CachedFile | null;
  /** Image or PDF: may go to the phone (the database checks the same). */
  shareable: boolean;
};

/** One share of a file with a task (append-only history; unsharedAt set once). */
export type TaskShare = {
  id: string;
  evidenceId: string;
  sharedAt: string;
  sharedBy: string | null;
  unsharedAt: string | null;
  unsharedBy: string | null;
};

/** Mirrors private.shareable_insurer_file(): images (not SVG) and PDFs. */
export function isShareableMime(mime: string | null | undefined): boolean {
  if (!mime) return false;
  const m = mime.toLowerCase();
  return m === "application/pdf" || (m.startsWith("image/") && m !== "image/svg+xml");
}

/** Short kind names for the "stay with the office" line ("Word", "HTML", …). */
export function kindName(mime: string | null, name: string): string {
  const m = (mime ?? "").toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (m.includes("word") || ext === "doc" || ext === "docx") return "Word";
  if (m.includes("sheet") || m.includes("excel") || ext === "xls" || ext === "xlsx") return "Excel";
  if (m.includes("html") || ext === "html" || ext === "htm") return "HTML";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (m === "image/svg+xml") return "SVG";
  return ext ? ext.toUpperCase() : "other";
}

/** "2 other files (Word, HTML) stay with the office." or null. */
export function unshareableNote(files: readonly InsurerFile[]): string | null {
  const rest = files.filter((f) => !f.shareable);
  if (rest.length === 0) return null;
  const kinds = [...new Set(rest.map((f) => kindName(f.mime, f.name)))].join(", ");
  return `${rest.length} other ${rest.length === 1 ? "file" : "files"} (${kinds}) cannot be opened on the phone and ${
    rest.length === 1 ? "stays" : "stay"
  } with the office.`;
}

/** At most this many ids per share call (the database refuses more). */
export const SHARE_MAX = 50;

/**
 * The ticked ids from the form (`share_evidence_id`, repeated), kept only when they are shareable files of this case;
 * unknown or repeated ids are dropped. Order of the list on the page.
 */
export function parseShareIds(values: readonly FormDataEntryValue[], files: readonly InsurerFile[]): string[] {
  const wanted = new Set(values.filter((v): v is string => typeof v === "string" && isGuid(v)));
  return files.filter((f) => f.shareable && wanted.has(f.id)).map((f) => f.id).slice(0, SHARE_MAX);
}

/** Active shares (one per file) and the history of stopped ones, newest first. */
export function splitShares(shares: readonly TaskShare[]): { active: Map<string, TaskShare>; stopped: TaskShare[] } {
  const active = new Map<string, TaskShare>();
  const stopped: TaskShare[] = [];
  for (const s of shares) {
    if (s.unsharedAt === null) active.set(s.evidenceId, s);
    else stopped.push(s);
  }
  stopped.sort((a, b) => (b.unsharedAt ?? "").localeCompare(a.unsharedAt ?? ""));
  return { active, stopped };
}

/** The summary line of the collapsed picker: "none chosen" / "2 chosen". */
export function chosenSummary(n: number): string {
  return n === 0 ? "none chosen" : `${n} chosen`;
}
