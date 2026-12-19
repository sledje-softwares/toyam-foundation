-- D85 field operator joining agreement (20261214100000_fe_agreement.sql): cards -> ask again -> resend -> accept x3
-- -> details -> agreement create / replace / release -> signed copy (page photos + compile job, scanned PDF, office
-- upload) -> review -> active; the status view for every state; readers (admin + orchestrator all, FE own, office
-- only the view); set-once / immutability guards; R2 key layouts; no full Aadhaar; job and template functions for
-- the service role only. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(171);

-- ---------------------------------------------------------------------
-- Fixture (prefix 71): a1 admin, o1 orchestrator, b1 office; f1 (page photos path), f2 (scanned PDF path),
-- f3 (sends nothing), f4 (office upload path, then a new version) field operators.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','71000000-0000-4000-8000-0000000000a1','authenticated','authenticated','fa-admin@example.com',null,'{"role":"admin","full_name":"FA Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','71000000-0000-4000-8000-0000000000c1','authenticated','authenticated','fa-orch@example.com',null,'{"role":"orchestrator","full_name":"FA Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','71000000-0000-4000-8000-0000000000b1','authenticated','authenticated','fa-office@example.com',null,'{"role":"office","full_name":"FA Office"}','{}'),
 ('00000000-0000-0000-0000-000000000000','71000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919871000001','{"role":"field","full_name":"FA Field 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','71000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919871000002','{"role":"field","full_name":"FA Field 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','71000000-0000-4000-8000-0000000000f3','authenticated','authenticated',null,'919871000003','{"role":"field","full_name":"FA Field 3"}','{}'),
 ('00000000-0000-0000-0000-000000000000','71000000-0000-4000-8000-0000000000f4','authenticated','authenticated',null,'919871000004','{"role":"field","full_name":"FA Field 4"}','{}');

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.as_service() returns void language sql as $$
    select set_config('role', 'service_role', true),
           set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true) $$;
create function pg_temp.u(p text) returns text language sql immutable as $$
    select '71000000-0000-4000-8000-0000000000' || p $$;
create function pg_temp.sha(p_n int) returns text language sql immutable as $$ select repeat(lpad(to_hex(p_n), 2, '0'), 32) $$;
create function pg_temp.cid(p_n int) returns uuid language sql immutable as $$
    select ('71900000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.idkey(p_uid text, p_kind text, p_n int) returns text language sql immutable as $$
    select 'people/' || p_uid || '/id/' || p_kind || '-' || pg_temp.sha(p_n) || '.jpg' $$;
create function pg_temp.agkey(p_uid text, p_n int) returns text language sql immutable as $$
    select 'people/' || p_uid || '/agreement/' || pg_temp.sha(p_n) || '.pdf' $$;
create function pg_temp.pgkey(p_uid text, p_copy uuid, p_k int, p_n int) returns text language sql immutable as $$
    select 'people/' || p_uid || '/signed/' || p_copy || '/page-' || p_k || '-' || pg_temp.sha(p_n) || '.jpg' $$;
create function pg_temp.cpkey(p_uid text, p_copy uuid, p_n int) returns text language sql immutable as $$
    select 'people/' || p_uid || '/signed/' || p_copy || '/' || pg_temp.sha(p_n) || '.pdf' $$;
-- the caller sends a card photo (own key)
create function pg_temp.photo(p_kind text, p_n int, p_c int, p_consent boolean default true) returns uuid language sql as $$
    select public.record_fe_id_photo(p_kind, pg_temp.idkey(auth.uid()::text, p_kind, p_n), pg_temp.sha(p_n), 1000,
                                     'image/jpeg', pg_temp.cid(p_c), p_consent) $$;
-- photo id by sha (read as the caller)
create function pg_temp.ph(p_uid text, p_n int) returns uuid language sql as $$
    select x.id from public.fe_id_photos x where x.user_id = p_uid::uuid and x.sha256 = pg_temp.sha(p_n) $$;
-- run a statement; 'ok', or the error's hint (machine code), or 'sqlstate:<code>' when it has no hint
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_hint text; v_state text;
begin
    execute p_sql;
    return 'ok';
exception when others then
    get stacked diagnostics v_hint = pg_exception_hint, v_state = returned_sqlstate;
    return coalesce(nullif(v_hint, ''), 'sqlstate:' || v_state);
end $$;
create temp table t_ids (k text primary key, id uuid);
create function pg_temp.put(p_k text, p_id uuid) returns uuid language sql as $$
    insert into t_ids values (p_k, p_id) on conflict (k) do update set id = excluded.id returning id $$;
create function pg_temp.id(p_k text) returns uuid language sql stable as $$ select t.id from t_ids t where t.k = p_k $$;
create function pg_temp.status(p_uid text) returns text language sql as $$
    select s.status from public.v_fe_onboarding_status s where s.user_id = p_uid::uuid $$;
create function pg_temp.details(p_addr text default 'Flat 3, MG Road, Pune 411001', p_pan text default 'ABCDE1234F',
                                p_last4 text default '1234') returns jsonb language sql immutable as $$
    select jsonb_build_object('full_name', 'Ravi  Kumar', 'father_or_spouse_name', 'Suresh Kumar', 'address', p_addr,
                              'dob', '1990-05-17', 'pan_no', p_pan, 'aadhaar_last4', p_last4, 'start_date', '2026-12-15') $$;
grant all on t_ids to authenticated, service_role;
grant execute on all functions in schema pg_temp to authenticated, service_role;

select public.load_fe_agreement_template('fe-joining', 2, '{"title": "DRAFT agreement"}'::jsonb, true);

-- =====================================================================
-- [1-14] Catalog: RLS, view, guards, grants
-- =====================================================================
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relname in ('fe_id_photos', 'fe_agreement_details', 'fe_agreement_templates',
                  'fe_agreements', 'fe_signed_copies', 'fe_signed_pages', 'fe_signed_copy_jobs') and c.relrowsecurity), 7,
    '[1] the seven fe_ tables exist with RLS on');
select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid = 'public.v_fe_onboarding_status'::regclass),
    '[2] v_fe_onboarding_status is security invoker');
select is((select count(*)::int from information_schema.role_table_grants
            where table_schema = 'public' and table_name like 'fe\_%' and grantee in ('authenticated', 'service_role', 'anon')
              and privilege_type <> 'SELECT'), 0,
    '[3] no INSERT / UPDATE / DELETE / TRUNCATE grant on fe_ tables for API roles');
select is((select count(*)::int from information_schema.role_table_grants
            where table_schema = 'public' and (table_name like 'fe\_%' or table_name = 'v_fe_onboarding_status') and grantee = 'anon'), 0,
    '[4] anon holds nothing on the fe_ tables or the status view');
select ok(not has_function_privilege('authenticated', 'public.claim_fe_signed_copy_jobs(int, text, int)', 'execute')
      and not has_function_privilege('authenticated', 'public.fe_signed_copy_context(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'public.record_fe_signed_copy_pdf(uuid, text, text, text, bigint)', 'execute')
      and not has_function_privilege('authenticated', 'public.release_fe_signed_copy_job(uuid, text)', 'execute')
      and not has_function_privilege('authenticated', 'public.complete_fe_signed_copy_job(uuid, text, text, text, boolean)', 'execute')
      and not has_function_privilege('authenticated', 'public.load_fe_agreement_template(text, int, jsonb, boolean)', 'execute'),
    '[5] job and template functions are closed to signed-in users');
select ok(has_function_privilege('service_role', 'public.claim_fe_signed_copy_jobs(int, text, int)', 'execute')
      and has_function_privilege('service_role', 'public.record_fe_signed_copy_pdf(uuid, text, text, text, bigint)', 'execute')
      and has_function_privilege('service_role', 'public.load_fe_agreement_template(text, int, jsonb, boolean)', 'execute'),
    '[6] the service role executes the job and template functions');
select is((select coalesce(array_agg(p.proname::text order by 1), '{}') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and (p.proname like '%fe\_%' escape '\')
              and has_function_privilege('anon', p.oid, 'execute')), '{}'::text[],
    '[7] anon executes no fe function');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""']) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('record_fe_id_photo', 'record_fe_id_ocr', 'start_fe_signed_copy',
                  'record_fe_signed_page', 'finish_fe_signed_copy', 'review_fe_id_photo', 'confirm_fe_details',
                  'create_fe_agreement', 'release_fe_agreement', 'withdraw_fe_agreement', 'record_office_signed_copy',
                  'review_fe_signed_copy', 'fe_upload_allowed', 'claim_fe_signed_copy_jobs', 'fe_signed_copy_context',
                  'record_fe_signed_copy_pdf', 'release_fe_signed_copy_job', 'complete_fe_signed_copy_job',
                  'load_fe_agreement_template')),
    '[8] FE / staff / job functions are security definer with an empty search_path');
select ok(not (select prosecdef from pg_proc where oid = 'public.fe_file_for_view(text, uuid)'::regprocedure),
    '[9] fe_file_for_view is security invoker (RLS decides)');
select ok(has_function_privilege('authenticated', 'public.record_fe_id_photo(text, text, text, bigint, text, uuid, boolean)', 'execute')
      and has_function_privilege('authenticated', 'public.review_fe_signed_copy(uuid, text, text)', 'execute')
      and has_function_privilege('authenticated', 'public.fe_upload_allowed(text, text, bigint)', 'execute')
      and has_function_privilege('authenticated', 'public.fe_file_for_view(text, uuid)', 'execute'),
    '[10] FE / staff / file functions are granted to authenticated (role checked inside)');
select ok(pg_get_functiondef('private.wake_pipeline()'::regprocedure) ~ 'fe_signed_copy_jobs'
      and pg_get_functiondef('private.wake_pipeline()'::regprocedure) ~ 'recording_cut_jobs'
      and pg_get_functiondef('private.wake_pipeline()'::regprocedure) ~ 'email_analysis_jobs'
      and pg_get_functiondef('private.wake_pipeline()'::regprocedure) ~ 'compiled_pdf_jobs'
      and pg_get_functiondef('private.wake_pipeline()'::regprocedure) ~ 'processing_jobs',
    '[11] wake_pipeline wakes for fe_signed_copy_jobs and keeps every earlier condition');
select ok(exists (select 1 from cron.job where jobname = 'pipeline-sweep' and command ~ 'wake_pipeline'),
    '[12] the 5-minute pipeline sweep calls wake_pipeline');
select is((select count(*)::int from pg_trigger t join pg_class c on c.oid = t.tgrelid
            where c.relname like 'fe\_%' and t.tgname like '%no_truncate'
              and c.relname not in ('fe_fees', 'fe_payments', 'fe_payment_events')),  -- D93 accounting tables: test 74
          7, '[13] every fe_ table refuses TRUNCATE');
select is((select count(*)::int from public.fe_agreement_templates where key = 'fe-joining' and active), 1,
    '[14] template loaded and active');

-- =====================================================================
-- [15-36] Cards: consent, idempotency, key layout, ask again, resend
-- =====================================================================
select pg_temp.as_user(pg_temp.u('a1'));
select is(pg_temp.status(pg_temp.u('f1')), 'cards_needed', '[15] f1 starts at cards_needed');
select is(pg_temp.err($$select pg_temp.photo('pan', 99, 99)$$), 'not_field', '[16] an admin cannot send a card photo (FE function)');

select pg_temp.as_user(pg_temp.u('f1'));
select is(pg_temp.err($$select pg_temp.photo('aadhaar_front', 1, 1, false)$$), 'consent_required', '[17] first photo needs consent');
select lives_ok($$select pg_temp.put('f1_front', pg_temp.photo('aadhaar_front', 1, 1))$$, '[18] f1 sends Aadhaar front with consent');
select ok((select consent_at is not null and created_at is not null from public.fe_id_photos where id = pg_temp.id('f1_front')),
    '[19] consent time recorded on the first photo');
select is(pg_temp.photo('aadhaar_front', 1, 1), pg_temp.id('f1_front'), '[20] same client_photo_id returns the same row');
select is(pg_temp.err($$select pg_temp.photo('aadhaar_front', 5, 5)$$), 'photo_not_needed',
    '[21] a second Aadhaar front while one is waiting: photo_not_needed');
select is(pg_temp.err(format($$select public.record_fe_id_photo('pan', %L, %L, 1000, 'image/jpeg', %L, true)$$,
          pg_temp.idkey(pg_temp.u('f2'), 'pan', 3), pg_temp.sha(3), pg_temp.cid(90))), 'bad_key',
    '[22] key under another user''s prefix refused');
select is(pg_temp.err(format($$select public.record_fe_id_photo('pan', %L, %L, 1000, 'image/jpeg', %L, true)$$,
          pg_temp.idkey(pg_temp.u('f1'), 'aadhaar_back', 3), pg_temp.sha(3), pg_temp.cid(90))), 'bad_key',
    '[23] key with the wrong kind refused');
select is(pg_temp.err(format($$select public.record_fe_id_photo('pan', %L, %L, 1000, 'image/jpeg', %L, true)$$,
          pg_temp.idkey(pg_temp.u('f1'), 'pan', 7), pg_temp.sha(3), pg_temp.cid(90))), 'bad_key',
    '[24] key whose sha differs from sha256 refused');
select is(pg_temp.err(format($$select public.record_fe_id_photo('pan', %L, %L, 1000, 'image/jpeg', %L, true)$$,
          'people/' || pg_temp.u('f1') || '/id/../../' || pg_temp.u('f2') || '/id/pan-' || pg_temp.sha(3) || '.jpg',
          pg_temp.sha(3), pg_temp.cid(90))), 'bad_key', '[25] key with ../ refused');
select is(pg_temp.err(format($$select public.record_fe_id_photo('pan', %L, %L, 1000, 'application/pdf', %L, true)$$,
          pg_temp.idkey(pg_temp.u('f1'), 'pan', 3), pg_temp.sha(3), pg_temp.cid(90))), 'bad_mime',
    '[26] a PDF is not a card photo');
select lives_ok($$select pg_temp.put('f1_back1', pg_temp.photo('aadhaar_back', 2, 2))$$, '[27] f1 sends Aadhaar back');
select is(pg_temp.status(pg_temp.u('f1')), 'cards_review', '[28] two of three cards sent: cards_review, the reviewer can start (FE reads own row)');
select lives_ok($$select pg_temp.put('f1_pan', pg_temp.photo('pan', 3, 3))$$, '[29] f1 sends PAN');
select is(pg_temp.status(pg_temp.u('f1')), 'cards_review', '[30] all three sent: cards_review');
select lives_ok($$select public.record_fe_id_ocr(pg_temp.id('f1_front'), 'GOVERNMENT OF INDIA 1234 5678 9012',
                                                 '[{"text": "1234 5678 9012", "box": [1, 2, 3, 4]}]', 1600)$$,
    '[31] device OCR recorded');
select lives_ok($$select public.record_fe_id_ocr(pg_temp.id('f1_front'), 'GOVERNMENT OF INDIA 1234 5678 9012',
                                                 '[{"text": "1234 5678 9012", "box": [1, 2, 3, 4]}]', 1600)$$,
    '[32] same OCR again is a retry');
select is(pg_temp.err($$select public.record_fe_id_ocr(pg_temp.id('f1_front'), 'other', null, 1600)$$), 'ocr_already_recorded',
    '[33] OCR is set once');
select is(pg_temp.err($$select public.review_fe_id_photo(pg_temp.id('f1_front'), 'accepted', null)$$), 'not_reviewer',
    '[34] an FE cannot review their own photo');

reset role;
select is((select count(*)::int from public.notifications where kind = 'fe_cards_sent' and dedupe_key = 'fe_cards_sent:' || pg_temp.u('f1')
            and user_id in (pg_temp.u('a1')::uuid, pg_temp.u('c1')::uuid)), 2,
    '[35] admin and orchestrator told that f1 sent their ID cards');
select is((select count(*)::int from public.notifications where kind = 'fe_cards_sent' and user_id = pg_temp.u('b1')::uuid), 0,
    '[36] the office employee is not told');

-- =====================================================================
-- [37-50] Review: ask again, resend, accept; set-once
-- =====================================================================
select pg_temp.as_user(pg_temp.u('b1'));
select is(pg_temp.err($$select public.review_fe_id_photo(pg_temp.ph(pg_temp.u('f1'), 2), 'accepted', null)$$), 'not_reviewer',
    '[37] an office employee cannot review cards');
select pg_temp.as_user(pg_temp.u('c1'));
select is(pg_temp.err($$select public.review_fe_id_photo(pg_temp.id('f1_back1'), 'ask_again', null)$$), 'bad_reason',
    '[38] ask again needs a reason');
select is(pg_temp.err($$select public.review_fe_id_photo(pg_temp.id('f1_back1'), 'ask_again', 'ab')$$), 'bad_reason',
    '[39] reason of 2 characters refused');
select lives_ok($$select public.review_fe_id_photo(pg_temp.id('f1_back1'), 'ask_again', 'back side blurred')$$,
    '[40] orchestrator asks again for the Aadhaar back');
select is(pg_temp.err($$select public.review_fe_id_photo(pg_temp.id('f1_back1'), 'accepted', null)$$), 'already_reviewed',
    '[41] a review is final');
select is(pg_temp.status(pg_temp.u('f1')), 'cards_review', '[42] one asked again, two still unreviewed: cards_review (20261215100000)');
reset role;
select is((select title from public.notifications where user_id = pg_temp.u('f1')::uuid and kind = 'fe_card_ask_again'),
    'Please send your Aadhaar again: back side blurred', '[43] the FE is told why');
select throws_ok(format($$update public.fe_id_photos set decision = 'accepted' where id = %L$$, pg_temp.id('f1_back1')),
    '42501', null, '[44] set-once decision cannot change twice (even as the owner)');
select throws_ok(format($$update public.fe_id_photos set sha256 = %L where id = %L$$, pg_temp.sha(77), pg_temp.id('f1_front')),
    '42501', null, '[45] core column of a photo cannot change');
select throws_ok(format($$delete from public.fe_id_photos where id = %L$$, pg_temp.id('f1_front')),
    '42501', null, '[46] a photo is never deleted');

select pg_temp.as_user(pg_temp.u('f1'));
select is(pg_temp.err($$select pg_temp.photo('aadhaar_back', 2, 6)$$), 'same_photo', '[47] the rejected bytes cannot be sent again');
select lives_ok($$select pg_temp.put('f1_back2', pg_temp.photo('aadhaar_back', 4, 4))$$, '[48] f1 sends a new Aadhaar back');
select is((select count(*)::int from public.fe_id_photos where user_id = pg_temp.u('f1')::uuid and kind = 'aadhaar_back'), 2,
    '[49] the old photo is kept beside the new one');
select pg_temp.as_user(pg_temp.u('a1'));
select lives_ok($$select public.review_fe_id_photo(pg_temp.id('f1_front'), 'accepted', null),
                         public.review_fe_id_photo(pg_temp.id('f1_back2'), 'accepted', ''),
                         public.review_fe_id_photo(pg_temp.id('f1_pan'), 'accepted', null)$$,
    '[50] admin accepts the three current cards');

-- =====================================================================
-- [51-66] Details (no full Aadhaar) and agreement creation / replacement / release
-- =====================================================================
select is(pg_temp.status(pg_temp.u('f1')), 'details_needed', '[51] all accepted: details_needed');
select is(pg_temp.err(format($$select public.confirm_fe_details(%L, pg_temp.details('House 123456789012, Pune'))$$, pg_temp.u('f1'))),
    'full_aadhaar_refused', '[52] 12 digits in a row refused');
select is(pg_temp.err(format($$select public.confirm_fe_details(%L, pg_temp.details('Aadhaar 1234 5678 9012, Pune'))$$, pg_temp.u('f1'))),
    'full_aadhaar_refused', '[53] 4 + 4 + 4 digits refused');
select is(pg_temp.err(format($$select public.confirm_fe_details(%L, pg_temp.details('पता १२३४५६७८९०१२ पुणे'))$$, pg_temp.u('f1'))),
    'full_aadhaar_refused', '[54] 12 Devanagari digits refused');
select is(pg_temp.err(format($$select public.confirm_fe_details(%L, pg_temp.details() || '{"aadhaar_last4": "123456789012"}')$$, pg_temp.u('f1'))),
    'full_aadhaar_refused', '[55] a full number in aadhaar_last4 refused');
select is(pg_temp.err(format($$select public.confirm_fe_details(%L, pg_temp.details(p_pan => 'ABCD1234F'))$$, pg_temp.u('f1'))),
    'bad_pan_no', '[56] malformed PAN refused');
select is(pg_temp.err(format($$select public.confirm_fe_details(%L, pg_temp.details() || '{"aadhaar_no": "x"}')$$, pg_temp.u('f1'))),
    'bad_details', '[57] unknown key refused');
select is(pg_temp.err(format($$select public.confirm_fe_details(%L, pg_temp.details())$$, pg_temp.u('f3'))),
    'cards_not_accepted', '[58] details need three accepted cards');
select lives_ok(format($$select pg_temp.put('f1_d1', public.confirm_fe_details(%L, pg_temp.details(p_pan => 'abcde1234f')))$$, pg_temp.u('f1')),
    '[59] admin confirms the details');
select is((select full_name || '|' || pan_no || '|' || aadhaar_last4 from public.fe_agreement_details where id = pg_temp.id('f1_d1')),
    'Ravi Kumar|ABCDE1234F|1234', '[60] name normalised, PAN upper-case, last 4 kept');
select lives_ok(format($$select pg_temp.put('f1_d2', public.confirm_fe_details(%L, pg_temp.details()))$$, pg_temp.u('f1')),
    '[61] a second confirmation (newest is current)');
select is(pg_temp.err(format($$select public.create_fe_agreement(%L, %L, 'fe-joining', 1, 4, 'A-F1-v1 · 0a0a0a0a', %L, %L, 5000)$$,
          pg_temp.u('f1'), pg_temp.id('f1_d1'), pg_temp.agkey(pg_temp.u('f1'), 10), pg_temp.sha(10))),
    'details_not_current', '[62] the agreement must use the current details');
select is(pg_temp.err(format($$select public.create_fe_agreement(%L, %L, 'fe-joining', 1, 4, 'A-F1-v1 · 0a0a0a0a', %L, %L, 5000)$$,
          pg_temp.u('f1'), pg_temp.id('f1_d2'), pg_temp.agkey(pg_temp.u('f2'), 10), pg_temp.sha(10))),
    'bad_key', '[63] agreement key under another user refused');
select is(pg_temp.err(format($$select public.create_fe_agreement(%L, %L, 'fe-joining', 7, 4, 'A-F1-v1 · 0a0a0a0a', %L, %L, 5000)$$,
          pg_temp.u('f1'), pg_temp.id('f1_d2'), pg_temp.agkey(pg_temp.u('f1'), 10), pg_temp.sha(10))),
    'template_not_found', '[64] unknown template version refused');
select lives_ok(format($$select pg_temp.put('f1_ag1', public.create_fe_agreement(%L, %L, 'fe-joining', 1, 3, 'A-F1-v1 · 0a0a0a0a', %L, %L, 5000))$$,
          pg_temp.u('f1'), pg_temp.id('f1_d2'), pg_temp.agkey(pg_temp.u('f1'), 10), pg_temp.sha(10)),
    '[65] agreement v1 generated');
select lives_ok(format($$select pg_temp.put('f1_ag2', public.create_fe_agreement(%L, %L, 'fe-joining', 1, 3, 'A-F1-v2 · 0b0b0b0b', %L, %L, 5000))$$,
          pg_temp.u('f1'), pg_temp.id('f1_d2'), pg_temp.agkey(pg_temp.u('f1'), 11), pg_temp.sha(11)),
    '[66] agreement v2 generated (reviewer regenerated)');

-- =====================================================================
-- [67-80] Release; FE sees only released agreements
-- =====================================================================
select is((select version::text || '|' || coalesce(withdraw_reason, '-') from public.fe_agreements where id = pg_temp.id('f1_ag1')),
    '1|replaced', '[67] the unreleased v1 was withdrawn as replaced');
select is((select version from public.fe_agreements where id = pg_temp.id('f1_ag2')), 2, '[68] version = max + 1');
select is(pg_temp.status(pg_temp.u('f1')), 'details_needed', '[69] generated but not released: still details_needed');
select pg_temp.as_user(pg_temp.u('f1'));
select is((select count(*)::int from public.fe_agreements), 0, '[70] the FE cannot read an unreleased agreement');
select is((select count(*)::int from public.fe_file_for_view('agreement', pg_temp.id('f1_ag2'))), 0,
    '[71] fe_file_for_view gives the FE nothing for an unreleased agreement');
select is(pg_temp.err(format($$select public.start_fe_signed_copy(%L, 'page_photos', %L)$$, pg_temp.id('f1_ag2'), pg_temp.cid(100))),
    'not_found', '[72] the FE cannot start a copy of an unreleased agreement');
select is(pg_temp.err(format($$select public.release_fe_agreement(%L)$$, pg_temp.id('f1_ag2'))), 'not_reviewer',
    '[73] the FE cannot release');
select pg_temp.as_user(pg_temp.u('c1'));
select is(pg_temp.err(format($$select public.release_fe_agreement(%L)$$, pg_temp.id('f1_ag1'))), 'agreement_withdrawn',
    '[74] a withdrawn agreement cannot be released');
select lives_ok(format($$select public.release_fe_agreement(%L)$$, pg_temp.id('f1_ag2')), '[75] orchestrator releases v2');
select is(pg_temp.err(format($$select public.release_fe_agreement(%L)$$, pg_temp.id('f1_ag2'))), 'already_released',
    '[76] release is set once');
select is(pg_temp.status(pg_temp.u('f1')), 'awaiting_signed_copy', '[77] released: awaiting_signed_copy');
select pg_temp.as_user(pg_temp.u('f1'));
select is((select array_agg(version order by version) from public.fe_agreements), array[2], '[78] the FE reads only the released v2');
select is((select file_name from public.fe_file_for_view('agreement', pg_temp.id('f1_ag2'))), 'agreement-v2.pdf',
    '[79] the FE can open the released agreement');
select is((select current_agreement_id from public.v_fe_onboarding_status where user_id = pg_temp.u('f1')::uuid), pg_temp.id('f1_ag2'),
    '[80] status view points at the released agreement');

-- =====================================================================
-- [81-100] Page photos: upload rules, pages, finish
-- =====================================================================
select lives_ok(format($$select pg_temp.put('f1_c1', public.start_fe_signed_copy(%L, 'page_photos', %L))$$, pg_temp.id('f1_ag2'), pg_temp.cid(101)),
    '[81] f1 starts a signed copy as page photos');
select is(public.start_fe_signed_copy(pg_temp.id('f1_ag2'), 'page_photos', pg_temp.cid(101)), pg_temp.cid(101),
    '[82] start is idempotent on client_copy_id (copy id = client id)');
select ok(public.fe_upload_allowed(pg_temp.pgkey(pg_temp.u('f1'), pg_temp.cid(101), 1, 21), 'image/jpeg', 1000),
    '[83] upload allowed: own page of an unfinished copy');
select ok(public.fe_upload_allowed(pg_temp.idkey(pg_temp.u('f1'), 'pan', 99), 'image/jpeg', 1000) = false,
    '[84] upload refused: a card that is not needed');
select ok(not public.fe_upload_allowed(pg_temp.pgkey(pg_temp.u('f2'), pg_temp.cid(101), 1, 21), 'image/jpeg', 1000),
    '[85] upload refused: another user''s prefix');
select ok(not public.fe_upload_allowed(pg_temp.agkey(pg_temp.u('f1'), 12), 'application/pdf', 1000),
    '[86] upload refused: an FE cannot put an agreement');
select ok(not public.fe_upload_allowed(pg_temp.cpkey(pg_temp.u('f1'), pg_temp.cid(101), 31), 'application/pdf', 1000),
    '[87] upload refused: a PDF into a page-photos copy');
select ok(not public.fe_upload_allowed(pg_temp.pgkey(pg_temp.u('f1'), pg_temp.cid(101), 1, 21), 'image/png', 1000),
    '[88] upload refused: extension does not match the type');
select ok(not public.fe_upload_allowed(pg_temp.pgkey(pg_temp.u('f1'), pg_temp.cid(101), 1, 21), 'image/jpeg', 20971521),
    '[89] upload refused: image over 20 MB');
select ok(not public.fe_upload_allowed('people/' || pg_temp.u('f1') || '/signed/../id/pan-' || pg_temp.sha(9) || '.jpg', 'image/jpeg', 1000),
    '[90] upload refused: ../ in the key');
select lives_ok(format($$select public.record_fe_signed_page(%L, 1, %L, %L, 1000, 'image/jpeg', 'A-F1-v2 · 0b0b0b0b · page 1 of 3')$$,
          pg_temp.cid(101), pg_temp.pgkey(pg_temp.u('f1'), pg_temp.cid(101), 1, 21), pg_temp.sha(21)),
    '[91] page 1 recorded with the code read');
select is(public.record_fe_signed_page(pg_temp.cid(101), 1, pg_temp.pgkey(pg_temp.u('f1'), pg_temp.cid(101), 1, 21), pg_temp.sha(21),
                                       1000, 'image/jpeg', null),
          (select id from public.fe_signed_pages where copy_id = pg_temp.cid(101) and page_no = 1), '[92] same page + sha is a retry');
select is(pg_temp.err(format($$select public.record_fe_signed_page(%L, 1, %L, %L, 1000, 'image/jpeg', null)$$,
          pg_temp.cid(101), pg_temp.pgkey(pg_temp.u('f1'), pg_temp.cid(101), 1, 24), pg_temp.sha(24))),
    'page_already_sent', '[93] another photo for page 1 refused');
select is(pg_temp.err(format($$select public.record_fe_signed_page(%L, 2, %L, %L, 1000, 'image/jpeg', null)$$,
          pg_temp.cid(101), pg_temp.pgkey(pg_temp.u('f1'), pg_temp.cid(101), 3, 22), pg_temp.sha(22))),
    'bad_key', '[94] page key with the wrong page number refused');
select lives_ok(format($$select public.record_fe_signed_page(%L, 3, %L, %L, 1000, 'image/jpeg', null)$$,
          pg_temp.cid(101), pg_temp.pgkey(pg_temp.u('f1'), pg_temp.cid(101), 3, 23), pg_temp.sha(23)), '[95] page 3 recorded');
select is(pg_temp.err(format($$select public.finish_fe_signed_copy(%L)$$, pg_temp.cid(101))), 'pages_missing',
    '[96] finish refused while page 2 is missing');
select lives_ok(format($$select public.record_fe_signed_page(%L, 2, %L, %L, 1000, 'image/jpeg', null)$$,
          pg_temp.cid(101), pg_temp.pgkey(pg_temp.u('f1'), pg_temp.cid(101), 2, 22), pg_temp.sha(22)), '[97] page 2 recorded');
select lives_ok(format($$select public.finish_fe_signed_copy(%L)$$, pg_temp.cid(101)), '[98] f1 sends the signed copy');
select is(pg_temp.err(format($$select public.record_fe_signed_page(%L, 4, %L, %L, 1000, 'image/jpeg', null)$$,
          pg_temp.cid(101), pg_temp.pgkey(pg_temp.u('f1'), pg_temp.cid(101), 4, 25), pg_temp.sha(25))),
    'copy_finished', '[99] no page after the copy is sent');
select is(pg_temp.status(pg_temp.u('f1')), 'signed_review', '[100] sent: signed_review');

-- =====================================================================
-- [101-118] Compile job (service role) and review
-- =====================================================================
reset role;
select is((select status || '|' || attempts from public.fe_signed_copy_jobs where copy_id = pg_temp.cid(101)), 'queued|0',
    '[101] one compile job queued');
select is((select count(*)::int from public.notifications where kind = 'fe_signed_copy_sent'
            and dedupe_key = 'fe_signed_copy_sent:' || pg_temp.cid(101)
            and user_id in (pg_temp.u('a1')::uuid, pg_temp.u('c1')::uuid)), 2, '[102] admin + orchestrator told of the signed copy');
select pg_temp.as_user(pg_temp.u('a1'));
select is(pg_temp.err(format($$select public.review_fe_signed_copy(%L, 'accepted', null)$$, pg_temp.cid(101))), 'pdf_not_ready',
    '[103] accepting needs the compiled PDF');
select throws_ok($$select * from public.claim_fe_signed_copy_jobs(5, 'w1', 5)$$, '42501', null,
    '[104] an admin cannot claim compile jobs');
select pg_temp.as_user(pg_temp.u('f1'));
select throws_ok(format($$select public.record_fe_signed_copy_pdf(%L, 'w1', 'x', 'y', 1)$$,
          (select id from public.fe_signed_copy_jobs where copy_id = pg_temp.cid(101))), '42501', null,
    '[105] the FE cannot record a compiled PDF');
select throws_ok($$select public.load_fe_agreement_template('fe-joining', 9, '{}', true)$$, '42501', null,
    '[106] the FE cannot load a template');

select pg_temp.as_service();
select is((select count(*)::int from public.claim_fe_signed_copy_jobs(5, 'w1', 5)), 1, '[107] the runner claims the job');
select is((select jsonb_array_length(c -> 'pages') || '|' || (c -> 'agreement' ->> 'page_count') || '|' || (c -> 'agreement' ->> 'page_code')
             || '|' || (c -> 'pages' -> 0 ->> 'r2_key')
             from (select public.fe_signed_copy_context(j.id) c from public.fe_signed_copy_jobs j where j.copy_id = pg_temp.cid(101)) x),
    '3|3|A-F1-v2 · 0b0b0b0b|' || pg_temp.pgkey(pg_temp.u('f1'), pg_temp.cid(101), 1, 21), '[108] context lists the pages in order');
select lives_ok(format($$select public.complete_fe_signed_copy_job(%L, 'w1', 'failed', 'R2 read failed', false)$$,
          (select id from public.fe_signed_copy_jobs where copy_id = pg_temp.cid(101))), '[109] a failed try');
reset role;
select is((select status || '|' || attempts || '|' || (run_after > now()) from public.fe_signed_copy_jobs where copy_id = pg_temp.cid(101)),
    'queued|1|true', '[110] failed with attempts left: back to the queue with back-off');
update public.fe_signed_copy_jobs set run_after = now() where copy_id = pg_temp.cid(101);
select pg_temp.as_service();
select is((select count(*)::int from public.claim_fe_signed_copy_jobs(5, 'w2', 5)), 1, '[111] claimed again');
select is(pg_temp.err(format($$select public.record_fe_signed_copy_pdf(%L, 'w2', %L, %L, 9000)$$,
          (select id from public.fe_signed_copy_jobs where copy_id = pg_temp.cid(101)),
          pg_temp.cpkey(pg_temp.u('f2'), pg_temp.cid(101), 30), pg_temp.sha(30))), 'sqlstate:22023',
    '[112] compiled PDF key under another user refused');
select is(pg_temp.err(format($$select public.record_fe_signed_copy_pdf(%L, 'w1', %L, %L, 9000)$$,
          (select id from public.fe_signed_copy_jobs where copy_id = pg_temp.cid(101)),
          pg_temp.cpkey(pg_temp.u('f1'), pg_temp.cid(101), 30), pg_temp.sha(30))), 'sqlstate:22023',
    '[113] another worker cannot record');
select lives_ok(format($$select public.record_fe_signed_copy_pdf(%L, 'w2', %L, %L, 9000)$$,
          (select id from public.fe_signed_copy_jobs where copy_id = pg_temp.cid(101)),
          pg_temp.cpkey(pg_temp.u('f1'), pg_temp.cid(101), 30), pg_temp.sha(30)), '[114] compiled PDF recorded');
reset role;
select is((select j.status || '|' || c.sha256 from public.fe_signed_copy_jobs j join public.fe_signed_copies c on c.id = j.copy_id
            where j.copy_id = pg_temp.cid(101)), 'done|' || pg_temp.sha(30), '[115] job done, PDF on the copy');

select pg_temp.as_user(pg_temp.u('a1'));
select lives_ok(format($$select public.review_fe_signed_copy(%L, 'accepted', null)$$, pg_temp.cid(101)), '[116] admin accepts');
select is((select status || '|' || agreement_signed || '|' || current_agreement_id from public.v_fe_onboarding_status
            where user_id = pg_temp.u('f1')::uuid), 'active|true|' || pg_temp.id('f1_ag2'), '[117] f1 is active');
select is(pg_temp.err(format($$select public.review_fe_signed_copy(%L, 'ask_again', 'page 2 not signed')$$, pg_temp.cid(101))),
    'already_reviewed', '[118] the review of a copy is final');

-- =====================================================================
-- [119-124] After acceptance; set-once on copies and agreements
-- =====================================================================
reset role;
select throws_ok(format($$update public.fe_signed_copies set review_decision = 'ask_again', reason = 'xyz' where id = %L$$, pg_temp.cid(101)),
    '42501', null, '[119] review_decision cannot change twice');
select throws_ok(format($$update public.fe_signed_copies set sha256 = %L where id = %L$$, pg_temp.sha(31), pg_temp.cid(101)),
    '42501', null, '[120] the PDF of a copy is set once');
select throws_ok(format($$update public.fe_agreements set released_at = now() + interval '1 minute' where id = %L$$, pg_temp.id('f1_ag2')),
    '42501', null, '[121] released_at cannot change twice');
select throws_ok(format($$delete from public.fe_signed_pages where copy_id = %L$$, pg_temp.cid(101)),
    '42501', null, '[122] signed pages are never deleted');
select throws_ok($$truncate public.fe_signed_copy_jobs$$, '42501', null, '[123] compile jobs cannot be truncated');
select is((select title from public.notifications where user_id = pg_temp.u('f1')::uuid and kind = 'fe_agreement_ready'),
    'Your agreement is ready: print, sign and send it back', '[124] the FE was told the agreement is ready');

-- =====================================================================
-- [125-139] f2: scanned PDF path with ask again; another FE's rows stay hidden
-- =====================================================================
select pg_temp.as_user(pg_temp.u('f2'));
select lives_ok($$select pg_temp.photo('aadhaar_front', 41, 41), pg_temp.photo('aadhaar_back', 42, 42), pg_temp.photo('pan', 43, 43)$$,
    '[125] f2 sends three cards');
select is((select count(*)::int from public.fe_id_photos) + (select count(*)::int from public.fe_agreements)
          + (select count(*)::int from public.fe_agreement_details) + (select count(*)::int from public.fe_signed_copies)
          + (select count(*)::int from public.fe_signed_pages) + (select count(*)::int from public.fe_signed_copy_jobs),
    3, '[126] f2 reads only their own three photos, nothing of f1');
select is((select count(*)::int from public.v_fe_onboarding_status), 1, '[127] f2 reads only their own status row');
select is((select count(*)::int from public.fe_file_for_view('id_photo', pg_temp.id('f1_front'))), 0,
    '[128] f2 cannot open f1''s card');
select is(pg_temp.err(format($$select public.record_fe_signed_page(%L, 5, %L, %L, 1000, 'image/jpeg', null)$$,
          pg_temp.cid(101), pg_temp.pgkey(pg_temp.u('f2'), pg_temp.cid(101), 5, 26), pg_temp.sha(26))),
    'not_found', '[129] f2 cannot add a page to f1''s copy');
select is(pg_temp.err(format($$select public.record_fe_id_ocr(%L, 'x', null, 10)$$, pg_temp.id('f1_front'))),
    'not_found', '[130] f2 cannot record OCR on f1''s photo');
select pg_temp.as_user(pg_temp.u('c1'));
select lives_ok(format($$select public.review_fe_id_photo(pg_temp.ph(%1$L, 41), 'accepted', null),
                               public.review_fe_id_photo(pg_temp.ph(%1$L, 42), 'accepted', null),
                               public.review_fe_id_photo(pg_temp.ph(%1$L, 43), 'accepted', null),
                               pg_temp.put('f2_ag', public.create_fe_agreement(%1$L, public.confirm_fe_details(%1$L, pg_temp.details()),
                                   'fe-joining', 1, 2, 'A-F2-v1 · 2c2c2c2c', pg_temp.agkey(%1$L, 44), pg_temp.sha(44), 4000))$$,
          pg_temp.u('f2')), '[131] f2 cards accepted, details confirmed, agreement generated');
select lives_ok(format($$select public.release_fe_agreement(%L)$$, pg_temp.id('f2_ag')), '[132] released');
select pg_temp.as_user(pg_temp.u('f2'));
select lives_ok(format($$select public.start_fe_signed_copy(%L, 'scanned_pdf', %L)$$, pg_temp.id('f2_ag'), pg_temp.cid(201)),
    '[133] f2 starts a scanned-PDF copy');
select ok(public.fe_upload_allowed(pg_temp.cpkey(pg_temp.u('f2'), pg_temp.cid(201), 45), 'application/pdf', 26214400)
      and not public.fe_upload_allowed(pg_temp.cpkey(pg_temp.u('f2'), pg_temp.cid(201), 45), 'application/pdf', 26214401),
    '[134] scanned PDF upload allowed up to 25 MB');
select is(pg_temp.err(format($$select public.finish_fe_signed_copy(%L)$$, pg_temp.cid(201))), 'bad_sha256',
    '[135] a scanned copy needs the PDF');
select is(pg_temp.err(format($$select public.finish_fe_signed_copy(%L, %L, %L, 3000)$$, pg_temp.cid(201),
          pg_temp.cpkey(pg_temp.u('f2'), pg_temp.cid(201), 45), pg_temp.sha(46))), 'bad_key', '[136] key / sha mismatch refused');
select lives_ok(format($$select public.finish_fe_signed_copy(%L, %L, %L, 3000)$$, pg_temp.cid(201),
          pg_temp.cpkey(pg_temp.u('f2'), pg_temp.cid(201), 45), pg_temp.sha(45)), '[137] scanned PDF sent');
select is(pg_temp.err(format($$select public.start_fe_signed_copy(%L, 'scanned_pdf', %L)$$, pg_temp.id('f2_ag'), pg_temp.cid(202))),
    'copy_under_review', '[138] no second copy while one waits for review');
select is((select count(*)::int from public.fe_signed_copy_jobs), 0, '[139] no compile job for a scanned PDF');

-- =====================================================================
-- [140-147] f2: ask again, resend, accept
-- =====================================================================
select pg_temp.as_user(pg_temp.u('c1'));
select lives_ok(format($$select public.review_fe_signed_copy(%L, 'ask_again', 'page 2 not signed')$$, pg_temp.cid(201)),
    '[140] orchestrator asks for the signed copy again');
select is(pg_temp.status(pg_temp.u('f2')), 'awaiting_signed_copy', '[141] asked again: awaiting_signed_copy');
reset role;
select is((select title from public.notifications where user_id = pg_temp.u('f2')::uuid and kind = 'fe_signed_copy_ask_again'),
    'Please send the signed agreement again: page 2 not signed', '[142] the FE is told why');
select pg_temp.as_user(pg_temp.u('f2'));
select lives_ok(format($$select public.start_fe_signed_copy(%L, 'scanned_pdf', %L),
                               public.finish_fe_signed_copy(%L, %L, %L, 3000)$$, pg_temp.id('f2_ag'), pg_temp.cid(202),
          pg_temp.cid(202), pg_temp.cpkey(pg_temp.u('f2'), pg_temp.cid(202), 46), pg_temp.sha(46)), '[143] f2 sends a new scan');
select lives_ok(format($$select public.finish_fe_signed_copy(%L, %L, %L, 3000)$$, pg_temp.cid(202),
          pg_temp.cpkey(pg_temp.u('f2'), pg_temp.cid(202), 46), pg_temp.sha(46)), '[144] finishing again is a retry');
select is((select count(*)::int from public.fe_signed_copies), 2, '[145] both attempts kept');
select pg_temp.as_user(pg_temp.u('c1'));
select lives_ok(format($$select public.review_fe_signed_copy(%L, 'accepted', null)$$, pg_temp.cid(202)), '[146] accepted');
select is(pg_temp.status(pg_temp.u('f2')), 'active', '[147] f2 is active');

-- =====================================================================
-- [148-160] f4: office upload, a new version, withdraw
-- =====================================================================
select pg_temp.as_user(pg_temp.u('f4'));
select lives_ok($$select pg_temp.photo('aadhaar_front', 51, 51), pg_temp.photo('aadhaar_back', 52, 52), pg_temp.photo('pan', 53, 53)$$,
    '[148] f4 sends three cards');
select pg_temp.as_user(pg_temp.u('a1'));
select lives_ok(format($$select public.review_fe_id_photo(pg_temp.ph(%1$L, 51), 'accepted', null),
                               public.review_fe_id_photo(pg_temp.ph(%1$L, 52), 'accepted', null),
                               public.review_fe_id_photo(pg_temp.ph(%1$L, 53), 'accepted', null),
                               pg_temp.put('f4_ag1', public.create_fe_agreement(%1$L, public.confirm_fe_details(%1$L, pg_temp.details()),
                                   'fe-joining', 1, 2, 'A-F4-v1 · 3d3d3d3d', pg_temp.agkey(%1$L, 54), pg_temp.sha(54), 4000))$$,
          pg_temp.u('f4')), '[149] f4 agreement generated');
select ok(public.fe_upload_allowed(pg_temp.cpkey(pg_temp.u('f4'), pg_temp.cid(401), 56), 'application/pdf', 1000)
      and public.fe_upload_allowed(pg_temp.agkey(pg_temp.u('f4'), 55), 'application/pdf', 1000)
      and not public.fe_upload_allowed(pg_temp.idkey(pg_temp.u('f4'), 'pan', 57), 'image/jpeg', 1000)
      and not public.fe_upload_allowed(pg_temp.cpkey(pg_temp.u('f1'), pg_temp.cid(101), 56), 'application/pdf', 1000),
    '[150] admin may upload an agreement and an office copy, not a card or into an FE''s copy');
select is(pg_temp.err(format($$select public.record_office_signed_copy(%L, %L, %L, 3000, %L)$$, pg_temp.id('f4_ag1'),
          pg_temp.cpkey(pg_temp.u('f4'), pg_temp.cid(401), 56), pg_temp.sha(56), pg_temp.cid(401))), 'agreement_not_released',
    '[151] an office copy needs a released agreement');
select lives_ok(format($$select public.release_fe_agreement(%L)$$, pg_temp.id('f4_ag1')), '[152] released');
select is(pg_temp.err(format($$select public.record_office_signed_copy(%L, %L, %L, 3000, %L)$$, pg_temp.id('f4_ag1'),
          pg_temp.cpkey(pg_temp.u('f4'), pg_temp.cid(402), 56), pg_temp.sha(56), pg_temp.cid(401))), 'bad_key',
    '[153] office copy key must carry the client copy id');
select lives_ok(format($$select public.record_office_signed_copy(%L, %L, %L, 3000, %L)$$, pg_temp.id('f4_ag1'),
          pg_temp.cpkey(pg_temp.u('f4'), pg_temp.cid(401), 56), pg_temp.sha(56), pg_temp.cid(401)), '[154] admin uploads the paper copy');
select is(pg_temp.status(pg_temp.u('f4')), 'signed_review', '[155] office upload: signed_review');
select lives_ok(format($$select public.review_fe_signed_copy(%L, 'accepted', null)$$, pg_temp.cid(401)), '[156] accepted');
select lives_ok(format($$select pg_temp.put('f4_ag2', public.create_fe_agreement(%1$L, %2$L, 'fe-joining', 1, 2, 'A-F4-v2 · 3e3e3e3e',
                                 pg_temp.agkey(%1$L, 55), pg_temp.sha(55), 4000))$$,
          pg_temp.u('f4'), (select d.id from public.fe_agreement_details d where d.user_id = pg_temp.u('f4')::uuid)),
    '[157] a new version for f4 (renewal)');
select ok((select withdrawn_at is null from public.fe_agreements where id = pg_temp.id('f4_ag1'))
          and pg_temp.status(pg_temp.u('f4')) = 'active', '[158] the signed v1 is not replaced; f4 stays active');
select is(pg_temp.err(format($$select public.withdraw_fe_agreement(%L, 'x')$$, pg_temp.id('f4_ag1'))), 'bad_reason',
    '[159] withdraw needs a reason');
select lives_ok(format($$select public.withdraw_fe_agreement(%L, 'new terms from January')$$, pg_temp.id('f4_ag1')),
    '[160] admin withdraws the signed v1');

-- =====================================================================
-- [161-171] Withdraw outcome; office reads only the view; audit; direct writes
-- =====================================================================
select is(pg_temp.status(pg_temp.u('f4')), 'details_needed', '[161] v1 withdrawn, v2 not released: details_needed');
select is(pg_temp.err(format($$select public.withdraw_fe_agreement(%L, 'again please')$$, pg_temp.id('f4_ag1'))), 'already_withdrawn',
    '[162] withdraw is set once');

select pg_temp.as_user(pg_temp.u('b1'));
select is((select count(*)::int from public.fe_id_photos) + (select count(*)::int from public.fe_agreements)
          + (select count(*)::int from public.fe_agreement_details) + (select count(*)::int from public.fe_signed_copies)
          + (select count(*)::int from public.fe_signed_pages) + (select count(*)::int from public.fe_signed_copy_jobs)
          + (select count(*)::int from public.fe_agreement_templates), 0,
    '[163] the office employee reads no row of any fe_ table');
select is((select string_agg(s.status, ',' order by s.user_id) from public.v_fe_onboarding_status s
            where s.user_id in (pg_temp.u('f1')::uuid, pg_temp.u('f2')::uuid, pg_temp.u('f3')::uuid, pg_temp.u('f4')::uuid)),
    'active,active,cards_needed,details_needed', '[164] the office employee reads every FE''s status from the view');
select ok(not public.fe_upload_allowed(pg_temp.agkey(pg_temp.u('f1'), 12), 'application/pdf', 1000)
      and (select count(*) from public.fe_file_for_view('agreement', pg_temp.id('f1_ag2'))) = 0,
    '[165] the office employee can neither upload nor open fe files');
select throws_ok(format($$select public.create_fe_agreement(%L, %L, 'fe-joining', 1, 2, 'A-x', 'k', 's', 1)$$, pg_temp.u('f3'), pg_temp.id('f1_d2')),
    '42501', null, '[166] the office employee cannot call staff fe functions');

select pg_temp.as_user(pg_temp.u('f3'));
select throws_ok(format($$insert into public.fe_id_photos (user_id, kind, r2_key, sha256, size_bytes, mime, client_photo_id)
                          values (%L, 'pan', 'k', %L, 1, 'image/jpeg', %L)$$, pg_temp.u('f3'), pg_temp.sha(60), pg_temp.cid(600)),
    '42501', null, '[167] direct INSERT refused');
select throws_ok($$update public.fe_agreements set page_count = 1 where true$$, '42501', null, '[168] direct UPDATE refused');
select throws_ok($$delete from public.fe_signed_copies where true$$, '42501', null, '[169] direct DELETE refused');

reset role;
select is((select string_agg(distinct action, ',' order by action) from public.audit_log
            where action like 'FE\_%' and (new_data ->> 'user_id') = pg_temp.u('f1')),
    'FE_AGREEMENT_CREATED,FE_AGREEMENT_RELEASED,FE_CARD_ACCEPTED,FE_CARD_ASKED_AGAIN,FE_CARD_OCR_RECORDED,FE_CARD_SENT,'
    'FE_DETAILS_CONFIRMED,FE_SIGNED_COPY_ACCEPTED,FE_SIGNED_COPY_COMPILED,FE_SIGNED_COPY_SENT,FE_SIGNED_COPY_STARTED,FE_SIGNED_PAGE_SENT',
    '[170] every step of f1 is in the audit log');
select ok(not exists (select 1 from public.audit_log where action like 'FE\_%'
                       and (new_data::text ~ 'ABCDE1234F' or new_data::text ~ '1234 5678 9012')),
    '[171] no PAN or Aadhaar number in the audit rows');

select * from finish();
rollback;
