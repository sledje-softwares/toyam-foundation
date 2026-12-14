-- =====================================================================
-- D85 (2026-12-10, revised 2026-12-14): field operator joining agreement, signed on paper. Piece A (database).
-- Spec: docs/22-fe-agreement.md, section "Build contract for pieces A and B" (names below are binding).
--
--   1. Tables (public, RLS on, never deleted, no direct writes for API roles; all writes through the functions):
--        fe_id_photos            Aadhaar front / back and PAN photos of an FE. Review (decision / reason /
--                                reviewed_*) and device OCR (ocr_*) are set once. "Ask again" = set-once
--                                rejection on the old row + a new row (nothing overwritten).
--        fe_agreement_details    append-only confirmations of the details read from the cards (newest = current).
--                                No full Aadhaar: only the last 4 digits; any 12-digit run is refused.
--        fe_agreement_templates  agreement template versions (key, version, active, layout); loaded by the service
--                                role (load_fe_agreement_template), one active per key; layout never edited.
--        fe_agreements           one row per generated agreement version; release and withdraw are set once.
--        fe_signed_copies        one row per attempt to send back a signed copy (page_photos | scanned_pdf |
--                                office_upload). Its PDF (r2_key / sha256 / size_bytes / mime) and the review are
--                                set once. The row id is the client's copy id (it is part of the R2 keys).
--        fe_signed_pages         per page photo of a page_photos copy (unique copy + page_no).
--        fe_signed_copy_jobs     compile queue (pipeline-run job source fe_signed_copy), like compiled_pdf_jobs.
--   2. Readers: admin + orchestrator all rows (private.fe_is_reviewer()); the FE their own rows (fe_agreements only
--      once released); office employees nothing. Templates: admin + orchestrator.
--   3. View public.v_fe_onboarding_status (security invoker over the definer helper private.fe_onboarding_rows()):
--      every staff role reads every field profile's status, the FE their own row. No files, names of cards or
--      numbers. Status, first match wins: active > signed_review > awaiting_signed_copy > details_needed >
--      cards_review > cards_needed.
--   4. Functions: FE (record_fe_id_photo, record_fe_id_ocr, start_fe_signed_copy, record_fe_signed_page,
--      finish_fe_signed_copy), reviewer (review_fe_id_photo, confirm_fe_details, create_fe_agreement,
--      release_fe_agreement, withdraw_fe_agreement, record_office_signed_copy, review_fe_signed_copy), files for the
--      fe-files edge function (fe_upload_allowed, fe_file_for_view (security invoker)), service role (job API and
--      load_fe_agreement_template). Errors carry a machine-readable code in HINT. Every call that changes
--      something writes audit_log (FE_* actions; no card numbers or details values in the audit rows).
--   5. R2 keys (bucket toyam-evidence), checked exactly against the caller / target user, kind and SHA-256:
--        people/{uid}/id/{kind}-{sha}.{jpg|png}
--        people/{uid}/agreement/{sha}.pdf
--        people/{uid}/signed/{copy_id}/page-{k}-{sha}.{jpg|png}
--        people/{uid}/signed/{copy_id}/{sha}.pdf
--   6. private.wake_pipeline(): also wakes for due / running fe_signed_copy_jobs (redefined from 20261210110000;
--      every earlier wake condition kept). The pg_cron sweep `pipeline-sweep` (20261203000000) calls it every 5 min.
-- Pinned by supabase/tests/71_fe_agreement.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Small helpers (private)
-- ---------------------------------------------------------------------
-- Admin or orchestrator (the readers and reviewers of D85). The only place holding that role list.
create or replace function private.fe_is_reviewer() returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(private.current_user_role() in ('admin', 'orchestrator'), false);
$$;
revoke all on function private.fe_is_reviewer() from public, anon;
grant execute on function private.fe_is_reviewer() to authenticated, service_role;

create or replace function private.fe_require_reviewer() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
    if (select auth.uid()) is null or not private.fe_is_reviewer() then
        raise exception 'Only an admin or an orchestrator can do this' using errcode = '42501', hint = 'not_reviewer';
    end if;
    return (select auth.uid());
end $$;

create or replace function private.fe_require_field() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
    if (select auth.uid()) is null or private.current_user_role() is distinct from 'field' then
        raise exception 'Only a field operator can do this' using errcode = '42501', hint = 'not_field';
    end if;
    return (select auth.uid());
end $$;

-- Digits of other scripts (Devanagari, full width) mapped to ASCII, so the 12-digit refusal cannot be dodged.
create or replace function private.fe_ascii_digits(p text) returns text
language sql immutable set search_path = '' as $$
    select translate(coalesce(p, ''), '०१२३४५६७८९０１２３４５６７８９', '01234567890123456789');
$$;

-- True when the text holds 12 digits in a row, or an Aadhaar written as 4 + 4 + 4 with single separators.
create or replace function private.fe_has_aadhaar_run(p text) returns boolean
language sql immutable set search_path = '' as $$
    select private.fe_ascii_digits(p) ~ '[0-9]{12}'
        or private.fe_ascii_digits(p) ~ '[0-9]{4}[[:space:]./_-]+[0-9]{4}[[:space:]./_-]+[0-9]{4}';
$$;

create or replace function private.fe_ext_for_mime(p_mime text) returns text
language sql immutable set search_path = '' as $$
    select case p_mime when 'image/jpeg' then 'jpg' when 'image/png' then 'png' when 'application/pdf' then 'pdf' end;
$$;

create or replace function private.fe_audit(p_action text, p_table text, p_id uuid, p_data jsonb) returns void
language sql security definer set search_path = '' as $$
    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values ((select auth.uid()), p_action, p_table, p_id, null, p_data);
$$;

create or replace function private.fe_notify(p_user_id uuid, p_kind text, p_title text, p_body text, p_dedupe text)
returns void
language sql security definer set search_path = '' as $$
    insert into public.notifications (user_id, kind, case_id, title, body, dedupe_key)
    values (p_user_id, p_kind, null, left(p_title, 300), left(p_body, 1000), p_dedupe)
    on conflict (user_id, dedupe_key) where dedupe_key is not null and read_at is null do nothing;
$$;

create or replace function private.fe_notify_reviewers(p_kind text, p_title text, p_body text, p_dedupe text)
returns void
language sql security definer set search_path = '' as $$
    insert into public.notifications (user_id, kind, case_id, title, body, dedupe_key)
    select p.id, p_kind, null, left(p_title, 300), left(p_body, 1000), p_dedupe
      from public.profiles p
     where p.is_active and p.role in ('admin', 'orchestrator')
    on conflict (user_id, dedupe_key) where dedupe_key is not null and read_at is null do nothing;
$$;

-- Reason of an "ask again" / withdraw: 3-300 characters, no control characters.
create or replace function private.fe_reason(p_reason text, p_required boolean) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
begin
    if v = '' and not p_required then
        return null;
    end if;
    if char_length(v) not between 3 and 300 then
        raise exception 'The reason must be 3 to 300 characters' using errcode = '22023', hint = 'bad_reason';
    end if;
    if v ~ '[[:cntrl:]]' then
        raise exception 'The reason contains control characters' using errcode = '22023', hint = 'bad_reason';
    end if;
    return v;
end $$;

revoke all on function private.fe_require_reviewer(), private.fe_require_field(), private.fe_ascii_digits(text),
    private.fe_has_aadhaar_run(text), private.fe_ext_for_mime(text), private.fe_audit(text, text, uuid, jsonb),
    private.fe_notify(uuid, text, text, text, text), private.fe_notify_reviewers(text, text, text, text),
    private.fe_reason(text, boolean)
    from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------
create table public.fe_id_photos (
    id                uuid        primary key default gen_random_uuid(),
    user_id           uuid        not null references public.profiles(id),
    kind              text        not null check (kind in ('aadhaar_front', 'aadhaar_back', 'pan')),
    r2_key            text        not null unique,
    sha256            text        not null check (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes        bigint      not null check (size_bytes between 1 and 20971520),
    mime              text        not null check (mime in ('image/jpeg', 'image/png')),
    client_photo_id   uuid        not null unique,
    consent_at        timestamptz,                                  -- on the FE's first photo (DPDP consent)
    created_at        timestamptz not null default now(),
    ocr_text          text        check (ocr_text is null or char_length(ocr_text) <= 20000),
    ocr_blocks        jsonb       check (ocr_blocks is null or jsonb_typeof(ocr_blocks) = 'array'),
    ocr_source_width  int         check (ocr_source_width is null or ocr_source_width between 1 and 20000),
    ocr_at            timestamptz,
    reviewed_at       timestamptz,
    reviewed_by       uuid        references public.profiles(id),
    decision          text        check (decision in ('accepted', 'ask_again')),
    reason            text        check (reason is null or char_length(reason) between 3 and 300),
    unique (user_id, sha256),
    check ((reviewed_at is null) = (decision is null) and (reviewed_at is null) = (reviewed_by is null)),
    check (decision is distinct from 'ask_again' or reason is not null),
    check (reason is null or decision is not null),
    check ((ocr_at is null) = (ocr_text is null))
);
create index ix_fe_id_photos_user on public.fe_id_photos (user_id, kind, created_at desc);
create index ix_fe_id_photos_reviewed_by on public.fe_id_photos (reviewed_by) where reviewed_by is not null;
comment on table public.fe_id_photos is
    'D85: Aadhaar front / back and PAN photos of a field operator (R2 people/{uid}/id/…). Review and device OCR '
    'set once; never deleted. Current photo of a kind = the one not asked again. Written by record_fe_id_photo(), '
    'record_fe_id_ocr(), review_fe_id_photo() only. Readers: admin + orchestrator, the FE (own).';

create table public.fe_agreement_details (
    id                    uuid        primary key default gen_random_uuid(),
    user_id               uuid        not null references public.profiles(id),
    full_name             text        not null check (char_length(full_name) between 2 and 120),
    father_or_spouse_name text        check (father_or_spouse_name is null or char_length(father_or_spouse_name) between 2 and 120),
    address               text        not null check (char_length(address) between 5 and 500),
    dob                   date        not null,
    pan_no                text        not null check (pan_no ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
    aadhaar_last4         text        not null check (aadhaar_last4 ~ '^[0-9]{4}$'),
    start_date            date,
    confirmed_by          uuid        not null references public.profiles(id),
    created_at            timestamptz not null default now(),
    seq                   bigint      generated always as identity unique,  -- order of confirmations (newest = current)
    -- rule 7 (amended narrowly by D85): never a full Aadhaar number in a column
    check (not private.fe_has_aadhaar_run(full_name) and not private.fe_has_aadhaar_run(father_or_spouse_name)
           and not private.fe_has_aadhaar_run(address))
);
create index ix_fe_agreement_details_user on public.fe_agreement_details (user_id, seq desc);
create index ix_fe_agreement_details_confirmed_by on public.fe_agreement_details (confirmed_by);
comment on table public.fe_agreement_details is
    'D85: details confirmed by the reviewer from the cards (append-only; newest row is current). Only the last 4 '
    'Aadhaar digits; any 12-digit run refused. Written by confirm_fe_details() only.';

create table public.fe_agreement_templates (
    id        uuid        primary key default gen_random_uuid(),
    key       text        not null check (key ~ '^[a-z0-9][a-z0-9_-]{1,60}$'),
    version   int         not null check (version between 1 and 10000),
    active    boolean     not null default false,
    layout    jsonb       not null check (jsonb_typeof(layout) = 'object'),
    loaded_at timestamptz not null default now(),
    unique (key, version)
);
create unique index ux_fe_agreement_templates_active on public.fe_agreement_templates (key) where active;
comment on table public.fe_agreement_templates is
    'D85: agreement templates (config/agreements/*.yaml), loaded by load_fe_agreement_template() (service role). '
    'Change the YAML and reload; the layout of a loaded version is never edited. Readers: admin + orchestrator.';

create table public.fe_agreements (
    id               uuid        primary key default gen_random_uuid(),
    user_id          uuid        not null references public.profiles(id),
    version          int         not null check (version between 1 and 1000),
    template_key     text        not null,
    template_version int         not null,
    details_id       uuid        not null references public.fe_agreement_details(id),
    page_count       int         not null check (page_count between 1 and 60),
    page_code        text        not null check (char_length(page_code) between 3 and 120),
    r2_key           text        not null unique,
    sha256           text        not null check (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes       bigint      not null check (size_bytes between 1 and 26214400),
    mime             text        not null default 'application/pdf' check (mime = 'application/pdf'),
    generated_by     uuid        not null references public.profiles(id),
    created_at       timestamptz not null default now(),
    released_at      timestamptz,
    released_by      uuid        references public.profiles(id),
    withdrawn_at     timestamptz,
    withdrawn_by     uuid        references public.profiles(id),
    withdraw_reason  text        check (withdraw_reason is null or char_length(withdraw_reason) between 3 and 300),
    unique (user_id, version),
    foreign key (template_key, template_version) references public.fe_agreement_templates (key, version),
    check ((released_at is null) = (released_by is null)),
    check ((withdrawn_at is null) = (withdrawn_by is null) and (withdrawn_at is null) = (withdraw_reason is null))
);
create index ix_fe_agreements_user on public.fe_agreements (user_id, version desc);
create index ix_fe_agreements_details on public.fe_agreements (details_id);
create index ix_fe_agreements_template on public.fe_agreements (template_key, template_version);
create index ix_fe_agreements_generated_by on public.fe_agreements (generated_by);
create index ix_fe_agreements_released_by on public.fe_agreements (released_by) where released_by is not null;
create index ix_fe_agreements_withdrawn_by on public.fe_agreements (withdrawn_by) where withdrawn_by is not null;
comment on table public.fe_agreements is
    'D85: generated agreement versions (R2 people/{uid}/agreement/{sha}.pdf). The FE reads a version only once '
    'released. Release and withdraw are set once. Written by create / release / withdraw_fe_agreement() only.';

create table public.fe_signed_copies (
    id              uuid        primary key,                        -- = client_copy_id (part of the R2 keys)
    agreement_id    uuid        not null references public.fe_agreements(id),
    user_id         uuid        not null references public.profiles(id),   -- the FE (= the agreement's user)
    source          text        not null check (source in ('page_photos', 'scanned_pdf', 'office_upload')),
    client_copy_id  uuid        not null unique,
    uploaded_by     uuid        not null references public.profiles(id),
    created_at      timestamptz not null default now(),
    finished_at     timestamptz,
    r2_key          text        unique,                             -- the scanned / uploaded / compiled PDF
    sha256          text        check (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes      bigint      check (size_bytes between 1 and 26214400),
    mime            text        check (mime = 'application/pdf'),
    pdf_recorded_at timestamptz,
    review_decision text        check (review_decision in ('accepted', 'ask_again')),
    reason          text        check (reason is null or char_length(reason) between 3 and 300),
    reviewed_by     uuid        references public.profiles(id),
    reviewed_at     timestamptz,
    check (id = client_copy_id),
    check ((r2_key is null) = (sha256 is null) and (r2_key is null) = (size_bytes is null)
           and (r2_key is null) = (mime is null) and (r2_key is null) = (pdf_recorded_at is null)),
    check ((reviewed_at is null) = (review_decision is null) and (reviewed_at is null) = (reviewed_by is null)),
    check (review_decision is distinct from 'ask_again' or reason is not null),
    check (reason is null or review_decision is not null),
    check (review_decision is null or finished_at is not null),
    check (source = 'page_photos' or finished_at is null or r2_key is not null),
    check (source <> 'office_upload' or finished_at is not null)
);
create index ix_fe_signed_copies_agreement on public.fe_signed_copies (agreement_id, created_at);
create index ix_fe_signed_copies_user on public.fe_signed_copies (user_id);
create index ix_fe_signed_copies_uploaded_by on public.fe_signed_copies (uploaded_by);
create index ix_fe_signed_copies_reviewed_by on public.fe_signed_copies (reviewed_by) where reviewed_by is not null;
comment on table public.fe_signed_copies is
    'D85: attempts to send back the signed agreement (page photos, scanned PDF, office upload). PDF and review set '
    'once; never deleted. Written by start / finish_fe_signed_copy(), record_office_signed_copy(), '
    'review_fe_signed_copy(), record_fe_signed_copy_pdf() only.';

create table public.fe_signed_pages (
    id          uuid        primary key default gen_random_uuid(),
    copy_id     uuid        not null references public.fe_signed_copies(id),
    user_id     uuid        not null references public.profiles(id),
    page_no     int         not null check (page_no between 1 and 60),
    r2_key      text        not null unique,
    sha256      text        not null check (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes  bigint      not null check (size_bytes between 1 and 20971520),
    mime        text        not null check (mime in ('image/jpeg', 'image/png')),
    code_read   text        check (code_read is null or char_length(code_read) <= 200),
    created_at  timestamptz not null default now(),
    unique (copy_id, page_no),
    unique (copy_id, sha256)
);
create index ix_fe_signed_pages_user on public.fe_signed_pages (user_id);
comment on table public.fe_signed_pages is
    'D85: page photos of a page_photos signed copy (R2 people/{uid}/signed/{copy}/page-{k}-{sha}.jpg). Insert-only. '
    'Written by record_fe_signed_page() only.';

create table public.fe_signed_copy_jobs (
    id           uuid        primary key default gen_random_uuid(),
    copy_id      uuid        not null unique references public.fe_signed_copies(id),
    user_id      uuid        not null references public.profiles(id),
    status       text        not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'skipped')),
    attempts     int         not null default 0 check (attempts >= 0),
    max_attempts int         not null default 3 check (max_attempts between 1 and 10),
    run_after    timestamptz not null default now(),
    lease_until  timestamptz,
    worker       text        check (char_length(worker) <= 100),
    error        text        check (char_length(error) <= 300),
    created_at   timestamptz not null default now(),
    started_at   timestamptz,
    finished_at  timestamptz,
    check ((status = 'running') = (lease_until is not null))
);
create index ix_fe_signed_copy_jobs_queue on public.fe_signed_copy_jobs (run_after) where status in ('queued', 'running');
create index ix_fe_signed_copy_jobs_user on public.fe_signed_copy_jobs (user_id);
comment on table public.fe_signed_copy_jobs is
    'D85: compile jobs (pipeline-run source fe_signed_copy): page photos of a signed copy -> one PDF. Written by '
    'finish_fe_signed_copy() and the service-role job functions only.';

-- ---------------------------------------------------------------------
-- 2. Immutability: never deleted / truncated; core columns fixed; set-once columns change only from null
-- ---------------------------------------------------------------------
-- tg_argv[0]: comma-separated set-once columns (may change once, from null); tg_argv[1]: freely mutable columns.
create or replace function private.fe_row_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
    v_once text[] := string_to_array(coalesce(tg_argv[0], ''), ',');
    v_mut  text[] := string_to_array(coalesce(tg_argv[1], ''), ',');
    v_old  jsonb;
    v_new  jsonb;
    k      text;
begin
    if tg_op = 'DELETE' then
        raise exception '% rows are never deleted', tg_table_name using errcode = '42501';
    end if;
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
    for k in select jsonb_object_keys(v_new) loop
        if (v_old -> k) is distinct from (v_new -> k) then
            if k = any (v_mut) then
                continue;
            elsif k = any (v_once) and (v_old -> k) = 'null'::jsonb then
                continue;
            end if;
            raise exception '%.% cannot be changed', tg_table_name, k using errcode = '42501';
        end if;
    end loop;
    return new;
end $$;

create or replace function private.fe_no_truncate() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception '% cannot be truncated', tg_table_name using errcode = '42501';
end $$;

-- Server time on insert (rule 3)
create or replace function private.fe_set_created_at() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.created_at := now();
    return new;
end $$;

create trigger trg_fe_id_photos_guard before update or delete on public.fe_id_photos
    for each row execute function private.fe_row_guard(
        'ocr_text,ocr_blocks,ocr_source_width,ocr_at,reviewed_at,reviewed_by,decision,reason', '');
create trigger trg_fe_agreement_details_guard before update or delete on public.fe_agreement_details
    for each row execute function private.fe_row_guard('', '');
create trigger trg_fe_agreement_templates_guard before update or delete on public.fe_agreement_templates
    for each row execute function private.fe_row_guard('', 'active');
create trigger trg_fe_agreements_guard before update or delete on public.fe_agreements
    for each row execute function private.fe_row_guard(
        'released_at,released_by,withdrawn_at,withdrawn_by,withdraw_reason', '');
create trigger trg_fe_signed_copies_guard before update or delete on public.fe_signed_copies
    for each row execute function private.fe_row_guard(
        'finished_at,r2_key,sha256,size_bytes,mime,pdf_recorded_at,review_decision,reason,reviewed_by,reviewed_at', '');
create trigger trg_fe_signed_pages_guard before update or delete on public.fe_signed_pages
    for each row execute function private.fe_row_guard('', '');
create trigger trg_fe_signed_copy_jobs_guard before update or delete on public.fe_signed_copy_jobs
    for each row execute function private.fe_row_guard(
        '', 'status,attempts,run_after,lease_until,worker,error,started_at,finished_at');

create trigger trg_fe_id_photos_created before insert on public.fe_id_photos
    for each row execute function private.fe_set_created_at();
create trigger trg_fe_agreement_details_created before insert on public.fe_agreement_details
    for each row execute function private.fe_set_created_at();
create trigger trg_fe_agreements_created before insert on public.fe_agreements
    for each row execute function private.fe_set_created_at();
create trigger trg_fe_signed_copies_created before insert on public.fe_signed_copies
    for each row execute function private.fe_set_created_at();
create trigger trg_fe_signed_pages_created before insert on public.fe_signed_pages
    for each row execute function private.fe_set_created_at();
create trigger trg_fe_signed_copy_jobs_created before insert on public.fe_signed_copy_jobs
    for each row execute function private.fe_set_created_at();

-- a copy belongs to its agreement's FE; a page / job to its copy's FE
create or replace function private.fe_owner_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_table_name = 'fe_signed_copies' then
        if not exists (select 1 from public.fe_agreements a where a.id = new.agreement_id and a.user_id = new.user_id) then
            raise exception 'A signed copy belongs to its agreement''s field operator' using errcode = '23514';
        end if;
    elsif not exists (select 1 from public.fe_signed_copies c where c.id = new.copy_id and c.user_id = new.user_id) then
        raise exception 'A page / job belongs to its copy''s field operator' using errcode = '23514';
    end if;
    return new;
end $$;
create trigger trg_fe_signed_copies_owner before insert on public.fe_signed_copies
    for each row execute function private.fe_owner_check();
create trigger trg_fe_signed_pages_owner before insert on public.fe_signed_pages
    for each row execute function private.fe_owner_check();
create trigger trg_fe_signed_copy_jobs_owner before insert on public.fe_signed_copy_jobs
    for each row execute function private.fe_owner_check();

create trigger trg_fe_id_photos_no_truncate before truncate on public.fe_id_photos
    for each statement execute function private.fe_no_truncate();
create trigger trg_fe_agreement_details_no_truncate before truncate on public.fe_agreement_details
    for each statement execute function private.fe_no_truncate();
create trigger trg_fe_agreement_templates_no_truncate before truncate on public.fe_agreement_templates
    for each statement execute function private.fe_no_truncate();
create trigger trg_fe_agreements_no_truncate before truncate on public.fe_agreements
    for each statement execute function private.fe_no_truncate();
create trigger trg_fe_signed_copies_no_truncate before truncate on public.fe_signed_copies
    for each statement execute function private.fe_no_truncate();
create trigger trg_fe_signed_pages_no_truncate before truncate on public.fe_signed_pages
    for each statement execute function private.fe_no_truncate();
create trigger trg_fe_signed_copy_jobs_no_truncate before truncate on public.fe_signed_copy_jobs
    for each statement execute function private.fe_no_truncate();

revoke all on function private.fe_row_guard(), private.fe_no_truncate(), private.fe_set_created_at(),
    private.fe_owner_check() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. RLS and grants (no direct writes for anon / authenticated / service_role)
-- ---------------------------------------------------------------------
alter table public.fe_id_photos           enable row level security;
alter table public.fe_agreement_details   enable row level security;
alter table public.fe_agreement_templates enable row level security;
alter table public.fe_agreements          enable row level security;
alter table public.fe_signed_copies       enable row level security;
alter table public.fe_signed_pages        enable row level security;
alter table public.fe_signed_copy_jobs    enable row level security;

create policy p_fe_id_photos_r on public.fe_id_photos for select to authenticated
    using ((select private.fe_is_reviewer()) or (user_id = (select auth.uid()) and (select public.is_field())));
create policy p_fe_agreement_details_r on public.fe_agreement_details for select to authenticated
    using ((select private.fe_is_reviewer()) or (user_id = (select auth.uid()) and (select public.is_field())));
create policy p_fe_agreement_templates_r on public.fe_agreement_templates for select to authenticated
    using ((select private.fe_is_reviewer()));
create policy p_fe_agreements_r on public.fe_agreements for select to authenticated
    using ((select private.fe_is_reviewer())
           or (user_id = (select auth.uid()) and (select public.is_field()) and released_at is not null));
create policy p_fe_signed_copies_r on public.fe_signed_copies for select to authenticated
    using ((select private.fe_is_reviewer()) or (user_id = (select auth.uid()) and (select public.is_field())));
create policy p_fe_signed_pages_r on public.fe_signed_pages for select to authenticated
    using ((select private.fe_is_reviewer()) or (user_id = (select auth.uid()) and (select public.is_field())));
create policy p_fe_signed_copy_jobs_r on public.fe_signed_copy_jobs for select to authenticated
    using ((select private.fe_is_reviewer()) or (user_id = (select auth.uid()) and (select public.is_field())));

comment on policy p_fe_id_photos_r on public.fe_id_photos is 'D85: admin + orchestrator; the FE their own; office nothing';
comment on policy p_fe_agreement_details_r on public.fe_agreement_details is 'D85: admin + orchestrator; the FE their own; office nothing';
comment on policy p_fe_agreement_templates_r on public.fe_agreement_templates is 'D85: admin + orchestrator';
comment on policy p_fe_agreements_r on public.fe_agreements is 'D85: admin + orchestrator; the FE their own once released; office nothing';
comment on policy p_fe_signed_copies_r on public.fe_signed_copies is 'D85: admin + orchestrator; the FE their own; office nothing';
comment on policy p_fe_signed_pages_r on public.fe_signed_pages is 'D85: admin + orchestrator; the FE their own; office nothing';
comment on policy p_fe_signed_copy_jobs_r on public.fe_signed_copy_jobs is 'D85: admin + orchestrator; the FE their own; office nothing';

revoke all on public.fe_id_photos, public.fe_agreement_details, public.fe_agreement_templates, public.fe_agreements,
    public.fe_signed_copies, public.fe_signed_pages, public.fe_signed_copy_jobs
    from anon, public, authenticated, service_role;
grant select on public.fe_id_photos, public.fe_agreement_details, public.fe_agreement_templates, public.fe_agreements,
    public.fe_signed_copies, public.fe_signed_pages, public.fe_signed_copy_jobs
    to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. Status (derived, never typed)
-- ---------------------------------------------------------------------
-- Kinds with a current photo (the newest not asked again) and how many of those are accepted.
create or replace function private.fe_card_counts(p_user_id uuid, out current_kinds int, out accepted_kinds int)
language sql stable security definer set search_path = '' as $$
    select count(*)::int, count(*) filter (where c.decision = 'accepted')::int
      from (select distinct on (p.kind) p.kind, p.decision
              from public.fe_id_photos p
             where p.user_id = p_user_id and p.decision is distinct from 'ask_again'
             order by p.kind, p.created_at desc, p.id desc) c;
$$;

create or replace function private.fe_status(p_user_id uuid) returns text
language sql stable security definer set search_path = '' as $$
    select case
        when exists (select 1 from public.fe_signed_copies c join public.fe_agreements a on a.id = c.agreement_id
                      where a.user_id = p_user_id and a.withdrawn_at is null and c.review_decision = 'accepted')
            then 'active'
        when exists (select 1 from public.fe_signed_copies c join public.fe_agreements a on a.id = c.agreement_id
                      where a.user_id = p_user_id and a.withdrawn_at is null
                        and c.finished_at is not null and c.review_decision is null)
            then 'signed_review'
        when exists (select 1 from public.fe_agreements a
                      where a.user_id = p_user_id and a.released_at is not null and a.withdrawn_at is null)
            then 'awaiting_signed_copy'
        when (select k.accepted_kinds from private.fe_card_counts(p_user_id) k) = 3 then 'details_needed'
        when (select k.current_kinds from private.fe_card_counts(p_user_id) k) = 3 then 'cards_review'
        else 'cards_needed'
    end;
$$;

-- The agreement the status is about: the newest signed one when active, else the newest released and not
-- withdrawn one, else null.
create or replace function private.fe_current_agreement_id(p_user_id uuid) returns uuid
language sql stable security definer set search_path = '' as $$
    select coalesce(
        (select a.id from public.fe_agreements a
          where a.user_id = p_user_id and a.withdrawn_at is null
            and exists (select 1 from public.fe_signed_copies c where c.agreement_id = a.id and c.review_decision = 'accepted')
          order by a.version desc limit 1),
        (select a.id from public.fe_agreements a
          where a.user_id = p_user_id and a.withdrawn_at is null and a.released_at is not null
          order by a.version desc limit 1));
$$;

-- Rows of the status view: every field profile for staff (office included: they need the badge), the FE's own row
-- for an FE, nothing for anyone else. No files, card numbers or details values.
create or replace function private.fe_onboarding_rows()
returns table (user_id uuid, full_name text, status text, agreement_signed boolean, current_agreement_id uuid,
               updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
    select p.id, p.full_name, s.status, s.status = 'active', private.fe_current_agreement_id(p.id),
           greatest(p.created_at,
                    (select max(greatest(x.created_at, x.reviewed_at, x.ocr_at)) from public.fe_id_photos x where x.user_id = p.id),
                    (select max(d.created_at) from public.fe_agreement_details d where d.user_id = p.id),
                    (select max(greatest(a.created_at, a.released_at, a.withdrawn_at)) from public.fe_agreements a where a.user_id = p.id),
                    (select max(greatest(c.created_at, c.finished_at, c.pdf_recorded_at, c.reviewed_at))
                       from public.fe_signed_copies c where c.user_id = p.id))
      from public.profiles p
      cross join lateral (select private.fe_status(p.id) as status) s
     where p.role = 'field'
       and ((select public.is_staff()) or (p.id = (select auth.uid()) and (select public.is_field())));
$$;
revoke all on function private.fe_card_counts(uuid), private.fe_status(uuid), private.fe_current_agreement_id(uuid)
    from public, anon, authenticated;
revoke all on function private.fe_onboarding_rows() from public, anon;
grant execute on function private.fe_onboarding_rows() to authenticated, service_role;

create view public.v_fe_onboarding_status with (security_invoker = true) as
select r.user_id, r.full_name, r.status, r.agreement_signed, r.current_agreement_id, r.updated_at
  from private.fe_onboarding_rows() r;
comment on view public.v_fe_onboarding_status is
    'D85: joining-agreement status of every field profile (cards_needed, cards_review, details_needed, '
    'awaiting_signed_copy, signed_review, active). Every staff role reads every row (the "Agreement not signed" '
    'badge); the FE their own row. Derived from the fe_* rows by private.fe_onboarding_rows().';
revoke all on public.v_fe_onboarding_status from anon, public, authenticated, service_role;
grant select on public.v_fe_onboarding_status to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. FE functions (own rows; active field profile)
-- ---------------------------------------------------------------------
create or replace function public.record_fe_id_photo(p_kind text, p_r2_key text, p_sha256 text, p_size_bytes bigint,
                                                     p_mime text, p_client_photo_id uuid, p_consent boolean)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_uid   uuid := private.fe_require_field();
    v       public.fe_id_photos;
    v_ext   text := private.fe_ext_for_mime(p_mime);
    v_first boolean;
    v_id    uuid;
    v_name  text;
begin
    if p_kind is null or p_kind not in ('aadhaar_front', 'aadhaar_back', 'pan') then
        raise exception 'kind must be aadhaar_front, aadhaar_back or pan' using errcode = '22023', hint = 'bad_kind';
    end if;
    if p_client_photo_id is null then
        raise exception 'client_photo_id is required' using errcode = '22023', hint = 'bad_request';
    end if;
    -- retry of a stored photo (rule 6)
    select * into v from public.fe_id_photos x where x.client_photo_id = p_client_photo_id;
    if found then
        if v.user_id <> v_uid or v.kind <> p_kind or v.sha256 is distinct from p_sha256 then
            raise exception 'client_photo_id is already used' using errcode = '23505', hint = 'client_id_used';
        end if;
        return v.id;
    end if;
    if coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' then
        raise exception 'sha256 must be 64 lower-case hex characters' using errcode = '22023', hint = 'bad_sha256';
    end if;
    if v_ext is null or v_ext = 'pdf' then
        raise exception 'A card photo must be image/jpeg or image/png' using errcode = '22023', hint = 'bad_mime';
    end if;
    if p_size_bytes is null or p_size_bytes not between 1 and 20971520 then
        raise exception 'A card photo must be 1 byte to 20 MB' using errcode = '22023', hint = 'bad_size';
    end if;
    if p_r2_key is distinct from ('people/' || v_uid || '/id/' || p_kind || '-' || p_sha256 || '.' || v_ext) then
        raise exception 'r2_key must be people/{your id}/id/{kind}-{sha256}.{jpg|png}' using errcode = '22023', hint = 'bad_key';
    end if;

    perform pg_advisory_xact_lock(hashtextextended('fe_id_photo:' || v_uid::text, 0));
    if exists (select 1 from public.fe_id_photos x
                where x.user_id = v_uid and x.kind = p_kind and x.decision is distinct from 'ask_again') then
        raise exception 'This card photo is not needed now (it is being checked or was accepted)'
            using errcode = '55000', hint = 'photo_not_needed';
    end if;
    if exists (select 1 from public.fe_id_photos x where x.user_id = v_uid and x.sha256 = p_sha256) then
        raise exception 'This photo was already sent' using errcode = '23505', hint = 'same_photo';
    end if;
    v_first := not exists (select 1 from public.fe_id_photos x where x.user_id = v_uid);
    if v_first and not coalesce(p_consent, false) then
        raise exception 'Consent is needed before the first card photo' using errcode = '22023', hint = 'consent_required';
    end if;

    insert into public.fe_id_photos (user_id, kind, r2_key, sha256, size_bytes, mime, client_photo_id, consent_at)
    values (v_uid, p_kind, p_r2_key, p_sha256, p_size_bytes, p_mime, p_client_photo_id, case when v_first then now() end)
    returning id into v_id;
    perform private.fe_audit('FE_CARD_SENT', 'fe_id_photos', v_id,
                             jsonb_build_object('user_id', v_uid, 'kind', p_kind, 'consent', v_first));

    if (select k.current_kinds from private.fe_card_counts(v_uid) k) = 3
       and exists (select 1 from public.fe_id_photos x where x.user_id = v_uid and x.decision is null) then
        select p.full_name into v_name from public.profiles p where p.id = v_uid;
        perform private.fe_notify_reviewers('fe_cards_sent', coalesce(v_name, 'A field operator') || ' sent their ID cards',
                                            null, 'fe_cards_sent:' || v_uid);
    end if;
    return v_id;
end $$;

create or replace function public.record_fe_id_ocr(p_photo_id uuid, p_text text, p_blocks jsonb, p_source_width int)
returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_uid uuid := private.fe_require_field();
    v     public.fe_id_photos;
begin
    select * into v from public.fe_id_photos x where x.id = p_photo_id for update;
    if not found or v.user_id <> v_uid then
        raise exception 'Photo not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if p_text is null or char_length(p_text) > 20000 then
        raise exception 'OCR text must be at most 20000 characters' using errcode = '22023', hint = 'bad_ocr';
    end if;
    if p_blocks is not null and (jsonb_typeof(p_blocks) <> 'array' or octet_length(p_blocks::text) > 1048576) then
        raise exception 'OCR blocks must be an array (at most 1 MB)' using errcode = '22023', hint = 'bad_ocr';
    end if;
    if p_source_width is not null and p_source_width not between 1 and 20000 then
        raise exception 'source_width must be 1 to 20000' using errcode = '22023', hint = 'bad_ocr';
    end if;
    if v.ocr_at is not null then
        if v.ocr_text = p_text and v.ocr_blocks is not distinct from p_blocks
           and v.ocr_source_width is not distinct from p_source_width then
            return;                                                  -- retry
        end if;
        raise exception 'The text of this photo was already recorded' using errcode = '55000', hint = 'ocr_already_recorded';
    end if;
    update public.fe_id_photos
       set ocr_text = p_text, ocr_blocks = p_blocks, ocr_source_width = p_source_width, ocr_at = now()
     where id = v.id;
    perform private.fe_audit('FE_CARD_OCR_RECORDED', 'fe_id_photos', v.id,
                             jsonb_build_object('user_id', v_uid, 'kind', v.kind));
end $$;

create or replace function public.start_fe_signed_copy(p_agreement_id uuid, p_source text, p_client_copy_id uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_uid uuid := private.fe_require_field();
    v_a   public.fe_agreements;
    v_c   public.fe_signed_copies;
begin
    if p_source is null or p_source not in ('page_photos', 'scanned_pdf') then
        raise exception 'source must be page_photos or scanned_pdf' using errcode = '22023', hint = 'bad_source';
    end if;
    if p_client_copy_id is null then
        raise exception 'client_copy_id is required' using errcode = '22023', hint = 'bad_request';
    end if;
    select * into v_c from public.fe_signed_copies c where c.id = p_client_copy_id;
    if found then
        if v_c.user_id <> v_uid or v_c.agreement_id is distinct from p_agreement_id or v_c.source <> p_source then
            raise exception 'client_copy_id is already used' using errcode = '23505', hint = 'client_id_used';
        end if;
        return v_c.id;                                               -- retry
    end if;

    select * into v_a from public.fe_agreements a where a.id = p_agreement_id for update;
    if not found or v_a.user_id <> v_uid or v_a.released_at is null then
        raise exception 'Agreement not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v_a.withdrawn_at is not null then
        raise exception 'This agreement was withdrawn' using errcode = '55000', hint = 'agreement_withdrawn';
    end if;
    if exists (select 1 from public.fe_signed_copies c where c.agreement_id = v_a.id and c.review_decision = 'accepted') then
        raise exception 'This agreement is already signed' using errcode = '55000', hint = 'already_signed';
    end if;
    if exists (select 1 from public.fe_signed_copies c
                where c.agreement_id = v_a.id and c.finished_at is not null and c.review_decision is null) then
        raise exception 'A signed copy is already waiting for the office' using errcode = '55000', hint = 'copy_under_review';
    end if;
    if (select count(*) from public.fe_signed_copies c where c.agreement_id = v_a.id) >= 20 then
        raise exception 'Too many signed copies for this agreement' using errcode = '54000', hint = 'too_many_copies';
    end if;

    insert into public.fe_signed_copies (id, agreement_id, user_id, source, client_copy_id, uploaded_by)
    values (p_client_copy_id, v_a.id, v_uid, p_source, p_client_copy_id, v_uid);
    perform private.fe_audit('FE_SIGNED_COPY_STARTED', 'fe_signed_copies', p_client_copy_id,
                             jsonb_build_object('user_id', v_uid, 'agreement_id', v_a.id, 'source', p_source));
    return p_client_copy_id;
end $$;

create or replace function public.record_fe_signed_page(p_copy_id uuid, p_page_no int, p_r2_key text, p_sha256 text,
                                                        p_size_bytes bigint, p_mime text, p_code_read text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_uid  uuid := private.fe_require_field();
    v_c    public.fe_signed_copies;
    v_p    public.fe_signed_pages;
    v_ext  text := private.fe_ext_for_mime(p_mime);
    v_code text := nullif(btrim(coalesce(p_code_read, '')), '');
    v_id   uuid;
begin
    select * into v_c from public.fe_signed_copies c where c.id = p_copy_id for update;
    if not found or v_c.user_id <> v_uid then
        raise exception 'Signed copy not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v_c.source <> 'page_photos' then
        raise exception 'This signed copy is not sent as page photos' using errcode = '22023', hint = 'not_page_photos';
    end if;
    if p_page_no is null or p_page_no not between 1 and 60 then
        raise exception 'page_no must be 1 to 60' using errcode = '22023', hint = 'bad_page_no';
    end if;
    select * into v_p from public.fe_signed_pages x where x.copy_id = v_c.id and x.page_no = p_page_no;
    if found then
        if v_p.sha256 = p_sha256 and v_p.r2_key = p_r2_key then
            return v_p.id;                                           -- retry
        end if;
        raise exception 'Page % was already sent', p_page_no using errcode = '23505', hint = 'page_already_sent';
    end if;
    if v_c.finished_at is not null then
        raise exception 'This signed copy was already sent' using errcode = '55000', hint = 'copy_finished';
    end if;
    if coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' then
        raise exception 'sha256 must be 64 lower-case hex characters' using errcode = '22023', hint = 'bad_sha256';
    end if;
    if v_ext is null or v_ext = 'pdf' then
        raise exception 'A page photo must be image/jpeg or image/png' using errcode = '22023', hint = 'bad_mime';
    end if;
    if p_size_bytes is null or p_size_bytes not between 1 and 20971520 then
        raise exception 'A page photo must be 1 byte to 20 MB' using errcode = '22023', hint = 'bad_size';
    end if;
    if p_r2_key is distinct from ('people/' || v_uid || '/signed/' || v_c.id || '/page-' || p_page_no || '-' || p_sha256 || '.' || v_ext) then
        raise exception 'r2_key must be people/{your id}/signed/{copy id}/page-{k}-{sha256}.{jpg|png}'
            using errcode = '22023', hint = 'bad_key';
    end if;
    if v_code is not null and (char_length(v_code) > 200 or v_code ~ '[[:cntrl:]]') then
        raise exception 'code_read must be at most 200 characters without control characters' using errcode = '22023', hint = 'bad_code';
    end if;
    if exists (select 1 from public.fe_signed_pages x where x.copy_id = v_c.id and x.sha256 = p_sha256) then
        raise exception 'This photo is already another page' using errcode = '23505', hint = 'same_photo';
    end if;
    insert into public.fe_signed_pages (copy_id, user_id, page_no, r2_key, sha256, size_bytes, mime, code_read)
    values (v_c.id, v_uid, p_page_no, p_r2_key, p_sha256, p_size_bytes, p_mime, v_code)
    returning id into v_id;
    perform private.fe_audit('FE_SIGNED_PAGE_SENT', 'fe_signed_pages', v_id,
                             jsonb_build_object('user_id', v_uid, 'copy_id', v_c.id, 'page_no', p_page_no));
    return v_id;
end $$;

-- Wake the pipeline runner; never fails the caller.
create or replace function private.wake_fe_signed_copy_runner() returns void
language plpgsql security definer set search_path = '' as $$
begin
    if to_regprocedure('private.wake_pipeline()') is not null then
        execute 'select private.wake_pipeline()';
    end if;
exception when others then
    raise warning 'waking the pipeline runner failed: %', sqlerrm;
end $$;
revoke all on function private.wake_fe_signed_copy_runner() from public, anon, authenticated;

create or replace function public.finish_fe_signed_copy(p_copy_id uuid, p_pdf_r2_key text default null,
                                                        p_pdf_sha256 text default null, p_pdf_size_bytes bigint default null)
returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_uid  uuid := private.fe_require_field();
    v_c    public.fe_signed_copies;
    v_a    public.fe_agreements;
    v_n    int;
    v_max  int;
    v_name text;
begin
    select * into v_c from public.fe_signed_copies c where c.id = p_copy_id for update;
    if not found or v_c.user_id <> v_uid then
        raise exception 'Signed copy not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v_c.finished_at is not null then
        if v_c.source = 'page_photos' or v_c.sha256 is not distinct from p_pdf_sha256 then
            return;                                                  -- retry
        end if;
        raise exception 'This signed copy was already sent' using errcode = '55000', hint = 'copy_finished';
    end if;
    select * into v_a from public.fe_agreements a where a.id = v_c.agreement_id for update;
    if v_a.withdrawn_at is not null then
        raise exception 'This agreement was withdrawn' using errcode = '55000', hint = 'agreement_withdrawn';
    end if;
    if exists (select 1 from public.fe_signed_copies c where c.agreement_id = v_a.id and c.review_decision = 'accepted') then
        raise exception 'This agreement is already signed' using errcode = '55000', hint = 'already_signed';
    end if;
    if exists (select 1 from public.fe_signed_copies c
                where c.agreement_id = v_a.id and c.id <> v_c.id and c.finished_at is not null and c.review_decision is null) then
        raise exception 'A signed copy is already waiting for the office' using errcode = '55000', hint = 'copy_under_review';
    end if;

    if v_c.source = 'page_photos' then
        if p_pdf_r2_key is not null or p_pdf_sha256 is not null or p_pdf_size_bytes is not null then
            raise exception 'A copy sent as page photos takes no PDF' using errcode = '22023', hint = 'bad_request';
        end if;
        select count(*)::int, max(x.page_no) into v_n, v_max from public.fe_signed_pages x where x.copy_id = v_c.id;
        if v_n < 1 then
            raise exception 'Send at least one page' using errcode = '22023', hint = 'no_pages';
        end if;
        if v_max <> v_n then
            raise exception 'A page is missing (pages must be 1 to %)', v_max using errcode = '22023', hint = 'pages_missing';
        end if;
        update public.fe_signed_copies set finished_at = now() where id = v_c.id;
        insert into public.fe_signed_copy_jobs (copy_id, user_id) values (v_c.id, v_uid);
        perform private.wake_fe_signed_copy_runner();
    else
        if coalesce(p_pdf_sha256, '') !~ '^[0-9a-f]{64}$' then
            raise exception 'sha256 must be 64 lower-case hex characters' using errcode = '22023', hint = 'bad_sha256';
        end if;
        if p_pdf_size_bytes is null or p_pdf_size_bytes not between 1 and 26214400 then
            raise exception 'A scanned PDF must be 1 byte to 25 MB' using errcode = '22023', hint = 'bad_size';
        end if;
        if p_pdf_r2_key is distinct from ('people/' || v_uid || '/signed/' || v_c.id || '/' || p_pdf_sha256 || '.pdf') then
            raise exception 'r2_key must be people/{your id}/signed/{copy id}/{sha256}.pdf' using errcode = '22023', hint = 'bad_key';
        end if;
        update public.fe_signed_copies
           set finished_at = now(), r2_key = p_pdf_r2_key, sha256 = p_pdf_sha256, size_bytes = p_pdf_size_bytes,
               mime = 'application/pdf', pdf_recorded_at = now()
         where id = v_c.id;
    end if;
    perform private.fe_audit('FE_SIGNED_COPY_SENT', 'fe_signed_copies', v_c.id,
                             jsonb_build_object('user_id', v_uid, 'agreement_id', v_a.id, 'source', v_c.source, 'pages', v_n));
    select p.full_name into v_name from public.profiles p where p.id = v_uid;
    perform private.fe_notify_reviewers('fe_signed_copy_sent', coalesce(v_name, 'A field operator') || ' sent the signed agreement',
                                        null, 'fe_signed_copy_sent:' || v_c.id);
end $$;

revoke all on function public.record_fe_id_photo(text, text, text, bigint, text, uuid, boolean),
    public.record_fe_id_ocr(uuid, text, jsonb, int), public.start_fe_signed_copy(uuid, text, uuid),
    public.record_fe_signed_page(uuid, int, text, text, bigint, text, text),
    public.finish_fe_signed_copy(uuid, text, text, bigint)
    from public, anon;
grant execute on function public.record_fe_id_photo(text, text, text, bigint, text, uuid, boolean),
    public.record_fe_id_ocr(uuid, text, jsonb, int), public.start_fe_signed_copy(uuid, text, uuid),
    public.record_fe_signed_page(uuid, int, text, text, bigint, text, text),
    public.finish_fe_signed_copy(uuid, text, text, bigint)
    to authenticated;

-- ---------------------------------------------------------------------
-- 6. Admin + orchestrator functions
-- ---------------------------------------------------------------------
create or replace function public.review_fe_id_photo(p_photo_id uuid, p_decision text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_me     uuid := private.fe_require_reviewer();
    v        public.fe_id_photos;
    v_reason text;
begin
    if p_decision is null or p_decision not in ('accepted', 'ask_again') then
        raise exception 'decision must be accepted or ask_again' using errcode = '22023', hint = 'bad_decision';
    end if;
    v_reason := private.fe_reason(p_reason, p_decision = 'ask_again');
    select * into v from public.fe_id_photos x where x.id = p_photo_id for update;
    if not found then
        raise exception 'Photo not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v.reviewed_at is not null then
        raise exception 'This photo was already checked' using errcode = '55000', hint = 'already_reviewed';
    end if;
    update public.fe_id_photos
       set reviewed_at = now(), reviewed_by = v_me, decision = p_decision, reason = v_reason
     where id = v.id;
    perform private.fe_audit(case p_decision when 'accepted' then 'FE_CARD_ACCEPTED' else 'FE_CARD_ASKED_AGAIN' end,
                             'fe_id_photos', v.id,
                             jsonb_build_object('user_id', v.user_id, 'kind', v.kind, 'reason', v_reason));
    if p_decision = 'ask_again' then
        perform private.fe_notify(v.user_id, 'fe_card_ask_again',
            case v.kind when 'pan' then 'Please send your PAN card again: ' else 'Please send your Aadhaar again: ' end || v_reason,
            v_reason, 'fe_card_ask_again:' || v.id);
    end if;
end $$;

create or replace function public.confirm_fe_details(p_user_id uuid, p_details jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_me    uuid := private.fe_require_reviewer();
    v_name  text;
    v_fsn   text;
    v_addr  text;
    v_dob   date;
    v_pan   text;
    v_last4 text;
    v_start date;
    v_id    uuid;
begin
    if not exists (select 1 from public.profiles p where p.id = p_user_id and p.role = 'field') then
        raise exception 'Field operator not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if (select k.accepted_kinds from private.fe_card_counts(p_user_id) k) <> 3 then
        raise exception 'All three cards must be accepted first' using errcode = '55000', hint = 'cards_not_accepted';
    end if;
    if p_details is null or jsonb_typeof(p_details) <> 'object' then
        raise exception 'details must be an object' using errcode = '22023', hint = 'bad_details';
    end if;
    if exists (select 1 from jsonb_object_keys(p_details) k
                where k not in ('full_name', 'father_or_spouse_name', 'address', 'dob', 'pan_no', 'aadhaar_last4', 'start_date')) then
        raise exception 'Unknown key in details' using errcode = '22023', hint = 'bad_details';
    end if;
    -- rule 7 / D85: never a full Aadhaar number (any 12-digit run, in any script, also 4 + 4 + 4)
    if exists (select 1 from jsonb_each_text(p_details) e where private.fe_has_aadhaar_run(e.value)) then
        raise exception 'A full Aadhaar number is not stored: enter only the last 4 digits'
            using errcode = '22023', hint = 'full_aadhaar_refused';
    end if;

    v_name := btrim(regexp_replace(coalesce(p_details ->> 'full_name', ''), '\s+', ' ', 'g'));
    v_fsn := nullif(btrim(regexp_replace(coalesce(p_details ->> 'father_or_spouse_name', ''), '\s+', ' ', 'g')), '');
    v_addr := btrim(regexp_replace(replace(coalesce(p_details ->> 'address', ''), E'\r', ''), '[ \t]+', ' ', 'g'));
    v_pan := upper(btrim(coalesce(p_details ->> 'pan_no', '')));
    v_last4 := btrim(coalesce(p_details ->> 'aadhaar_last4', ''));
    if char_length(v_name) not between 2 and 120 or v_name ~ '[[:cntrl:]]' then
        raise exception 'full_name must be 2 to 120 characters' using errcode = '22023', hint = 'bad_full_name';
    end if;
    if v_fsn is not null and (char_length(v_fsn) not between 2 and 120 or v_fsn ~ '[[:cntrl:]]') then
        raise exception 'father_or_spouse_name must be 2 to 120 characters' using errcode = '22023', hint = 'bad_father_or_spouse_name';
    end if;
    if char_length(v_addr) not between 5 and 500 or v_addr ~ '[\x01-\x09\x0b-\x1f\x7f]' then
        raise exception 'address must be 5 to 500 characters' using errcode = '22023', hint = 'bad_address';
    end if;
    if v_pan !~ '^[A-Z]{5}[0-9]{4}[A-Z]$' then
        raise exception 'pan_no must look like ABCDE1234F' using errcode = '22023', hint = 'bad_pan_no';
    end if;
    if v_last4 !~ '^[0-9]{4}$' then
        raise exception 'aadhaar_last4 must be 4 digits' using errcode = '22023', hint = 'bad_aadhaar_last4';
    end if;
    begin
        v_dob := (p_details ->> 'dob')::date;
        v_start := nullif(btrim(coalesce(p_details ->> 'start_date', '')), '')::date;
    exception when others then
        raise exception 'dob / start_date must be dates (yyyy-mm-dd)' using errcode = '22023', hint = 'bad_date';
    end;
    if v_dob is null or v_dob not between date '1920-01-01' and (current_date - interval '14 years')::date then
        raise exception 'dob is not a plausible date of birth' using errcode = '22023', hint = 'bad_dob';
    end if;
    if v_start is not null and v_start not between date '2000-01-01' and (current_date + interval '1 year')::date then
        raise exception 'start_date is not plausible' using errcode = '22023', hint = 'bad_start_date';
    end if;

    insert into public.fe_agreement_details (user_id, full_name, father_or_spouse_name, address, dob, pan_no,
                                             aadhaar_last4, start_date, confirmed_by)
    values (p_user_id, v_name, v_fsn, v_addr, v_dob, v_pan, v_last4, v_start, v_me)
    returning id into v_id;
    perform private.fe_audit('FE_DETAILS_CONFIRMED', 'fe_agreement_details', v_id, jsonb_build_object('user_id', p_user_id));
    return v_id;
end $$;

create or replace function public.create_fe_agreement(p_user_id uuid, p_details_id uuid, p_template_key text,
                                                      p_template_version int, p_page_count int, p_page_code text,
                                                      p_r2_key text, p_sha256 text, p_size_bytes bigint)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_me      uuid := private.fe_require_reviewer();
    v_current uuid;
    v_code    text := btrim(coalesce(p_page_code, ''));
    v_version int;
    v_id      uuid;
    v_old     uuid[];
begin
    if not exists (select 1 from public.profiles p where p.id = p_user_id and p.role = 'field') then
        raise exception 'Field operator not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('fe_agreement:' || p_user_id::text, 0));
    select d.id into v_current from public.fe_agreement_details d
     where d.user_id = p_user_id order by d.seq desc limit 1;
    if v_current is null or v_current is distinct from p_details_id then
        raise exception 'The details are not the current confirmed details of this field operator'
            using errcode = '55000', hint = 'details_not_current';
    end if;
    if not exists (select 1 from public.fe_agreement_templates t where t.key = p_template_key and t.version = p_template_version) then
        raise exception 'Agreement template not found' using errcode = 'P0002', hint = 'template_not_found';
    end if;
    if p_page_count is null or p_page_count not between 1 and 60 then
        raise exception 'page_count must be 1 to 60' using errcode = '22023', hint = 'bad_page_count';
    end if;
    if char_length(v_code) not between 3 and 120 or v_code ~ '[[:cntrl:]]' then
        raise exception 'page_code must be 3 to 120 characters' using errcode = '22023', hint = 'bad_page_code';
    end if;
    if coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' then
        raise exception 'sha256 must be 64 lower-case hex characters' using errcode = '22023', hint = 'bad_sha256';
    end if;
    if p_size_bytes is null or p_size_bytes not between 1 and 26214400 then
        raise exception 'The agreement PDF must be 1 byte to 25 MB' using errcode = '22023', hint = 'bad_size';
    end if;
    if p_r2_key is distinct from ('people/' || p_user_id || '/agreement/' || p_sha256 || '.pdf') then
        raise exception 'r2_key must be people/{user id}/agreement/{sha256}.pdf' using errcode = '22023', hint = 'bad_key';
    end if;
    if exists (select 1 from public.fe_agreements a where a.r2_key = p_r2_key) then
        raise exception 'This agreement PDF is already recorded' using errcode = '23505', hint = 'agreement_exists';
    end if;

    -- an earlier agreement that is not signed is replaced
    with w as (
        update public.fe_agreements a
           set withdrawn_at = now(), withdrawn_by = v_me, withdraw_reason = 'replaced'
         where a.user_id = p_user_id and a.withdrawn_at is null
           and not exists (select 1 from public.fe_signed_copies c where c.agreement_id = a.id and c.review_decision = 'accepted')
        returning a.id)
    select array_agg(w.id) into v_old from w;

    select coalesce(max(a.version), 0) + 1 into v_version from public.fe_agreements a where a.user_id = p_user_id;
    insert into public.fe_agreements (user_id, version, template_key, template_version, details_id, page_count,
                                      page_code, r2_key, sha256, size_bytes, mime, generated_by)
    values (p_user_id, v_version, p_template_key, p_template_version, p_details_id, p_page_count, v_code,
            p_r2_key, p_sha256, p_size_bytes, 'application/pdf', v_me)
    returning id into v_id;
    perform private.fe_audit('FE_AGREEMENT_CREATED', 'fe_agreements', v_id,
                             jsonb_build_object('user_id', p_user_id, 'version', v_version, 'template_key', p_template_key,
                                                'template_version', p_template_version, 'replaced', to_jsonb(v_old)));
    return v_id;
end $$;

create or replace function public.release_fe_agreement(p_agreement_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_me uuid := private.fe_require_reviewer();
    v    public.fe_agreements;
begin
    select * into v from public.fe_agreements a where a.id = p_agreement_id for update;
    if not found then
        raise exception 'Agreement not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v.withdrawn_at is not null then
        raise exception 'This agreement was withdrawn' using errcode = '55000', hint = 'agreement_withdrawn';
    end if;
    if v.released_at is not null then
        raise exception 'This agreement was already released' using errcode = '55000', hint = 'already_released';
    end if;
    update public.fe_agreements set released_at = now(), released_by = v_me where id = v.id;
    perform private.fe_audit('FE_AGREEMENT_RELEASED', 'fe_agreements', v.id,
                             jsonb_build_object('user_id', v.user_id, 'version', v.version));
    perform private.fe_notify(v.user_id, 'fe_agreement_ready', 'Your agreement is ready: print, sign and send it back',
                              null, 'fe_agreement_ready:' || v.id);
end $$;

create or replace function public.withdraw_fe_agreement(p_agreement_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_me     uuid := private.fe_require_reviewer();
    v_reason text := private.fe_reason(p_reason, true);
    v        public.fe_agreements;
begin
    select * into v from public.fe_agreements a where a.id = p_agreement_id for update;
    if not found then
        raise exception 'Agreement not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v.withdrawn_at is not null then
        raise exception 'This agreement was already withdrawn' using errcode = '55000', hint = 'already_withdrawn';
    end if;
    update public.fe_agreements set withdrawn_at = now(), withdrawn_by = v_me, withdraw_reason = v_reason where id = v.id;
    perform private.fe_audit('FE_AGREEMENT_WITHDRAWN', 'fe_agreements', v.id,
                             jsonb_build_object('user_id', v.user_id, 'version', v.version, 'reason', v_reason));
end $$;

-- Paper handed in at the office: the reviewer uploads the scan. The copy id is the client's (it is in the key).
create or replace function public.record_office_signed_copy(p_agreement_id uuid, p_r2_key text, p_sha256 text,
                                                            p_size_bytes bigint, p_client_copy_id uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_me uuid := private.fe_require_reviewer();
    v_a  public.fe_agreements;
    v_c  public.fe_signed_copies;
begin
    if p_client_copy_id is null then
        raise exception 'client_copy_id is required' using errcode = '22023', hint = 'bad_request';
    end if;
    select * into v_c from public.fe_signed_copies c where c.id = p_client_copy_id;
    if found then
        if v_c.source <> 'office_upload' or v_c.agreement_id is distinct from p_agreement_id
           or v_c.sha256 is distinct from p_sha256 then
            raise exception 'client_copy_id is already used' using errcode = '23505', hint = 'client_id_used';
        end if;
        return v_c.id;                                               -- retry
    end if;
    select * into v_a from public.fe_agreements a where a.id = p_agreement_id for update;
    if not found then
        raise exception 'Agreement not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v_a.withdrawn_at is not null then
        raise exception 'This agreement was withdrawn' using errcode = '55000', hint = 'agreement_withdrawn';
    end if;
    if v_a.released_at is null then
        raise exception 'Release the agreement first' using errcode = '55000', hint = 'agreement_not_released';
    end if;
    if exists (select 1 from public.fe_signed_copies c where c.agreement_id = v_a.id and c.review_decision = 'accepted') then
        raise exception 'This agreement is already signed' using errcode = '55000', hint = 'already_signed';
    end if;
    if exists (select 1 from public.fe_signed_copies c
                where c.agreement_id = v_a.id and c.finished_at is not null and c.review_decision is null) then
        raise exception 'A signed copy is already waiting to be checked' using errcode = '55000', hint = 'copy_under_review';
    end if;
    if coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' then
        raise exception 'sha256 must be 64 lower-case hex characters' using errcode = '22023', hint = 'bad_sha256';
    end if;
    if p_size_bytes is null or p_size_bytes not between 1 and 26214400 then
        raise exception 'A signed copy PDF must be 1 byte to 25 MB' using errcode = '22023', hint = 'bad_size';
    end if;
    if p_r2_key is distinct from ('people/' || v_a.user_id || '/signed/' || p_client_copy_id || '/' || p_sha256 || '.pdf') then
        raise exception 'r2_key must be people/{user id}/signed/{client_copy_id}/{sha256}.pdf' using errcode = '22023', hint = 'bad_key';
    end if;
    insert into public.fe_signed_copies (id, agreement_id, user_id, source, client_copy_id, uploaded_by, finished_at,
                                         r2_key, sha256, size_bytes, mime, pdf_recorded_at)
    values (p_client_copy_id, v_a.id, v_a.user_id, 'office_upload', p_client_copy_id, v_me, now(),
            p_r2_key, p_sha256, p_size_bytes, 'application/pdf', now());
    perform private.fe_audit('FE_SIGNED_COPY_UPLOADED', 'fe_signed_copies', p_client_copy_id,
                             jsonb_build_object('user_id', v_a.user_id, 'agreement_id', v_a.id));
    return p_client_copy_id;
end $$;

create or replace function public.review_fe_signed_copy(p_copy_id uuid, p_decision text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_me     uuid := private.fe_require_reviewer();
    v_c      public.fe_signed_copies;
    v_a      public.fe_agreements;
    v_reason text;
begin
    if p_decision is null or p_decision not in ('accepted', 'ask_again') then
        raise exception 'decision must be accepted or ask_again' using errcode = '22023', hint = 'bad_decision';
    end if;
    v_reason := private.fe_reason(p_reason, p_decision = 'ask_again');
    select * into v_c from public.fe_signed_copies c where c.id = p_copy_id for update;
    if not found then
        raise exception 'Signed copy not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v_c.reviewed_at is not null then
        raise exception 'This signed copy was already checked' using errcode = '55000', hint = 'already_reviewed';
    end if;
    if v_c.finished_at is null then
        raise exception 'This signed copy is not complete yet' using errcode = '55000', hint = 'copy_not_finished';
    end if;
    select * into v_a from public.fe_agreements a where a.id = v_c.agreement_id for update;
    if p_decision = 'accepted' then
        if v_c.sha256 is null then
            raise exception 'The PDF of this signed copy is not made yet' using errcode = '55000', hint = 'pdf_not_ready';
        end if;
        if v_a.withdrawn_at is not null then
            raise exception 'This agreement was withdrawn' using errcode = '55000', hint = 'agreement_withdrawn';
        end if;
        if exists (select 1 from public.fe_signed_copies c where c.agreement_id = v_a.id and c.review_decision = 'accepted') then
            raise exception 'This agreement is already signed' using errcode = '55000', hint = 'already_signed';
        end if;
    end if;
    update public.fe_signed_copies
       set review_decision = p_decision, reason = v_reason, reviewed_by = v_me, reviewed_at = now()
     where id = v_c.id;
    perform private.fe_audit(case p_decision when 'accepted' then 'FE_SIGNED_COPY_ACCEPTED' else 'FE_SIGNED_COPY_ASKED_AGAIN' end,
                             'fe_signed_copies', v_c.id,
                             jsonb_build_object('user_id', v_c.user_id, 'agreement_id', v_a.id, 'reason', v_reason));
    if p_decision = 'ask_again' then
        perform private.fe_notify(v_c.user_id, 'fe_signed_copy_ask_again',
                                  'Please send the signed agreement again: ' || v_reason, v_reason,
                                  'fe_signed_copy_ask_again:' || v_c.id);
    else
        perform private.fe_notify(v_c.user_id, 'fe_agreement_signed', 'Your signed agreement was accepted', null,
                                  'fe_agreement_signed:' || v_c.id);
    end if;
end $$;

revoke all on function public.review_fe_id_photo(uuid, text, text), public.confirm_fe_details(uuid, jsonb),
    public.create_fe_agreement(uuid, uuid, text, int, int, text, text, text, bigint),
    public.release_fe_agreement(uuid), public.withdraw_fe_agreement(uuid, text),
    public.record_office_signed_copy(uuid, text, text, bigint, uuid), public.review_fe_signed_copy(uuid, text, text)
    from public, anon;
grant execute on function public.review_fe_id_photo(uuid, text, text), public.confirm_fe_details(uuid, jsonb),
    public.create_fe_agreement(uuid, uuid, text, int, int, text, text, text, bigint),
    public.release_fe_agreement(uuid), public.withdraw_fe_agreement(uuid, text),
    public.record_office_signed_copy(uuid, text, text, bigint, uuid), public.review_fe_signed_copy(uuid, text, text)
    to authenticated;

-- ---------------------------------------------------------------------
-- 7. Files (fe-files edge function, caller's JWT)
-- ---------------------------------------------------------------------
-- May the caller upload this key? FE: own id/… (card still needed, or the same key already recorded) and own
-- signed/{copy}/… of an unfinished copy of theirs (pages for page_photos, the PDF for scanned_pdf). Admin /
-- orchestrator: agreement/… of a field user, and signed/{copy}/{sha}.pdf for an office upload (copy row not there
-- yet, or an office upload of that user). Size and type per kind; the extension must match the type.
create or replace function public.fe_upload_allowed(p_r2_key text, p_mime text, p_size_bytes bigint) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
    v_me   uuid := (select auth.uid());
    v_role text := private.current_user_role()::text;
    v_m    text[];
    v_uid  uuid;
    v_rest text;
    v_ext  text := private.fe_ext_for_mime(p_mime);
    v_c    public.fe_signed_copies;
begin
    if v_me is null or v_role is null or p_r2_key is null or v_ext is null or p_size_bytes is null then
        return false;
    end if;
    if p_size_bytes < 1 or p_size_bytes > (case v_ext when 'pdf' then 26214400 else 20971520 end) then
        return false;
    end if;
    v_m := regexp_match(p_r2_key, '^people/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([a-z0-9/._-]+)$');
    if v_m is null then
        return false;
    end if;
    v_uid := v_m[1]::uuid;
    v_rest := v_m[2];
    if right(v_rest, char_length(v_ext) + 1) <> ('.' || v_ext) then
        return false;
    end if;
    if not exists (select 1 from public.profiles p where p.id = v_uid and p.role = 'field' and p.is_active) then
        return false;
    end if;

    if v_role = 'field' then
        if v_uid <> v_me then
            return false;
        end if;
        v_m := regexp_match(v_rest, '^id/(aadhaar_front|aadhaar_back|pan)-[0-9a-f]{64}\.(jpg|png)$');
        if v_m is not null then
            return exists (select 1 from public.fe_id_photos x where x.r2_key = p_r2_key and x.user_id = v_me)
                or not exists (select 1 from public.fe_id_photos x
                                where x.user_id = v_me and x.kind = v_m[1] and x.decision is distinct from 'ask_again');
        end if;
        v_m := regexp_match(v_rest, '^signed/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/(page-([1-9]|[1-5][0-9]|60)-[0-9a-f]{64}\.(jpg|png)|[0-9a-f]{64}\.pdf)$');
        if v_m is null then
            return false;
        end if;
        select * into v_c from public.fe_signed_copies c where c.id = v_m[1]::uuid;
        return found and v_c.user_id = v_me and v_c.finished_at is null
           and ((v_c.source = 'page_photos' and v_ext <> 'pdf') or (v_c.source = 'scanned_pdf' and v_ext = 'pdf'));
    elsif v_role in ('admin', 'orchestrator') then
        if v_rest ~ '^agreement/[0-9a-f]{64}\.pdf$' then
            return true;
        end if;
        v_m := regexp_match(v_rest, '^signed/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{64}\.pdf$');
        if v_m is null then
            return false;
        end if;
        select * into v_c from public.fe_signed_copies c where c.id = v_m[1]::uuid;
        return not found or (v_c.source = 'office_upload' and v_c.user_id = v_uid);
    end if;
    return false;
end $$;
revoke all on function public.fe_upload_allowed(text, text, bigint) from public, anon;
grant execute on function public.fe_upload_allowed(text, text, bigint) to authenticated;

-- The file behind a row, read with the caller's rights (security invoker: RLS decides). No row = no access.
create or replace function public.fe_file_for_view(p_kind text, p_id uuid)
returns table (r2_key text, mime text, file_name text)
language sql stable security invoker set search_path = '' as $$
    select x.r2_key, x.mime, x.kind || '-' || to_char(x.created_at at time zone 'Asia/Kolkata', 'YYYYMMDD-HH24MISS')
                             || '.' || private.fe_ext_for_mime(x.mime)
      from public.fe_id_photos x where p_kind = 'id_photo' and x.id = p_id
    union all
    select a.r2_key, a.mime, 'agreement-v' || a.version || '.pdf'
      from public.fe_agreements a where p_kind = 'agreement' and a.id = p_id
    union all
    select c.r2_key, c.mime, 'signed-agreement-' || to_char(c.created_at at time zone 'Asia/Kolkata', 'YYYYMMDD-HH24MISS') || '.pdf'
      from public.fe_signed_copies c where p_kind = 'signed_copy' and c.id = p_id and c.r2_key is not null
    union all
    select g.r2_key, g.mime, 'signed-page-' || g.page_no || '.' || private.fe_ext_for_mime(g.mime)
      from public.fe_signed_pages g where p_kind = 'signed_page' and g.id = p_id;
$$;
revoke all on function public.fe_file_for_view(text, uuid) from public, anon;
grant execute on function public.fe_file_for_view(text, uuid) to authenticated;
-- fe_file_for_view (invoker) calls fe_ext_for_mime with the caller's rights
grant execute on function private.fe_ext_for_mime(text) to authenticated;

-- ---------------------------------------------------------------------
-- 8. Compile job API (service role only; mirrors the D83 job functions)
-- ---------------------------------------------------------------------
create or replace function public.claim_fe_signed_copy_jobs(p_limit int, p_worker text, p_lease_minutes int default 5)
returns setof public.fe_signed_copy_jobs
language sql security definer set search_path = '' as $$
    with c as (
        select j.id from public.fe_signed_copy_jobs j
         where (j.status = 'queued' and j.run_after <= now())
            or (j.status = 'running' and j.lease_until < now())
         order by j.run_after, j.created_at
         limit least(greatest(coalesce(p_limit, 1), 1), 10)
         for update skip locked
    )
    update public.fe_signed_copy_jobs j
       set status = 'running', attempts = j.attempts + 1,
           lease_until = now() + make_interval(mins => least(greatest(coalesce(p_lease_minutes, 5), 1), 60)),
           worker = left(p_worker, 100), started_at = coalesce(j.started_at, now()), error = null
      from c where j.id = c.id
    returning j.*;
$$;

create or replace function private.lock_running_fe_signed_copy_job(p_job_id uuid, p_worker text)
returns public.fe_signed_copy_jobs
language plpgsql security definer set search_path = '' as $$
declare v public.fe_signed_copy_jobs;
begin
    select * into v from public.fe_signed_copy_jobs where id = p_job_id for update;
    if not found or v.status <> 'running' or v.worker is distinct from left(p_worker, 100) then
        raise exception 'Signed copy job % is not running for this worker', p_job_id using errcode = '22023';
    end if;
    return v;
end $$;
revoke all on function private.lock_running_fe_signed_copy_job(uuid, text) from public, anon, authenticated;

create or replace function public.fe_signed_copy_context(p_job_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    v   public.fe_signed_copy_jobs;
    v_c public.fe_signed_copies;
    v_a public.fe_agreements;
begin
    select * into v from public.fe_signed_copy_jobs where id = p_job_id;
    if not found then
        raise exception 'Signed copy job not found' using errcode = 'P0002';
    end if;
    select * into v_c from public.fe_signed_copies where id = v.copy_id;
    select * into v_a from public.fe_agreements where id = v_c.agreement_id;
    return jsonb_build_object(
        'job', jsonb_build_object('id', v.id, 'copy_id', v.copy_id, 'status', v.status, 'attempts', v.attempts,
                                  'max_attempts', v.max_attempts, 'created_at', v.created_at),
        'copy', jsonb_build_object('id', v_c.id, 'agreement_id', v_c.agreement_id, 'user_id', v_c.user_id,
                                   'source', v_c.source, 'finished_at', v_c.finished_at,
                                   'r2_key', v_c.r2_key, 'sha256', v_c.sha256),
        'agreement', jsonb_build_object('id', v_a.id, 'user_id', v_a.user_id, 'version', v_a.version,
                                        'page_count', v_a.page_count, 'page_code', v_a.page_code,
                                        'withdrawn', v_a.withdrawn_at is not null),
        'pages', coalesce((select jsonb_agg(jsonb_build_object('page_no', g.page_no, 'r2_key', g.r2_key,
                                                               'sha256', g.sha256, 'mime', g.mime,
                                                               'size_bytes', g.size_bytes) order by g.page_no)
                             from public.fe_signed_pages g where g.copy_id = v_c.id), '[]'::jsonb));
end $$;

create or replace function public.record_fe_signed_copy_pdf(p_job_id uuid, p_worker text, p_r2_key text,
                                                            p_sha256 text, p_size_bytes bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v   public.fe_signed_copy_jobs := private.lock_running_fe_signed_copy_job(p_job_id, p_worker);
    v_c public.fe_signed_copies;
begin
    select * into v_c from public.fe_signed_copies where id = v.copy_id for update;
    if coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' then
        raise exception 'sha256 must be 64 lower-case hex characters' using errcode = '22023';
    end if;
    if p_size_bytes is null or p_size_bytes not between 1 and 26214400 then
        raise exception 'size_bytes must be 1 byte to 25 MB' using errcode = '22023';
    end if;
    if p_r2_key is distinct from ('people/' || v_c.user_id || '/signed/' || v_c.id || '/' || p_sha256 || '.pdf') then
        raise exception 'r2_key must be people/{uid}/signed/{copy_id}/{sha256}.pdf' using errcode = '22023';
    end if;
    if v_c.sha256 is not null and v_c.sha256 <> p_sha256 then
        raise exception 'This signed copy already has another PDF' using errcode = '55000';
    end if;
    if v_c.sha256 is null then
        update public.fe_signed_copies
           set r2_key = p_r2_key, sha256 = p_sha256, size_bytes = p_size_bytes, mime = 'application/pdf',
               pdf_recorded_at = now()
         where id = v_c.id;
        perform private.fe_audit('FE_SIGNED_COPY_COMPILED', 'fe_signed_copies', v_c.id,
                                 jsonb_build_object('user_id', v_c.user_id, 'job_id', v.id));
    end if;
    update public.fe_signed_copy_jobs
       set status = 'done', finished_at = now(), lease_until = null, error = null
     where id = v.id;
end $$;

create or replace function public.release_fe_signed_copy_job(p_job_id uuid, p_worker text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.fe_signed_copy_jobs := private.lock_running_fe_signed_copy_job(p_job_id, p_worker);
begin
    update public.fe_signed_copy_jobs
       set status = 'queued', attempts = greatest(v.attempts - 1, 0), lease_until = null, worker = null, run_after = now()
     where id = v.id;
end $$;

create or replace function public.complete_fe_signed_copy_job(p_job_id uuid, p_worker text, p_status text,
                                                              p_error text default null, p_final boolean default false)
returns void
language plpgsql security definer set search_path = '' as $$
declare
    v      public.fe_signed_copy_jobs := private.lock_running_fe_signed_copy_job(p_job_id, p_worker);
    v_name text;
begin
    if p_status is null or p_status not in ('failed', 'skipped') then
        raise exception 'Use record_fe_signed_copy_pdf() for a made PDF; status must be failed or skipped' using errcode = '22023';
    end if;
    if p_status = 'failed' and not coalesce(p_final, false) and v.attempts < v.max_attempts then
        update public.fe_signed_copy_jobs
           set status = 'queued', error = left(p_error, 300), lease_until = null, worker = null,
               run_after = now() + make_interval(mins => power(2, v.attempts)::int)
         where id = v.id;
        return;
    end if;
    update public.fe_signed_copy_jobs
       set status = p_status, error = left(p_error, 300), finished_at = now(), lease_until = null
     where id = v.id;
    if p_status = 'failed' then
        select p.full_name into v_name from public.profiles p where p.id = v.user_id;
        perform private.fe_notify_reviewers('fe_signed_copy_failed',
            'The signed agreement of ' || coalesce(v_name, 'a field operator') || ' could not be made into a PDF',
            left(p_error, 200), 'fe_signed_copy_failed:' || v.id);
    end if;
end $$;

-- ---------------------------------------------------------------------
-- 9. Template loading (service role)
-- ---------------------------------------------------------------------
create or replace function public.load_fe_agreement_template(p_key text, p_version int, p_layout jsonb, p_activate boolean)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v public.fe_agreement_templates;
begin
    if coalesce(p_key, '') !~ '^[a-z0-9][a-z0-9_-]{1,60}$' then
        raise exception 'key must be lower-case letters, digits, - or _ (2-61)' using errcode = '22023';
    end if;
    if p_version is null or p_version not between 1 and 10000 then
        raise exception 'version must be 1 to 10000' using errcode = '22023';
    end if;
    if p_layout is null or jsonb_typeof(p_layout) <> 'object' then
        raise exception 'layout must be an object' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('fe_agreement_template:' || p_key, 0));
    select * into v from public.fe_agreement_templates t where t.key = p_key and t.version = p_version;
    if found then
        if v.layout <> p_layout then
            raise exception 'Template % v% is already loaded with another layout: raise the version', p_key, p_version
                using errcode = '23505';
        end if;
    else
        insert into public.fe_agreement_templates (key, version, active, layout)
        values (p_key, p_version, false, p_layout)
        returning * into v;
        perform private.fe_audit('FE_TEMPLATE_LOADED', 'fe_agreement_templates', v.id,
                                 jsonb_build_object('key', p_key, 'version', p_version));
    end if;
    if coalesce(p_activate, false) and not v.active then
        update public.fe_agreement_templates set active = false where key = p_key and active and id <> v.id;
        update public.fe_agreement_templates set active = true where id = v.id;
    end if;
    return v.id;
end $$;

revoke all on function public.claim_fe_signed_copy_jobs(int, text, int), public.fe_signed_copy_context(uuid),
    public.record_fe_signed_copy_pdf(uuid, text, text, text, bigint), public.release_fe_signed_copy_job(uuid, text),
    public.complete_fe_signed_copy_job(uuid, text, text, text, boolean),
    public.load_fe_agreement_template(text, int, jsonb, boolean)
    from public, anon, authenticated;
grant execute on function public.claim_fe_signed_copy_jobs(int, text, int), public.fe_signed_copy_context(uuid),
    public.record_fe_signed_copy_pdf(uuid, text, text, text, bigint), public.release_fe_signed_copy_job(uuid, text),
    public.complete_fe_signed_copy_job(uuid, text, text, text, boolean),
    public.load_fe_agreement_template(text, int, jsonb, boolean)
    to service_role;

-- ---------------------------------------------------------------------
-- 10. Wake the runner for signed-copy jobs too (same as 20261210110000 otherwise)
-- ---------------------------------------------------------------------
create or replace function private.wake_pipeline() returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_url    text;
    v_secret text;
begin
    begin
        -- a. only when there is work
        if not exists (select 1 from public.processing_jobs where status = 'queued' and run_after <= now())
           and not exists (select 1 from public.processing_jobs where status = 'running')
           and not exists (select 1 from public.compiled_pdf_jobs                                   -- D83
                            where (status = 'queued' and run_after <= now()) or status = 'running')
           and not exists (select 1 from public.email_analysis_jobs                                 -- D77
                            where (status = 'queued' and run_after <= now()) or status = 'running')
           and not exists (select 1 from public.recording_cut_jobs                                  -- D86
                            where (status = 'queued' and run_after <= now()) or status = 'running')
           and not exists (select 1 from public.fe_signed_copy_jobs                                 -- D85
                            where (status = 'queued' and run_after <= now()) or status = 'running') then
            return;
        end if;

        -- b. configured? (missing secret: no-op, debounce slot untouched)
        select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'pipeline_run_url' limit 1;
        select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'pipeline_run_secret' limit 1;
        if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
            return;
        end if;

        -- c. debounce: one call per 10 s; never wait for a concurrent caller
        perform 1 from private.pipeline_wake_state
         where id = 1 and (last_wake_at is null or last_wake_at < clock_timestamp() - interval '10 seconds')
           for update skip locked;
        if not found then
            return;
        end if;
        update private.pipeline_wake_state set last_wake_at = clock_timestamp() where id = 1;

        perform net.http_post(
            url := v_url,
            body := '{}'::jsonb,
            headers := jsonb_build_object('content-type', 'application/json', 'x-pipeline-secret', v_secret),
            timeout_milliseconds := 5000);
    exception when others then
        raise warning 'wake_pipeline: %', sqlerrm;
    end;
end $$;
revoke all on function private.wake_pipeline() from public, anon, authenticated;
