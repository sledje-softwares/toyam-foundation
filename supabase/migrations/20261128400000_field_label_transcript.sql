-- =====================================================================
-- D56 amended (user decision 2026-11-28): field operators see the transcript of the files they can see,
-- like the AI description (D54). Raw OCR text, confidence, model, pipeline version and detail reason stay
-- hidden from field users (rule 4 otherwise unchanged).
--
--   * private.file_active_labels() also returns `transcript` (its return type changes, so the function and
--     the view that depends on it are dropped and recreated; grants re-applied).
--   * public.v_field_evidence_labels gains `transcript` (last column). Same rows as before: the ACTIVE labels
--     of the files the caller can see (security invoker over `evidence`, p_evidence_field_r decides the files).
--     The transcript follows the description exactly: both sit on the first row of an LLM answer, so when an
--     office relabel (set_evidence_labels) deactivates the LLM rows, or a new LLM answer is held inactive
--     because a human label exists, field users lose both, exactly as the office evidence / report panels do
--     (they also read description from active labels only).
--   * evidence_labels stays staff-only for direct SELECT (p_labels_read from 20261128300000 unchanged).
-- Pinned by supabase/tests/36_label_transcript.test.sql.
-- =====================================================================

drop view public.v_field_evidence_labels;
drop function private.file_active_labels(uuid);

-- Active labels of one file, without confidence / model / version. Definer so it can read the rows the field
-- user does not select directly; only reachable through v_field_evidence_labels, whose `evidence` rows are
-- already filtered by the caller's RLS (`private` is not exposed by the API).
create function private.file_active_labels(p_evidence_id uuid)
returns table (label_id uuid, category_id uuid, category_code text, category_name text,
               source public.label_source, description text, created_at timestamptz, transcript text)
language sql stable security definer set search_path = '' as $$
    select l.id, l.category_id, c.code, c.name, l.source, l.description, l.created_at, l.transcript
      from public.evidence_labels l
      join public.evidence_categories c on c.id = l.category_id
     where l.evidence_id = p_evidence_id and l.is_active
     order by l.created_at, l.id;
$$;

create view public.v_field_evidence_labels with (security_invoker = true) as
select e.id as evidence_id, e.case_id, l.label_id, l.category_id, l.category_code, l.category_name,
       l.source, l.description, l.created_at, l.transcript
  from public.evidence e
 cross join lateral private.file_active_labels(e.id) l
 where (select public.is_field());

comment on view public.v_field_evidence_labels is
    'D56 (amended 2026-11-28): active labels of the files a field user can see (RLS on evidence), with category, '
    'LLM description and transcript; never confidence, model, version or OCR (rule 4). Empty for staff, who read evidence_labels.';
comment on column public.evidence_labels.transcript is
    'D56: verbatim transcript of a written statement / letter / declaration by the escalation model (LLM rows only, '
    'first row of the answer). Staff in scope read it here; field users read it for their files through '
    'v_field_evidence_labels (active labels only, like the description).';

revoke all on function private.file_active_labels(uuid) from public, anon;
grant execute on function private.file_active_labels(uuid) to authenticated, service_role;
revoke all on public.v_field_evidence_labels from anon, public;
grant select on public.v_field_evidence_labels to authenticated, service_role;
