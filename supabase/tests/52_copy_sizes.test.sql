-- D73 copy sizes (20261201000000_copy_sizes.sql): record_device_derivative accepts 512 / 1024 and still
-- 384 / 1600 (older APKs), nothing else; record_device_ocr's source_width is the long edge of the image
-- read (1600 from older APKs, 256..8192); prepare_report_version / prepare_report_preview give every photo
-- `category_needs_ocr` (placement category, else any active label, else false). Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(26);

-- ---------------------------------------------------------------------
-- Fixture (prefix 52): b1 office (owns C1), f1 field (task T1 on C1).
-- Categories cs_scene (no OCR), cs_doc (needs OCR), cs_rc (needs OCR, in no section of the template).
-- Template CSZ: claim (fields), vehicle [cs_scene], documents [cs_doc].
-- C1 office_review, photos by f1: P1 cs_scene, P2 cs_doc, P3 unlabelled, P4 cs_rc.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','52000000-0000-4000-8000-0000000000b1','authenticated','authenticated','cs-off1@example.com',null,'{"role":"office","full_name":"CS Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','52000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919852000001','{"role":"field","full_name":"CS Field"}','{}');
insert into public.insurers (id, name, code) values ('52100000-0000-4000-8000-000000000001', 'Copy Size Insurer', 'CSZ');
insert into public.evidence_categories (id, code, name, needs_ocr) values
 ('52900000-0000-4000-8000-000000000001', 'cs_scene', 'Scene photo', false),
 ('52900000-0000-4000-8000-000000000002', 'cs_doc', 'Claim form', true),
 ('52900000-0000-4000-8000-000000000003', 'cs_rc', 'Registration certificate', true);
select public.load_case_template('{"insurer_code":"CSZ","claim_type":"motor","variant":"od","name":"CSZ OD","output_formats":["pdf"],
  "sections":[{"key":"claim","title":"Claim","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake"}]},
     {"key":"vehicle","title":"Vehicle","categories":["cs_scene"],"fields":[{"key":"odometer","label":"Odometer","type":"number"}]},
     {"key":"documents","title":"Documents","categories":["cs_doc"],"fields":[{"key":"remarks","label":"Remarks"}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select '52300000-0000-4000-8000-000000000001', '52100000-0000-4000-8000-000000000001', 'CSZ-1', 'motor', t.id,
       '52000000-0000-4000-8000-0000000000b1', 'office_review'
  from public.case_templates t where t.insurer_id = '52100000-0000-4000-8000-000000000001' and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id) values
 ('52400000-0000-4000-8000-000000000001', '52300000-0000-4000-8000-000000000001', 'Spot visit', '52000000-0000-4000-8000-0000000000f1');
insert into public.evidence (id, case_id, task_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by)
select ('52800000-0000-4000-8000-00000000000' || n)::uuid, '52300000-0000-4000-8000-000000000001',
       '52400000-0000-4000-8000-000000000001', 'photo', 'camera',
       'cases/52300000-0000-4000-8000-000000000001/tasks/52400000-0000-4000-8000-000000000001/' || repeat(n || 'c', 32) || '.jpg',
       'image/jpeg', repeat(n || 'c', 32), '52000000-0000-4000-8000-0000000000f1'
  from unnest(array['1', '2', '3', '4']) n;
insert into public.evidence_labels (evidence_id, category_id, confidence, source)
values ('52800000-0000-4000-8000-000000000001', '52900000-0000-4000-8000-000000000001', 0.9, 'model'),
       ('52800000-0000-4000-8000-000000000002', '52900000-0000-4000-8000-000000000002', 0.9, 'model'),
       ('52800000-0000-4000-8000-000000000004', '52900000-0000-4000-8000-000000000003', 0.9, 'model');

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.sha(p_n int) returns text language sql as $$ select repeat(p_n::text || 'c', 32) $$;
-- the device RPC for photo P<n>, width w, copy hash repeat(ch, 64)
create function pg_temp.copy(p_n int, p_w int, p_ch text) returns jsonb language sql as $$
    select public.record_device_derivative('52300000-0000-4000-8000-000000000001', pg_temp.sha(p_n), p_w,
        'derived/52300000-0000-4000-8000-000000000001/' || pg_temp.sha(p_n) || '/w' || p_w || '-' || repeat(p_ch, 64) || '.jpg',
        repeat(p_ch, 64), 1000, p_w, (p_w * 3) / 4) $$;
create function pg_temp.ocr(p_n int, p_w int) returns jsonb language sql as $$
    select public.record_device_ocr('52300000-0000-4000-8000-000000000001', pg_temp.sha(p_n), p_w, 'mlkit-test', 'latin',
        'MH 12 AB 3456', '[{"text":"MH 12 AB 3456","bbox":[10,20,300,40],"conf":0.95,"line":0}]', 0.95, null) $$;
-- photos of a prepared payload as 'section:evidence n:placement:category_needs_ocr'
create function pg_temp.flags(p jsonb) returns text language sql as $$
    select coalesce(string_agg(x->>'section_key' || ':' || right(x->>'evidence_id', 1) || ':' || coalesce(x->>'placement', '-')
                               || ':' || coalesce(x->>'category_needs_ocr', 'missing'), ' | ' order by o), '')
      from jsonb_array_elements(p -> 'photos') with ordinality t(x, o) $$;
create function pg_temp.unplaced(p jsonb) returns text language sql as $$
    select coalesce(string_agg(right(x->>'evidence_id', 1) || ':' || coalesce(x->>'category_needs_ocr', 'missing'), ',' order by o), '')
      from jsonb_array_elements(p -> 'unplaced_photos') with ordinality t(x, o) $$;

-- =====================================================================
-- [1-7] Copy widths
-- =====================================================================
select pg_temp.as_user('52000000-0000-4000-8000-0000000000f1');
select is(pg_temp.copy(1, 512, 'a') ->> 'recorded', 'true', '[1] the 512 copy is recorded');
select is(pg_temp.copy(1, 1024, 'b') ->> 'recorded', 'true', '[2] the 1024 copy is recorded');
select is(pg_temp.copy(1, 384, 'd') ->> 'recorded', 'true', '[3] an older APK''s 384 copy is still recorded');
select is(pg_temp.copy(1, 1600, 'e') ->> 'recorded', 'true', '[4] an older APK''s 1600 copy is still recorded');
select throws_ok($$select pg_temp.copy(2, 800, 'a')$$, '22023', 'Width must be 512 or 1024 (384 or 1600 from older app versions)',
    '[5] any other width is refused');
select is(pg_temp.copy(1, 1024, 'b') ->> 'recorded', 'false', '[6] the same call again changes nothing');
reset role;
select throws_ok($$insert into public.evidence_derivatives (evidence_id, width, storage_path, sha256)
                   values ('52800000-0000-4000-8000-000000000002', 800,
                           'derived/52300000-0000-4000-8000-000000000001/' || pg_temp.sha(2) || '/w800-' || repeat('a', 64) || '.jpg', repeat('a', 64))$$,
    '23514', null, '[7] the table check allows 384, 512, 1024, 1600 only');

-- =====================================================================
-- [8-15] Device OCR source width
-- =====================================================================
select pg_temp.as_user('52000000-0000-4000-8000-0000000000f1');
select is(pg_temp.ocr(1, 1600) ->> 'recorded', 'true', '[8] 1600 (older APKs, the 1600 copy) accepted');
select is(pg_temp.ocr(2, 2048) ->> 'recorded', 'true', '[9] 2048 (the original''s long edge) accepted');
select is(pg_temp.ocr(3, 1024) ->> 'recorded', 'true', '[10] 1024 (a small picked image) accepted');
select throws_ok($$select pg_temp.ocr(4, 100)$$, '22023', 'Source width must be the long edge in pixels of the image read (256 to 8192)',
    '[11] 100 refused');
select throws_ok($$select pg_temp.ocr(4, 9000)$$, '22023', null, '[12] 9000 refused');
select throws_ok($$select pg_temp.ocr(4, null)$$, '22023', null, '[13] a missing width is refused');
reset role;
select is((select string_agg(right(o.evidence_id::text, 1) || ':' || o.source_width, ',' order by o.evidence_id)
             from public.evidence_ocr o
            where o.evidence_id in (select id from public.evidence where case_id = '52300000-0000-4000-8000-000000000001')),
    '1:1600,2:2048,3:1024', '[14] the width is stored as sent');
select is((select pg_get_constraintdef(oid) from pg_constraint where conname = 'evidence_ocr_source_width_check'),
    'CHECK (((source_width IS NULL) OR ((source_width >= 256) AND (source_width <= 8192))))', '[15] the column check matches');

-- =====================================================================
-- [16-26] category_needs_ocr in prepare_report_version / prepare_report_preview
-- =====================================================================
select pg_temp.as_user('52000000-0000-4000-8000-0000000000b1');
select is(pg_temp.flags(public.prepare_report_version('52300000-0000-4000-8000-000000000001')),
    'vehicle:1:-:false | documents:2:-:true', '[16] scene photo false, document photo true');
select is(pg_temp.unplaced(public.prepare_report_version('52300000-0000-4000-8000-000000000001')),
    '3:false,4:true', '[17] unplaced: unlabelled false; labelled in a category that needs OCR true');
select is((select count(*)::int
             from jsonb_array_elements((select (p -> 'photos') || (p -> 'unplaced_photos')
                                          from public.prepare_report_version('52300000-0000-4000-8000-000000000001') p)) x
            where jsonb_typeof(x -> 'category_needs_ocr') is distinct from 'boolean'), 0, '[18] always a boolean');
select is(jsonb_path_query_first(public.prepare_report_version('52300000-0000-4000-8000-000000000001'),
                                 '$.photos[0].derivatives[*] ? (@.width == 1024).storage_path') #>> '{}',
    'derived/52300000-0000-4000-8000-000000000001/' || pg_temp.sha(1) || '/w1024-' || repeat('b', 64) || '.jpg',
    '[19] the 1024 copy and its path are in the payload');
select is(jsonb_path_query_array(public.prepare_report_version('52300000-0000-4000-8000-000000000001'), '$.photos[0].derivatives[*].width'),
    '[384, 512, 1024, 1600]'::jsonb, '[20] every recorded copy is listed, by width');
select is(pg_temp.flags(public.prepare_report_preview('52300000-0000-4000-8000-000000000001'))
          || ' / ' || pg_temp.unplaced(public.prepare_report_preview('52300000-0000-4000-8000-000000000001')),
    'vehicle:1:-:false | documents:2:-:true / 3:false,4:true', '[21] the preview carries the same flags');
-- a chosen photo without a placement category (P4, cs_rc) uses its labels
select lives_ok($$select public.set_report_photo_choices('52300000-0000-4000-8000-000000000001', 'vehicle',
                    '[{"evidence_id":"52800000-0000-4000-8000-000000000004","position":1}]')$$, '[22] choose P4 for the vehicle section');
select is(pg_temp.flags(public.prepare_report_version('52300000-0000-4000-8000-000000000001')),
    'vehicle:4:chosen:true | documents:2:category:true', '[23] with choices: chosen and category photos carry the flag');
select is(pg_temp.unplaced(public.prepare_report_version('52300000-0000-4000-8000-000000000001')),
    '1:false,3:false', '[24] ... and the displaced / unlabelled ones');
select is(pg_temp.flags(public.prepare_report_preview('52300000-0000-4000-8000-000000000001')),
    'vehicle:4:chosen:true | documents:2:category:true', '[25] preview with choices too');
reset role;
select ok(not has_function_privilege('authenticated', 'private.report_photo_needs_ocr(uuid, text)', 'execute')
      and not has_function_privilege('authenticated', 'private.report_photos_with_needs_ocr(jsonb)', 'execute')
      and not has_function_privilege('anon', 'private.report_photos_with_needs_ocr(jsonb)', 'execute'),
    '[26] the helpers are internal');

select * from finish();
rollback;
