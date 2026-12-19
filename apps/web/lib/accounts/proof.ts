/**
 * Proof files in the private bucket `payment-proofs` (docs/27 "Proof files"): the browser uploads first, at
 * `fe/{fe_user_id}/{payment_id}/{file}` or `insurer/{insurer_id}/{receipt_id}/{file}`, then calls the RPC with the same
 * id (generated once per form, so a retry is idempotent). The file name carries a slice of the content hash, so a
 * different file chosen after a failed try never collides with the first upload.
 */
export const PROOF_BUCKET = "payment-proofs";
export const PROOF_MAX_BYTES = 10 * 1024 * 1024;
export const PROOF_ACCEPT = "image/jpeg,image/png,image/webp,application/pdf";

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function proofProblem(file: { type: string; size: number }): string | null {
  if (!EXT[file.type]) return "Use a JPEG, PNG or WebP image, or a PDF.";
  if (file.size <= 0) return "This file is empty.";
  if (file.size > PROOF_MAX_BYTES) return "The proof is too large (at most 10 MB).";
  return null;
}

/** `proof-<16 hex of the SHA-256>.<ext>` */
export function proofFileName(mime: string, sha256Hex: string): string {
  const ext = EXT[mime];
  if (!ext || !/^[0-9a-f]{16,}$/.test(sha256Hex)) throw new Error("bad proof file");
  return `proof-${sha256Hex.slice(0, 16)}.${ext}`;
}

export function proofPath(kind: "fe" | "insurer", ownerId: string, recordId: string, fileName: string): string {
  const owner = ownerId.toLowerCase();
  const record = recordId.toLowerCase();
  if (!UUID.test(owner) || !UUID.test(record) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(fileName)) throw new Error("bad proof path");
  return `${kind}/${owner}/${record}/${fileName}`;
}

/** True when `path` is the proof of this record (the shape the RPCs accept). */
export function isProofPathFor(path: string, kind: "fe" | "insurer", ownerId: string, recordId: string): boolean {
  const p = path.split("/");
  return p.length === 4 && p[0] === kind && p[1] === ownerId.toLowerCase() && p[2] === recordId.toLowerCase() && /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(p[3]);
}

/** Link that opens a proof in a new tab (route app/files/payment-proof: a 60-second signed URL). */
export function proofHref(kind: "fe" | "receipt", id: string): string {
  return `/files/payment-proof/${kind}/${id}`;
}
