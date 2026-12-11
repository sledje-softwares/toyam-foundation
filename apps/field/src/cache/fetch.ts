// Network reads for the cache (thin, untested). RLS limits every query to this operator's cases.
import { supabase } from '../lib/supabase';
import { readLabelsWithFallback, type LabelRead, LABEL_COLUMNS } from './labelColumns';
import { EVIDENCE_COLUMNS, readEvidenceWithFallback, type EvidenceRead } from './evidenceColumns';
import type { CaseRow } from '../lib/cases';
import type { ChecklistRow } from '../ui-logic/offline';
import type { OpenTaskRow, RpcErrorLike } from '../ui-logic/taskDone';
import type { TaskDetails } from '../ui-logic/caseScreen';
import { MESSAGE_LIMIT, type OpenTask } from './logic';
import type { ProcState, ServerFile } from '../thread/model';
import type { LocationRow } from '../../../../supabase/functions/_shared/location/line.ts';
import { attachInfo, labelRowsFromView, type CommentRow, type FieldLabelViewRow } from '../thread/info';
import type { CaseHeader, Msg, ThreadFiles } from './caseCache';
import { serverStates } from '../recording/group';
import type { RecordingServerState } from '../recording/types';

export async function fetchCaseList(): Promise<CaseRow[] | null> {
  const { data, error } = await supabase.rpc('field_case_list');
  return error ? null : ((data ?? []) as CaseRow[]);
}

export async function fetchOpenTasks(): Promise<OpenTask[] | null> {
  const { data, error } = await supabase.from('tasks').select('id, case_id, created_at').in('status', ['pending', 'in_progress']);
  if (error) return null;
  return (data ?? []).map((t) => ({ task_id: String(t.id), case_id: String(t.case_id), created_at: String(t.created_at) }));
}

export async function fetchHeader(caseId: string, base: { case_ref: string; title: string | null; insurer_name: string }): Promise<CaseHeader | null> {
  const [c, p, v] = await Promise.all([
    supabase.from('cases').select('policy_no, incident_date, suspicion_summary, insurer_claim_no').eq('id', caseId).maybeSingle(),
    supabase.from('parties').select('role, name, phone, address').eq('case_id', caseId),
    supabase.from('case_field_values').select('field_id, value').eq('case_id', caseId),
  ]);
  if (c.error || !c.data) return null;
  return {
    ...base,
    claim_no: c.data.insurer_claim_no ?? null,
    policy_no: c.data.policy_no ?? null,
    incident_date: c.data.incident_date ?? null,
    suspicion_summary: c.data.suspicion_summary ?? null,
    parties: (p.data ?? []).map((r) => ({ role: String(r.role), name: r.name, phone: r.phone ?? null, address: r.address ?? null })),
    intake_values: (v.data ?? []).map((r) => ({ field_id: String(r.field_id), value: r.value ?? null })),
  };
}

export async function fetchChecklist(caseId: string): Promise<ChecklistRow[] | null> {
  const [list, cats] = await Promise.all([
    supabase.from('v_case_checklist').select('checklist_item_id, description, category_id, is_mandatory, status, evidence_count, position, origin, added_by, task_id').eq('case_id', caseId).order('position'),
    supabase.from('evidence_categories').select('id, code'),
  ]);
  if (list.error) return null;
  const code = new Map((cats.data ?? []).map((c: { id: string; code: string }) => [c.id, c.code]));
  return (list.data ?? []).map((r) => ({
    checklist_item_id: String(r.checklist_item_id), description: r.description ?? '', status: String(r.status),
    evidence_count: Number(r.evidence_count ?? 0), category_code: r.category_id ? code.get(r.category_id) ?? null : null,
    origin: r.origin ?? null, added_by: r.added_by ?? null, task_id: r.task_id ?? null, is_mandatory: r.is_mandatory === true,
  }));
}

export async function fetchMessages(caseId: string): Promise<Msg[] | null> {
  const { data, error } = await supabase
    .from('case_messages')
    .select('id, kind, body, sender_id, created_at, withdrawn_at, client_message_id')
    .eq('case_id', caseId)
    .order('created_at', { ascending: false })
    .limit(MESSAGE_LIMIT);
  return error ? null : ((data ?? []) as Msg[]);
}

const PROC: readonly ProcState[] = ['none', 'pending', 'processing', 'failed', 'done'];

/**
 * Files of the thread's messages (evidence under RLS: own files and files of visible office messages; never
 * staff-only ones), the copy widths the caller can read (p_derivatives_field_r) and the processing state for ✓✓.
 * Plus the office's last read time for blue ✓✓ (case_thread_state). Null when the evidence read fails.
 *
 * D54: the active labels (category name, description, transcript and its English translation (D75), from
 * v_field_evidence_labels since D56;
 * rule 4: never confidence, model or OCR) and the file comments come from two separate reads, so the thread still loads when either is refused or not deployed
 * yet; a failed one keeps the labels / comments of `previous` (the files on screen or in the cache).
 */
const LOCATION_COLUMNS = 'id, capture_source, evidence_type, device_captured_at, latitude, longitude, capture_place, capture_time_source, media_info';
const LOCATION_COLUMNS_OLD = 'id, capture_source, evidence_type, device_captured_at, latitude, longitude, media_info';

type LocationDbRow = {
  id: string; capture_source: string | null; evidence_type: string | null; device_captured_at: string | null;
  latitude: number | null; longitude: number | null; capture_place?: string | null; capture_time_source?: string | null;
  media_info?: { recorded_at?: unknown } | null;
};

function readLocations(caseId: string, cols: string) {
  return supabase.from('evidence').select(cols).eq('case_id', caseId).not('message_id', 'is', null).limit(1000);
}

/** PostgREST answer for a column that is not there yet (42703 / PGRST204). */
const isMissingColumnError = (e: { code?: string; message?: string } | null): boolean =>
  !!e && (e.code === '42703' || e.code === 'PGRST204' || /column .* does not exist/i.test(e.message ?? ''));

/** D79: the evidence columns of the location line (pure). */
export function toLocationRow(r: LocationDbRow): LocationRow {
  const rec = r.media_info?.recorded_at;
  return {
    capture_source: r.capture_source ?? null, evidence_type: r.evidence_type ?? null, device_captured_at: r.device_captured_at ?? null,
    latitude: typeof r.latitude === 'number' ? r.latitude : null, longitude: typeof r.longitude === 'number' ? r.longitude : null,
    capture_place: r.capture_place ?? null, capture_time_source: r.capture_time_source ?? null,
    media_recorded_at: typeof rec === 'string' ? rec : null,
  };
}

export async function fetchThreadFiles(
  caseId: string, previous: readonly ServerFile[] = [], prevStates: readonly RecordingServerState[] = [],
): Promise<ThreadFiles | null> {
  // D80: own deleted files come back too (RLS lets the sender read them, for "Deleted by me"); mergeThread leaves
  // them out of the thread. Before 20261208200000 the read is repeated without deleted_at (nothing deleted).
  const evidence = (columns: string) => supabase
    .from('evidence')
    .select(columns)
    .eq('case_id', caseId)
    .not('message_id', 'is', null)
    .is('withdrawn_at', null)
    .order('created_at', { ascending: true })
    .limit(1000);
  const [ev0, proc, st, lab, com, vid, loc, rec] = await Promise.all([
    evidence(EVIDENCE_COLUMNS),
    supabase.from('v_evidence_processing').select('evidence_id, state').eq('case_id', caseId).limit(2000),
    supabase.rpc('case_thread_state', { p_case_id: caseId }),
    supabase
      .from('v_field_evidence_labels')
      .select(LABEL_COLUMNS)
      .eq('case_id', caseId)
      .limit(5000),
    supabase
      .from('evidence_comments')
      .select('id, evidence_id, body, author_id, created_at, client_comment_id')
      .eq('case_id', caseId)
      .order('created_at', { ascending: true })
      .limit(2000),
    // D74: video durations (evidence.media_info, 20261201100000) in a read of their own, so the thread still loads
    // when the column is not there yet; a failed read keeps the durations of `previous`
    supabase
      .from('evidence')
      .select('id, media_info')
      .eq('case_id', caseId)
      .eq('evidence_type', 'video')
      .not('media_info', 'is', null)
      .limit(1000),
    // D79: the location line's columns in a read of their own (capture_place / capture_time_source arrive with
    // 20261208100000; before that the read is retried without them below)
    readLocations(caseId, LOCATION_COLUMNS),
    // D86: recording columns in a read of their own (20261210110000), so the thread still loads before the migration;
    // a failed read keeps the recording fields of `previous`
    supabase
      .from('evidence')
      .select(RECORDING_COLUMNS)
      .eq('case_id', caseId)
      .not('recording_id', 'is', null)
      .limit(2000),
  ]);
  const ev = await readEvidenceWithFallback(ev0 as EvidenceRead, (cols) => evidence(cols) as unknown as PromiseLike<EvidenceRead>);
  if (ev.error) return null;
  // D75: before 20261202000000 is applied the view has no transcript_en; read the labels again without it
  // D78: and before the `details` column is there, without that first
  const labels = await readLabelsWithFallback(lab as LabelRead, (cols) => supabase.from('v_field_evidence_labels').select(cols).eq('case_id', caseId).limit(5000));
  const state = new Map<string, ProcState>();
  for (const r of (proc.data ?? []) as { evidence_id: string; state: string }[]) {
    state.set(String(r.evidence_id), (PROC as readonly string[]).includes(r.state) ? (r.state as ProcState) : 'none');
  }
  const locRead = isMissingColumnError(loc.error) ? await readLocations(caseId, LOCATION_COLUMNS_OLD) : loc;
  const locations = new Map<string, LocationRow>();
  if (locRead.error) {
    for (const p of previous) if (p.location) locations.set(p.id, p.location);
  } else {
    for (const r of (locRead.data ?? []) as unknown as LocationDbRow[]) locations.set(String(r.id), toLocationRow(r));
  }
  const durations = new Map<string, number>();
  if (vid.error) {
    for (const p of previous) if (typeof p.duration_ms === 'number') durations.set(p.id, p.duration_ms);
  } else {
    for (const r of (vid.data ?? []) as { id: string; media_info: { duration_ms?: unknown } | null }[]) {
      const d = r.media_info?.duration_ms;
      if (typeof d === 'number' && Number.isFinite(d) && d > 0) durations.set(String(r.id), d);
    }
  }
  const recFields = new Map<string, RecordingFields>();
  if (rec.error) {
    for (const p of previous) if (p.recording_id) recFields.set(p.id, pickRecording(p));
  } else {
    for (const r of (rec.data ?? []) as unknown as (RecordingFields & { id: string })[]) recFields.set(String(r.id), pickRecording(r));
  }
  type Row = {
    id: string; message_id: string; evidence_type: string; mime_type: string | null; size_bytes: number | null;
    original_filename: string | null; sha256: string | null; evidence_derivatives: { width: number }[] | null;
    captured_by?: string | null; created_at?: string | null; deleted_at?: string | null;
    task_id?: string | null; capture_source?: string | null; checklist_item_id?: string | null;
  };
  const files: ServerFile[] = ((ev.data ?? []) as unknown as Row[]).map((r) => ({
    id: String(r.id),
    message_id: String(r.message_id),
    evidence_type: String(r.evidence_type),
    mime_type: r.mime_type ?? null,
    size_bytes: r.size_bytes === null || r.size_bytes === undefined ? null : Number(r.size_bytes),
    original_filename: r.original_filename ?? null,
    sha256: r.sha256 ?? null,
    copies: (r.evidence_derivatives ?? []).map((d) => Number(d.width)).sort((a, b) => a - b),
    processing: state.get(String(r.id)) ?? 'none',
    task_id: r.task_id ?? null,
    capture_source: r.capture_source ?? null,
    checklist_item_id: r.checklist_item_id ?? null,
    ...(r.evidence_type === 'video' ? { duration_ms: durations.get(String(r.id)) ?? null } : {}),
    captured_by: r.captured_by ?? null,
    created_at: r.created_at ?? null,
    deleted_at: r.deleted_at ?? null,
    ...(locations.has(String(r.id)) ? { location: locations.get(String(r.id)) } : {}),
    ...(recFields.get(String(r.id)) ?? {}),
  }));
  const recordings = recFields.size === 0 ? [] : await fetchRecordingStates([...new Set([...recFields.values()].map((r) => r.recording_id!))], prevStates);
  const withInfo = attachInfo(
    files,
    labels.error ? null : labelRowsFromView((labels.data ?? []) as unknown as FieldLabelViewRow[]),
    com.error ? null : ((com.data ?? []) as unknown as CommentRow[]),
    previous,
  );
  const row = Array.isArray(st.data) ? (st.data[0] as { staff_last_read_at?: string | null } | undefined) : undefined;
  return { files: withInfo, staff_last_read_at: row?.staff_last_read_at ?? null, recordings };
}

type RecordingFields = Pick<ServerFile, 'recording_id' | 'recording_part' | 'recording_duration_ms' | 'cropped_out_at' | 'content_erased_at'>;
const RECORDING_COLUMNS = 'id, recording_id, recording_part, recording_duration_ms, cropped_out_at, content_erased_at';

const pickRecording = (r: RecordingFields): RecordingFields => ({
  recording_id: r.recording_id ?? null,
  recording_part: typeof r.recording_part === 'number' ? r.recording_part : null,
  recording_duration_ms: typeof r.recording_duration_ms === 'number' ? r.recording_duration_ms : null,
  cropped_out_at: r.cropped_out_at ?? null,
  content_erased_at: r.content_erased_at ?? null,
});

/**
 * D86: the latest crop save and the cut job of each recording (recording_crops / recording_cut_jobs, own rows under
 * RLS). A failed read keeps what was known before (`prev`).
 */
async function fetchRecordingStates(ids: string[], prev: readonly RecordingServerState[]): Promise<RecordingServerState[]> {
  const [c, j] = await Promise.all([
    supabase.from('recording_crops').select('recording_id, crops, client_crop_id, created_at, seq').in('recording_id', ids)
      .order('seq', { ascending: false }).limit(500),
    supabase.from('recording_cut_jobs').select('recording_id, status, due_at').in('recording_id', ids).limit(500),
  ]);
  if (c.error || j.error) return prev.filter((s) => ids.includes(s.recording_id));
  type CropRow = { recording_id: string; crops: unknown; client_crop_id: string | null; created_at: string | null; seq: number | null };
  type JobRow = { recording_id: string; status: string | null; due_at: string | null };
  return serverStates((c.data ?? []) as unknown as CropRow[], (j.data ?? []) as unknown as JobRow[]);
}

/**
 * D81: the insurer's mail files the office shared with this operator (evidence under RLS p_evidence_field_shared_r:
 * capture_source 'email_attachment', shared through one of their tasks, not cancelled), with their copies and active
 * labels (v_field_evidence_labels: categories, AI description, details; never OCR). Not thread files: message_id ''.
 * Null when the read fails; a failed label read keeps the labels of `previous`.
 */
export async function fetchSharedFiles(caseId: string, previous: readonly ServerFile[] = []): Promise<ServerFile[] | null> {
  const ev = await supabase
    .from('evidence')
    .select('id, evidence_type, mime_type, size_bytes, original_filename, sha256, evidence_derivatives(width)')
    .eq('case_id', caseId)
    .eq('capture_source', 'email_attachment')
    .is('withdrawn_at', null)
    .order('server_received_at', { ascending: true })
    .limit(200);
  if (ev.error) return null;
  type Row = {
    id: string; evidence_type: string; mime_type: string | null; size_bytes: number | null; original_filename: string | null;
    sha256: string | null; evidence_derivatives: { width: number }[] | null;
  };
  const rows = (ev.data ?? []) as unknown as Row[];
  if (rows.length === 0) return [];
  const ids = rows.map((r) => String(r.id));
  const lab = await readLabelsWithFallback(
    (await supabase.from('v_field_evidence_labels').select(LABEL_COLUMNS).in('evidence_id', ids).limit(2000)) as LabelRead,
    (cols) => supabase.from('v_field_evidence_labels').select(cols).in('evidence_id', ids).limit(2000),
  );
  const files: ServerFile[] = rows.map((r) => ({
    id: String(r.id), message_id: '', evidence_type: String(r.evidence_type), mime_type: r.mime_type ?? null,
    size_bytes: r.size_bytes === null || r.size_bytes === undefined ? null : Number(r.size_bytes),
    original_filename: r.original_filename ?? null, sha256: r.sha256 ?? null,
    copies: (r.evidence_derivatives ?? []).map((d) => Number(d.width)).sort((a, b) => a - b), processing: 'done',
  }));
  return attachInfo(files, lab.error ? null : labelRowsFromView((lab.data ?? []) as unknown as FieldLabelViewRow[]), [], previous);
}

/** A short evidence-view link (original, inline) to open a file in the system viewer (D81 PDFs). Null when refused / offline. */
export async function fetchFileLink(evidenceId: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.functions.invoke('evidence-view', {
      body: { evidence_ids: [evidenceId], variant: 'original', disposition: 'inline' },
    });
    if (error) return null;
    const f = ((data as { files?: unknown } | null)?.files as Record<string, unknown>[] | undefined)?.[0];
    return f && typeof f.url === 'string' ? f.url : null;
  } catch {
    return null;
  }
}

/** mark_thread_read(p_case_id): the thread is on screen (gap 9). Best effort; false when it did not go. */
export async function markThreadRead(caseId: string): Promise<boolean> {
  try {
    const { error } = await supabase.rpc('mark_thread_read', { p_case_id: caseId });
    return !error;
  } catch {
    return false;
  }
}

/** This operator's open tasks on one case (RLS: p_tasks_field_r, own tasks only). */
export async function fetchCaseOpenTasks(caseId: string): Promise<OpenTaskRow[] | null> {
  const { data, error } = await supabase
    .from('tasks')
    .select('id, title, status, created_at')
    .eq('case_id', caseId)
    .in('status', ['pending', 'in_progress']);
  if (error) return null;
  return (data ?? []).map((t) => ({ id: String(t.id), title: String(t.title), status: String(t.status), created_at: String(t.created_at) }));
}

/**
 * This operator's tasks on one case with what the task card shows (RLS p_tasks_field_r: own tasks only; rule 4: the
 * task's own title, due date, instructions, reason and location, nothing else).
 */
export async function fetchCaseTasks(caseId: string): Promise<TaskDetails[] | null> {
  const cols = 'id, title, status, created_at, due_at, instructions, reason, location_text';
  const read = (c: string) => supabase.from('tasks').select(c).eq('case_id', caseId);
  // D84: the task's intention; read again without it before 20261208600000 is applied
  let res = await read(`${cols}, intention`);
  if (res.error && /intention/.test(res.error.message ?? '')) res = await read(cols);
  const { data, error } = res as { data: Record<string, unknown>[] | null; error: unknown };
  if (error) return null;
  return (data ?? []).map((t) => ({
    id: String(t.id), title: String(t.title), status: String(t.status), created_at: String(t.created_at),
    due_at: t.due_at ? String(t.due_at) : null, instructions: (t.instructions as string | null) ?? null, reason: (t.reason as string | null) ?? null,
    location_text: (t.location_text as string | null) ?? null, intention: typeof t.intention === 'string' ? t.intention : null,
  }));
}

/** complete_field_task(p_task_id): online only, never queued (docs/11 "Mark task done"). Null = done. */
export async function completeTask(taskId: string): Promise<RpcErrorLike | null> {
  try {
    const { error } = await supabase.rpc('complete_field_task', { p_task_id: taskId });
    return error ? { code: error.code, message: error.message } : null;
  } catch (e) {
    return { code: null, message: e instanceof Error ? e.message : 'Network request failed' };
  }
}

/** D82: files of mine on this task that reached the server (my_task_upload_count). Null = unknown. */
export async function fetchTaskUploadCount(taskId: string): Promise<number | null> {
  try {
    const { data, error } = await supabase.rpc('my_task_upload_count', { p_task_id: taskId });
    return error || typeof data !== 'number' ? null : data;
  } catch {
    return null;
  }
}

/** add_field_checklist_item: online only, never queued. Returns null when added (also when the id was already used). */
export async function addChecklistItem(taskId: string, description: string, clientItemId: string): Promise<RpcErrorLike | null> {
  try {
    const { error } = await supabase.rpc('add_field_checklist_item', { p_task_id: taskId, p_description: description, p_client_item_id: clientItemId });
    return error ? { code: error.code, message: error.message } : null;
  } catch (e) {
    return { code: null, message: e instanceof Error ? e.message : 'Network request failed' };
  }
}

export async function removeChecklistItem(itemId: string): Promise<RpcErrorLike | null> {
  try {
    const { error } = await supabase.rpc('remove_field_checklist_item', { p_item_id: itemId });
    return error ? { code: error.code, message: error.message } : null;
  } catch (e) {
    return { code: null, message: e instanceof Error ? e.message : 'Network request failed' };
  }
}
