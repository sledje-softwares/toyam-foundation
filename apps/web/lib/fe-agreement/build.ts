/**
 * D85: the joining agreement PDF, built in the reviewer's browser with the report writers (pdfmake in the render
 * worker, apps/web/lib/report-build) — no new PDF engine. Steps:
 *   1. the current card photos are fetched through short fe-files links and checked against their SHA-256;
 *   2. the Aadhaar photos get the first 8 digits blacked out from their device-OCR boxes (shared/report/aadhaar.ts +
 *      the canvas painter); when no number box is found, the build stops and the reviewer draws the box (manual boxes
 *      are painted in addition to the automatic ones);
 *   3. the page code is derived from the content (code.ts), bound into the footer, and the PDF is written;
 *   4. its SHA-256, size and page count are returned for the upload and create_fe_agreement.
 * Browser only (canvas, crypto.subtle, Worker). Loaded with a dynamic import on the first Generate.
 */
import { planPhotoMask, type Box } from "@shared/report/aadhaar.ts";
import type { ReportImage } from "@shared/report/bind.ts";
import type { ReportLayout } from "@shared/report/spec.ts";
import { hex } from "@shared/report-generate/logic.ts";
import { paintMask } from "@/lib/report-build/mask-image";
import { renderReport } from "@/lib/report-build/render-client";
import { agreementReportData, codeHashInput, countPdfPages, isPdfBytes, pageCode, type StoredTemplate } from "./code";
import { maskVerdict } from "./mask";
import { CARD_TITLES, type CardKind } from "./status";

export type BuildCard = {
  id: string;
  kind: CardKind;
  sha256: string;
  mime: "image/jpeg" | "image/png";
  ocr_text: string | null;
  ocr_blocks: unknown;
  ocr_source_width: number | null;
};

export type BuildInput = {
  userId: string;
  version: number;
  template: { key: string; version: number; stored: StoredTemplate };
  values: Record<string, string>;
  cards: BuildCard[];
  /** Card id → its short link (cardLinksAction). */
  links: Record<string, string>;
  /** Boxes the reviewer drew, in the upright photo's pixels. */
  manualBoxes: Partial<Record<CardKind, Box[]>>;
  /** Open the box editor for these Aadhaar photos even when automatic masking worked ("Cover more"). */
  askBoxes?: CardKind[];
  now: Date;
  onStep?: (step: BuildStep) => void;
};

export type BuildStep = "photos" | "masking" | "pdf";

/** The original photo of a card that needs a hand-drawn box (blob URL for the editor; revoke after use). */
export type MaskNeeded = { kind: CardKind; url: string; reason: string };

export type BuildResult =
  | { ok: true; pdf: Uint8Array; sha256: string; size: number; pageCount: number; pageCode: string; warnings: string[]; masked: Partial<Record<CardKind, string>> }
  | { ok: false; kind: "mask"; needed: MaskNeeded[] }
  | { ok: false; kind: "error"; message: string };

const MAX_PDF = 25 * 1024 * 1024;
const sha256 = async (b: Uint8Array) => hex(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>));

async function fetchCard(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { credentials: url.startsWith("/") ? "same-origin" : "omit", cache: "no-store" });
  if (!res.ok) throw new Error(String(res.status));
  return new Uint8Array(await res.arrayBuffer());
}

export async function buildAgreement(input: BuildInput): Promise<BuildResult> {
  const t = input.template.stored;
  const wanted = t.photos.map((p) => p.key);
  const cards = new Map(input.cards.map((c) => [c.kind, c]));

  input.onStep?.("photos");
  const originals = new Map<CardKind, ReportImage>();
  for (const kind of wanted) {
    const c = cards.get(kind);
    if (!c) return { ok: false, kind: "error", message: `The ${CARD_TITLES[kind]} photo is missing. Accept all three cards first.` };
    const url = input.links[c.id];
    if (!url) return { ok: false, kind: "error", message: "The card photos could not be opened. Reload the page and try again." };
    let bytes: Uint8Array;
    try {
      bytes = await fetchCard(url);
    } catch {
      return { ok: false, kind: "error", message: `The ${CARD_TITLES[kind]} photo could not be downloaded. Try again.` };
    }
    if ((await sha256(bytes)) !== c.sha256) {
      return { ok: false, kind: "error", message: `The ${CARD_TITLES[kind]} photo failed its integrity check, so it was not used.` };
    }
    originals.set(kind, { bytes, mime: c.mime });
  }

  input.onStep?.("masking");
  const placed: Partial<Record<CardKind, ReportImage>> = {};
  const needed: MaskNeeded[] = [];
  for (const kind of wanted) {
    const c = cards.get(kind)!;
    const img = originals.get(kind)!;
    if (kind === "pan") {
      placed[kind] = img; // the full PAN is printed by decision (D85)
      continue;
    }
    const plan = planPhotoMask({
      rows: c.ocr_text === null && c.ocr_blocks === null ? [] : [{ evidence_id: c.id, page_no: 1, text: c.ocr_text, blocks: c.ocr_blocks, source_width: c.ocr_source_width }],
      categoryCode: "id_document",
      kind: "original",
      label: `Photo "${CARD_TITLES[kind]}"`,
    });
    const manual = input.manualBoxes[kind] ?? [];
    let outcome = { rects: [] as Box[], mapped: 0, unmapped: 0 };
    let out: ReportImage;
    try {
      out = await paintMask(img, (decoded) => {
        outcome = plan.found > 0 ? plan.rectsFor(decoded) : outcome;
        return [...outcome.rects, ...manual];
      });
    } catch {
      return { ok: false, kind: "error", message: "The Aadhaar photo could not be edited in this browser. Try Chrome or Edge." };
    }
    const v = maskVerdict({ found: plan.found, rects: outcome.rects.length, mapped: outcome.mapped, unmapped: outcome.unmapped, manual: manual.length });
    const ask = v === "ok" && (input.askBoxes ?? []).includes(kind);
    if (v !== "ok" || ask) {
      needed.push({
        kind,
        url: URL.createObjectURL(new Blob([img.bytes as Uint8Array<ArrayBuffer>], { type: img.mime })),
        reason: ask
          ? "The boxes found automatically stay. Draw any other area to cover."
          : v === "none_found"
            ? "Automatic masking found no number on this photo."
            : "Automatic masking could not place every number it read.",
      });
      continue;
    }
    placed[kind] = out;
  }
  if (needed.length) return { ok: false, kind: "mask", needed };

  const masked: Partial<Record<CardKind, string>> = {};
  for (const kind of wanted) masked[kind] = await sha256(placed[kind]!.bytes);
  const contentSha = await sha256(
    new TextEncoder().encode(
      codeHashInput({ template: { key: input.template.key, version: input.template.version }, userId: input.userId, version: input.version, values: input.values, images: masked }),
    ),
  );
  const code = pageCode(input.userId, input.version, contentSha);
  const data = agreementReportData(t, input.values, code, placed);

  input.onStep?.("pdf");
  let pdf: Uint8Array;
  let warnings: string[];
  try {
    const out = await renderReport({ layout: t.layout as unknown as ReportLayout, data, formats: ["pdf"], now: input.now, creator: "Toyam" }, () => undefined);
    pdf = out.files[0]?.bytes;
    warnings = out.warnings;
  } catch {
    return { ok: false, kind: "error", message: "The agreement PDF could not be written. Reload the page and try again." };
  }
  if (!pdf || !isPdfBytes(pdf)) return { ok: false, kind: "error", message: "The agreement PDF could not be written. Reload the page and try again." };
  if (pdf.length > MAX_PDF) return { ok: false, kind: "error", message: "The agreement PDF is larger than 25 MB. Ask the field executive for smaller card photos." };
  const pageCount = countPdfPages(pdf);
  if (pageCount < 1 || pageCount > 60) return { ok: false, kind: "error", message: "The agreement PDF has an unexpected number of pages." };
  return { ok: true, pdf, sha256: await sha256(pdf), size: pdf.length, pageCount, pageCode: code, warnings, masked };
}

/** PUT the bytes to a presigned link with exactly the signed headers. */
export async function putFile(url: string, headers: Record<string, string>, bytes: Uint8Array): Promise<boolean> {
  try {
    const res = await fetch(url, { method: "PUT", headers, body: bytes as Uint8Array<ArrayBuffer>, credentials: url.startsWith("/") ? "same-origin" : "omit" });
    return res.ok;
  } catch {
    return false;
  }
}

export { sha256 as sha256Hex };
