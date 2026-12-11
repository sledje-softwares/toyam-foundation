-- =====================================================================
-- D86 (2026-12-10), piece C: the poster frame of a cut video file (spec docs/23-recordings.md §4).
--
-- Why a new function: the recording cut job (pipeline-run, services/pipeline/src/recording-cut-job) cannot decode
-- video, so a cut video gets its poster frame by reusing the frame of one of its parts: each part's w512 copy is a
-- frame from the middle of that part (D74). The only path that records an evidence_derivatives row is
-- record_device_derivative(), which is for field callers (auth.uid() = the uploader). The runner works with the
-- service role, so it needs its own, narrow function.
--
-- public.record_recording_cut_frame(p_job_id, p_worker, p_crop_no, p_source_evidence_id, p_storage_path default null)
--   service role only; the job must be running for p_worker (as every runner RPC).
--   Checks: the crop exists and its file is recorded; the file is a video; the source is one of the parts the crop
--   was cut from, not erased, and has a w512 frame whose time (the middle of the part on the recording timeline)
--   lies inside the crop's requested range [start_ms, end_ms).
--   p_storage_path null: nothing is written; returns {done: false, storage_path: <target key>, source_path: <the
--     part's frame key>} so the runner can copy the R2 object first. done: true when the file already has a frame.
--   p_storage_path = the target key (derived/{case}/{cut file sha}/w512-{frame sha}.jpg, the D51 scheme with the
--     same frame bytes): records the row (same sha256 / size / pixel size as the part's frame) and returns
--     {done: true, recorded: true|false, storage_path}. Idempotent. The insert re-queues the file's label job
--     (trigger trg_evidence_derivatives_video_label, D74), which then labels from the frame.
-- Errors: 22023 (not this crop / source / range / key), P0002 (the part has no frame), 55000 (the part is erased).
-- Pinned by supabase/tests/67_recordings_runner.test.sql.
-- =====================================================================
create or replace function public.record_recording_cut_frame(p_job_id uuid, p_worker text, p_crop_no int,
                                                             p_source_evidence_id uuid, p_storage_path text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v      public.recording_cut_jobs := private.lock_running_recording_cut_job(p_job_id, p_worker);
    c      record;
    f      public.evidence;                  -- the crop file
    s      public.evidence;                  -- the source part
    d      public.evidence_derivatives;      -- the part's frame
    v_have public.evidence_derivatives;
    v_mid  numeric;
    v_tgt  text;
    v_new  boolean;
begin
    select * into c from private.recording_cut_crops(v) x where x.crop_no = p_crop_no;
    if not found then
        raise exception 'The crop list has no crop %', p_crop_no using errcode = '22023';
    end if;
    if c.evidence_id is null then
        raise exception 'Crop % has no file yet', p_crop_no using errcode = '22023';
    end if;
    select * into f from public.evidence e where e.id = c.evidence_id;
    if f.evidence_type <> 'video' then
        raise exception 'Only a video crop file has a poster frame' using errcode = '22023';
    end if;
    select * into v_have from public.evidence_derivatives x where x.evidence_id = f.id and x.width = 512;
    if found then
        return jsonb_build_object('done', true, 'recorded', false, 'storage_path', v_have.storage_path);
    end if;
    if p_source_evidence_id is null or c.part_ids is null or not (p_source_evidence_id = any (c.part_ids)) then
        raise exception 'The source is not a part crop % was cut from', p_crop_no using errcode = '22023';
    end if;
    select * into s from public.evidence e where e.id = p_source_evidence_id;
    if s.content_erased_at is not null then
        raise exception 'The source part is erased' using errcode = '55000';
    end if;
    select r.start_ms + r.duration_ms / 2.0 into v_mid
      from private.recording_parts(v.recording_id) r where r.evidence_id = s.id;
    if v_mid is null or v_mid < c.start_ms or v_mid >= c.end_ms then
        raise exception 'The frame of this part is outside crop %', p_crop_no using errcode = '22023';
    end if;
    select * into d from public.evidence_derivatives x where x.evidence_id = s.id and x.width = 512;
    if not found then
        raise exception 'The source part has no poster frame' using errcode = 'P0002';
    end if;
    v_tgt := private.derivative_path(f.case_id, f.sha256, 512, d.sha256);
    if p_storage_path is null then
        return jsonb_build_object('done', false, 'storage_path', v_tgt, 'source_path', d.storage_path);
    end if;
    if p_storage_path <> v_tgt then
        raise exception 'The frame must be stored at %', v_tgt using errcode = '22023';
    end if;
    insert into public.evidence_derivatives (evidence_id, width, storage_path, sha256, size_bytes, pixel_width, pixel_height)
    values (f.id, 512, v_tgt, d.sha256, d.size_bytes, d.pixel_width, d.pixel_height)
    on conflict (evidence_id, width) do nothing;
    v_new := found;
    update public.recording_cut_jobs set updated_at = now() where id = v.id;
    return jsonb_build_object('done', true, 'recorded', v_new, 'storage_path', v_tgt);
end $$;
comment on function public.record_recording_cut_frame(uuid, text, int, uuid, text) is
    'D86: poster frame (w512) of a cut video file = the frame of a part it was cut from whose middle lies inside the '
    'crop; plan (p_storage_path null) then record after the R2 copy. Service role (recording cut runner) only.';
revoke all on function public.record_recording_cut_frame(uuid, text, int, uuid, text) from public, anon, authenticated;
grant execute on function public.record_recording_cut_frame(uuid, text, int, uuid, text) to service_role;
