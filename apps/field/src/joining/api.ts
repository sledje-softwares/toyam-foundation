// D85 joining documents: reads and writes with the FE's own session (RLS; never a service-role key, rule 4). Thin
// adapter, untested here: the logic it feeds lives in view.ts / flow.ts / errors.ts. Online only.
import * as FS from 'expo-file-system/legacy';
import { supabase } from '../lib/supabase';
import { forSignedCopyView, fromFunctionError, fromRpcError, JoiningError, NO_SIGNAL } from './errors';
import type { JoiningServer } from './flow';
import { ONBOARDING_STATUSES, type AgreementRow, type CopyRow, type IdPhotoRow, type JoiningData, type OnboardingStatus } from './types';

/**
 * The FE's joining rows. `withPhotos` false skips the card photos (the case list needs them only while cards are
 * being sent). Null when anything fails (offline, or the D85 migration is not on the server yet): the app then shows
 * no joining card and never blocks cases.
 */
export async function fetchJoining(withPhotos = true): Promise<JoiningData | null> {
  try {
    const [st, ag, cp] = await Promise.all([
      supabase.from('v_fe_onboarding_status').select('status, current_agreement_id').maybeSingle(),
      supabase.from('fe_agreements')
        .select('id, version, page_count, page_code, released_at, withdrawn_at, created_at')
        .order('version', { ascending: false }).limit(20),
      supabase.from('fe_signed_copies')
        .select('id, agreement_id, source, created_at, finished_at, pdf_recorded_at, review_decision, reason, reviewed_at')
        .order('created_at', { ascending: false }).limit(50),
    ]);
    if (st.error || !st.data || ag.error || cp.error) return null;
    const status = (st.data as { status?: unknown }).status;
    if (!ONBOARDING_STATUSES.includes(status as OnboardingStatus)) return null;
    let photos: IdPhotoRow[] = [];
    if (withPhotos || status === 'cards_needed' || status === 'cards_review') {
      const ph = await supabase.from('fe_id_photos')
        .select('id, kind, created_at, decision, reason, reviewed_at')
        .order('created_at', { ascending: false }).limit(60);
      if (ph.error) return null;
      photos = (ph.data ?? []) as IdPhotoRow[];
    }
    return {
      status: status as OnboardingStatus,
      current_agreement_id: ((st.data as { current_agreement_id?: string | null }).current_agreement_id) ?? null,
      photos,
      agreements: (ag.data ?? []) as AgreementRow[],
      copies: (cp.data ?? []) as CopyRow[],
    };
  } catch {
    return null;
  }
}

async function invokeFeFiles(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  let res;
  try {
    res = await supabase.functions.invoke('fe-files', { body });
  } catch {
    throw new JoiningError('transient', 'network', NO_SIGNAL);
  }
  if (res.error) {
    const ctx = (res.error as { context?: { status?: unknown; json?: () => Promise<unknown> } }).context;
    if (!ctx || typeof ctx.status !== 'number') throw fromFunctionError(null, null);
    let payload: unknown = null;
    try {
      payload = await ctx.json?.();
    } catch {
      // body unreadable: classify by status
    }
    throw fromFunctionError(ctx.status, payload);
  }
  const data = res.data as Record<string, unknown> | null;
  if (!data || data.ok !== true || typeof data.url !== 'string') throw new JoiningError('transient', 'bad_reply', NO_SIGNAL);
  return data;
}

export const joiningServer: JoiningServer = {
  async presign(r2Key, mime, size, sha256) {
    const d = await invokeFeFiles({ action: 'upload', r2_key: r2Key, mime, size_bytes: size, sha256 });
    return { url: d.url as string, headers: (d.headers ?? {}) as Record<string, string> };
  },
  async put(url, headers, uri) {
    let res;
    try {
      res = await FS.uploadAsync(url, uri, { httpMethod: 'PUT', headers, uploadType: FS.FileSystemUploadType.BINARY_CONTENT });
    } catch {
      throw new JoiningError('transient', 'network', NO_SIGNAL);
    }
    // expired link, checksum mismatch, 5xx: tried again with a fresh link
    if (res.status < 200 || res.status >= 300) throw new JoiningError('transient', `r2_${res.status}`, 'The upload did not finish. Trying again…');
  },
  async rpc(fn, args) {
    let res;
    try {
      res = await supabase.rpc(fn, args);
    } catch {
      throw new JoiningError('transient', 'network', NO_SIGNAL);
    }
    if (res.error) throw fromRpcError(res.error);
    return res.data;
  },
};

export type ViewKind = 'id_photo' | 'agreement' | 'signed_copy' | 'signed_page';

/** fe-files `view`: a 300 s link. `download` → saved by the phone's browser (Content-Disposition attachment). */
export async function fileLink(kind: ViewKind, id: string, download: boolean): Promise<string> {
  try {
    const d = await invokeFeFiles({ action: 'view', kind, id, download });
    return d.url as string;
  } catch (e) {
    const err = e instanceof JoiningError ? e : new JoiningError('transient', 'network', NO_SIGNAL);
    throw kind === 'signed_copy' ? forSignedCopyView(err) : err;
  }
}
