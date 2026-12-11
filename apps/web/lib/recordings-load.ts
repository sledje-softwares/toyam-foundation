/**
 * D86 server reads: crop saves and cut jobs of a case, and the "in use" retry. Everything here works before the D86
 * migration is on a database: a missing table or column gives no recordings (and the old read) instead of an error.
 */
import type { createClient } from "@/lib/supabase/server";
import { isMissingColumn } from "./evidence-item";
import { buildMeta, type RecordingMeta } from "./recordings";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** A file is "in use" when it is not withdrawn, not deleted and not cropped out. The read repeats without `cropped_out_at` while the column is missing. */
export async function withCroppedOutFilter<R extends { error: { code?: string | null; message?: string | null } | null }>(
  run: (excludeCropped: boolean) => PromiseLike<R>,
): Promise<R> {
  const r = await run(true);
  return isMissingColumn(r.error, "cropped_out_at") ? run(false) : r;
}

/** Latest crop save and cut job per recording of the case; empty when D86 is not in the database yet or nothing was cropped. */
export async function loadRecordingMeta(supabase: Supabase, caseId: string): Promise<Map<string, RecordingMeta>> {
  const [crops, jobs] = await Promise.all([
    supabase.from("recording_crops").select("recording_id, seq, crops, total_ms, kept_ms").eq("case_id", caseId).order("seq", { ascending: false }).limit(500),
    supabase.from("recording_cut_jobs").select("id, recording_id, status, due_at, erased_at, last_error").eq("case_id", caseId).limit(500),
  ]);
  return buildMeta(crops.error ? [] : crops.data, jobs.error ? [] : jobs.data);
}

/** Evidence columns of a recording part; selects add these and retry without them when missing. */
export const RECORDING_COLS = " recording_id, recording_part, recording_duration_ms, cropped_out_at,";
export const recordingColsMissing = (e: { code?: string | null; message?: string | null } | null | undefined) =>
  ["recording_id", "recording_part", "recording_duration_ms", "cropped_out_at"].some((c) => isMissingColumn(e, c));
