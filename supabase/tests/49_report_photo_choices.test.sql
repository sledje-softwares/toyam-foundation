-- P2 WP1: report photo choices (20261130600000_report_photo_choices.sql, D68): set_report_photo_choices()
-- validation, move between sections, [] clears; prepare_report_version / prepare_report_preview return the chosen
-- photos in order and category placement elsewhere, no file twice; values token covers choices; cases without
-- choices give exactly the output of the previous prepare_report_version (fixture and every seeded case);
-- RLS (staff in scope; field users nothing). Self-contained except the seeded-case regression; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(52);

-- ---------------------------------------------------------------------
-- Fixture (prefix 49): c1 orchestrator, b1 office (owns P1, P2), b2 office (owns P3), f1 field (task on P1).
-- Template TPC: claim (no categories), vehicle [pc_vehicle], driver [pc_dl]; judgement for draft ids.
-- P1 office_review: E1, E2 vehicle photos; E3 dl photo; E4 unlabelled photo; E5 vehicle document; E6 withdrawn photo;
-- E7 not-relevant photo. P2 submitted: E8 vehicle photo. P3 office_review (b2): E9 photo.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','49000000-0000-4000-8000-0000000000c1','authenticated','authenticated','pc-orch@example.com',null,'{"role":"orchestrator","full_name":"PC Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','49000000-0000-4000-8000-0000000000b1','authenticated','authenticated','pc-off1@example.com',null,'{"role":"office","full_name":"PC Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','49000000-0000-4000-8000-0000000000b2','authenticated','authenticated','pc-off2@example.com',null,'{"role":"office","full_name":"PC Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','49000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919849000001','{"role":"field","full_name":"PC Field"}','{}');
insert into public.insurers (id, name, code) values ('49100000-0000-4000-8000-000000000001', 'Photo Choice Insurer', 'TPC');
insert into public.evidence_categories (id, code, name) values
 ('49900000-0000-4000-8000-000000000001', 'pc_vehicle', 'Vehicle photo'),
 ('49900000-0000-4000-8000-000000000002', 'pc_dl', 'Driving licence');
select public.load_case_template('{"insurer_code":"TPC","claim_type":"motor","variant":"od","name":"TPC OD","output_formats":["pdf"],
  "judgement":{"outcomes":[{"key":"recommended","label":"Recommended"},{"key":"repudiate","label":"Repudiation"}]},
  "draft_prompt":"Write the report.",
  "sections":[{"key":"claim","title":"Claim","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake","draft":false}]},
     {"key":"vehicle","title":"Vehicle","categories":["pc_vehicle"],"fields":[{"key":"odometer","label":"Odometer","type":"number"}]},
     {"key":"driver","title":"Driver","categories":["pc_dl"],"fields":[{"key":"driver_name","label":"Driver"}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select v.id::uuid, '49100000-0000-4000-8000-000000000001', v.no, 'motor', t.id, v.owner::uuid, v.st::public.case_status
  from (values ('49300000-0000-4000-8000-000000000001', 'TPC-1', 'office_review', '49000000-0000-4000-8000-0000000000b1'),
               ('49300000-0000-4000-8000-000000000002', 'TPC-2', 'submitted',     '49000000-0000-4000-8000-0000000000b1'),
               ('49300000-0000-4000-8000-000000000003', 'TPC-3', 'office_review', '49000000-0000-4000-8000-0000000000b2')) v(id, no, st, owner)
  join public.case_templates t on t.insurer_id = '49100000-0000-4000-8000-000000000001' and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id) values
 ('49400000-0000-4000-8000-000000000001', '49300000-0000-4000-8000-000000000001', 'Visit', '49000000-0000-4000-8000-0000000000f1');
insert into public.evidence (id, case_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by)
select ('49800000-0000-4000-8000-00000000000' || x.n)::uuid, x.cid::uuid, x.typ::public.evidence_type, 'web_upload',
       'cases/' || x.cid || '/files/' || repeat(x.n, 64) || case when x.typ = 'document' then '.pdf' else '.jpg' end,
       case when x.typ = 'document' then 'application/pdf' else 'image/jpeg' end, repeat(x.n, 64), x.owner::uuid
  from (values ('1', '49300000-0000-4000-8000-000000000001', 'photo', '49000000-0000-4000-8000-0000000000b1'),
               ('2', '49300000-0000-4000-8000-000000000001', 'photo', '49000000-0000-4000-8000-0000000000b1'),
               ('3', '49300000-0000-4000-8000-000000000001', 'photo', '49000000-0000-4000-8000-0000000000b1'),
               ('4', '49300000-0000-4000-8000-000000000001', 'photo', '49000000-0000-4000-8000-0000000000b1'),
               ('5', '49300000-0000-4000-8000-000000000001', 'document', '49000000-0000-4000-8000-0000000000b1'),
               ('6', '49300000-0000-4000-8000-000000000001', 'photo', '49000000-0000-4000-8000-0000000000b1'),
               ('7', '49300000-0000-4000-8000-000000000001', 'photo', '49000000-0000-4000-8000-0000000000b1'),
               ('8', '49300000-0000-4000-8000-000000000002', 'photo', '49000000-0000-4000-8000-0000000000b1'),
               ('9', '49300000-0000-4000-8000-000000000003', 'photo', '49000000-0000-4000-8000-0000000000b2')) x(n, cid, typ, owner);
insert into public.evidence_labels (evidence_id, category_id, confidence, source, description)
select ('49800000-0000-4000-8000-00000000000' || v.n)::uuid, v.cat::uuid, 0.9, 'model', v.descr
  from (values ('1', '49900000-0000-4000-8000-000000000001', 'Front bumper'), ('2', '49900000-0000-4000-8000-000000000001', null),
               ('3', '49900000-0000-4000-8000-000000000002', 'DL front'), ('5', '49900000-0000-4000-8000-000000000001', null),
               ('6', '49900000-0000-4000-8000-000000000001', null), ('7', '49900000-0000-4000-8000-000000000001', null),
               ('8', '49900000-0000-4000-8000-000000000001', null), ('9', '49900000-0000-4000-8000-000000000001', null)) v(n, cat, descr);
update public.evidence set withdrawn_at = now(), withdrawn_by = captured_by where id = '49800000-0000-4000-8000-000000000006';
update public.evidence set relevance = 'not_relevant' where id = '49800000-0000-4000-8000-000000000007';

create temp table t_ids (k text primary key, v text) on commit drop;
grant all on t_ids to authenticated;
create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.e(p_n int) returns text language sql as $$ select '49800000-0000-4000-8000-00000000000' || p_n $$;
create function pg_temp.ph(p_list int[]) returns jsonb language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object('evidence_id', pg_temp.e(n), 'position', o)), '[]'::jsonb)
    from unnest(p_list) with ordinality x(n, o) $$;
-- photos of the prepared output as 'section:position:evidence nn:placement:caption'
create function pg_temp.layout(p_case text) returns text language sql as $$
  select string_agg(x->>'section_key' || ':' || (x->>'position') || ':' || right(x->>'evidence_id', 1) || ':' || coalesce(x->>'placement', '-')
                    || ':' || coalesce(x->>'caption', '-'), ' | ' order by ord)
    from jsonb_array_elements(public.prepare_report_version(p_case::uuid) -> 'photos') with ordinality t(x, ord) $$;
create function pg_temp.unplaced(p_case text) returns text language sql as $$
  select coalesce(string_agg(right(x->>'evidence_id', 1), ',' order by x->>'evidence_id'), '')
    from jsonb_array_elements(public.prepare_report_version(p_case::uuid) -> 'unplaced_photos') x $$;

-- The token and prepare_report_version exactly as before 20261130600000 (regression reference).
create function pg_temp.old_token(p_case_id uuid) returns text language sql stable security definer set search_path = '' as $$
    select 'v1:' || md5(coalesce(c.template_id::text, '-') || '#' || coalesce((
        select string_agg(v.field_id::text || ':' || coalesce(md5(v.value), '-') || ':' || v.source::text || ':'
                          || to_char(v.updated_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS'), ',' order by v.field_id)
          from public.case_field_values v where v.case_id = c.id), ''))
      from public.cases c where c.id = p_case_id;
$$;
create function pg_temp.old_prepare(p_case_id uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    v_case   public.cases := private.report_generation_case(p_case_id, false);
    v_tpl    public.case_templates;
    v_ins    public.insurers;
    v_latest public.reports;
begin
    select * into v_tpl from public.case_templates t where t.id = v_case.template_id;
    select * into v_ins from public.insurers i where i.id = v_case.insurer_id;
    select * into v_latest from public.reports r where r.case_id = p_case_id order by r.version desc limit 1;
    return jsonb_build_object(
        'prepared_by', jsonb_build_object('id', (select auth.uid()),
                                          'name', (select p.full_name from public.profiles p where p.id = (select auth.uid()))),
        'case', jsonb_build_object(
            'id', v_case.id, 'case_ref', v_case.case_ref, 'status', v_case.status, 'claim_type', v_case.claim_type,
            'insurer_claim_no', v_case.insurer_claim_no, 'policy_no', v_case.policy_no,
            'claim_amount', v_case.claim_amount, 'incident_date', v_case.incident_date,
            'received_at', v_case.received_at, 'due_at', v_case.due_at, 'created_at', v_case.created_at,
            'insurer', jsonb_build_object('id', v_ins.id, 'code', v_ins.code, 'name', v_ins.name),
            'office_owner', case when v_case.office_owner_id is not null then jsonb_build_object(
                'id', v_case.office_owner_id,
                'name', (select p.full_name from public.profiles p where p.id = v_case.office_owner_id)) end,
            'orchestrator', case when v_case.orchestrator_id is not null then jsonb_build_object(
                'id', v_case.orchestrator_id,
                'name', (select p.full_name from public.profiles p where p.id = v_case.orchestrator_id)) end),
        'template', jsonb_build_object(
            'id', v_tpl.id,
            'key', coalesce(substring(v_tpl.source_file from '([^/]+)\.ya?ml$'),
                            lower(v_ins.code) || '-' || v_tpl.claim_type::text || '-' || v_tpl.variant),
            'name', v_tpl.name, 'version', v_tpl.version, 'variant', v_tpl.variant, 'claim_type', v_tpl.claim_type,
            'requires_approval', v_tpl.requires_approval, 'output_formats', to_jsonb(v_tpl.output_formats),
            'default_output_format', v_tpl.default_output_format, 'docx_template_path', v_tpl.docx_template_path),
        'report_layout', v_tpl.report_layout,
        'values_token', pg_temp.old_token(p_case_id),
        'next_version', coalesce(v_latest.version, 0) + 1,
        'latest_version', case when v_latest.id is not null then jsonb_build_object(
            'report_id', v_latest.id, 'version', v_latest.version, 'origin', v_latest.origin,
            'created_at', v_latest.created_at, 'values_token', v_latest.values_token) end,
        'sections', coalesce((
            select jsonb_agg(jsonb_build_object(
                'key', s.key, 'title', s.title, 'position', s.position, 'guidance', s.guidance,
                'categories', coalesce((select jsonb_agg(jsonb_build_object('code', c.code, 'name', c.name, 'position', sc.position)
                                                         order by sc.position, c.code)
                                          from public.case_template_section_categories sc
                                          join public.evidence_categories c on c.id = sc.category_id
                                         where sc.section_id = s.id), '[]'::jsonb),
                'fields', coalesce((select jsonb_agg(jsonb_build_object(
                                        'key', f.key, 'label', f.label, 'type', f.field_type, 'required', f.is_required,
                                        'options', f.options, 'help_text', f.help_text, 'position', f.position,
                                        'field_source', f.source,
                                        'value', v.value, 'source', v.source, 'updated_at', v.updated_at)
                                        order by f.position)
                                      from public.case_template_fields f
                                      left join public.case_field_values v on v.case_id = p_case_id and v.field_id = f.id
                                     where f.section_id = s.id), '[]'::jsonb))
                order by s.position)
              from public.case_template_sections s where s.template_id = v_tpl.id), '[]'::jsonb),
        'photos', coalesce((
            select jsonb_agg(x.j order by x.section_position, x.pos)
              from (select p.section_position,
                           row_number() over (partition by p.section_key
                                              order by p.category_position, e.server_received_at, e.id) as pos,
                           jsonb_build_object(
                               'evidence_id', e.id, 'section_key', p.section_key,
                               'position', row_number() over (partition by p.section_key
                                                              order by p.category_position, e.server_received_at, e.id),
                               'caption', coalesce(p.label_description, p.category_name),
                               'category_code', p.category_code, 'category_name', p.category_name,
                               'label_description', p.label_description) || private.report_file_json(e) as j
                      from private.report_file_placement(p_case_id, v_tpl.id) p
                      join public.evidence e on e.id = p.evidence_id
                     where e.evidence_type = 'photo') x), '[]'::jsonb),
        'unplaced_photos', coalesce((
            select jsonb_agg(jsonb_build_object('evidence_id', e.id) || private.report_file_json(e)
                             order by e.server_received_at, e.id)
              from public.evidence e
             where e.case_id = p_case_id and e.evidence_type = 'photo' and e.withdrawn_at is null
               and e.relevance <> 'not_relevant'
               and not exists (select 1 from private.report_file_placement(p_case_id, v_tpl.id) p where p.evidence_id = e.id)), '[]'::jsonb),
        'annexure_files', coalesce((
            select jsonb_agg(jsonb_build_object('evidence_id', e.id, 'section_key', p.section_key,
                                                'category_code', p.category_code, 'category_name', p.category_name)
                             || private.report_file_json(e)
                             order by p.section_position nulls last, p.category_position nulls last, e.server_received_at, e.id)
              from public.evidence e
              left join private.report_file_placement(p_case_id, v_tpl.id) p on p.evidence_id = e.id
             where e.case_id = p_case_id and e.evidence_type in ('document', 'audio', 'video')
               and e.withdrawn_at is null and e.relevance <> 'not_relevant'), '[]'::jsonb));
end $$;
create function pg_temp.old_preview(p_case_id uuid) returns jsonb language plpgsql as $$
declare v jsonb;
begin
    perform set_config('app.report_preview', 'on', true);
    v := pg_temp.old_prepare(p_case_id);
    perform set_config('app.report_preview', 'off', true);
    return v;
end $$;
grant execute on function pg_temp.old_prepare(uuid), pg_temp.old_token(uuid), pg_temp.old_preview(uuid) to authenticated;
-- D73 (20261201000000) adds category_needs_ocr to every photo object; the rest must stay as before.
create function pg_temp.no_ocr_flag(p jsonb) returns jsonb language sql as $$
  select (p - 'prepared_at') || jsonb_build_object(
    'photos', (select coalesce(jsonb_agg(x - 'category_needs_ocr' order by o), '[]'::jsonb)
                 from jsonb_array_elements(p -> 'photos') with ordinality t(x, o)),
    'unplaced_photos', (select coalesce(jsonb_agg(x - 'category_needs_ocr' order by o), '[]'::jsonb)
                          from jsonb_array_elements(p -> 'unplaced_photos') with ordinality t(x, o))) $$;

-- =====================================================================
-- [1-6] Schema, grants
-- =====================================================================
select has_table('public', 'report_photo_choices', '[1] report_photo_choices exists');
select ok((select relrowsecurity from pg_class where oid = 'public.report_photo_choices'::regclass), '[2] RLS on report_photo_choices');
select ok(not has_table_privilege('authenticated', 'public.report_photo_choices', 'insert')
      and not has_table_privilege('authenticated', 'public.report_photo_choices', 'update')
      and not has_table_privilege('authenticated', 'public.report_photo_choices', 'delete'), '[3] no direct writes');
select ok(has_function_privilege('authenticated', 'public.set_report_photo_choices(uuid, text, jsonb, uuid)', 'execute')
      and not has_function_privilege('anon', 'public.set_report_photo_choices(uuid, text, jsonb, uuid)', 'execute'),
    '[4] set_report_photo_choices: authenticated, not anon');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid = 'public.set_report_photo_choices(uuid, text, jsonb, uuid)'::regprocedure),
    '[5] security definer with an empty search_path');
select ok(not has_function_privilege('authenticated', 'private.report_photo_choice_rows(uuid, uuid)', 'execute'), '[6] helper is internal');

-- =====================================================================
-- [7-12] No choices: output unchanged (fixture case and every seeded case)
-- =====================================================================
select pg_temp.as_user('49000000-0000-4000-8000-0000000000b1');
select is(pg_temp.no_ocr_flag(public.prepare_report_version('49300000-0000-4000-8000-000000000001')),
          pg_temp.old_prepare('49300000-0000-4000-8000-000000000001'),
    '[7] fixture case without choices: prepare_report_version output identical to before');
select is(pg_temp.layout('49300000-0000-4000-8000-000000000001'),
    'vehicle:1:1:-:Front bumper | vehicle:2:2:-:Vehicle photo | driver:1:3:-:DL front', '[8] category placement, no placement key');
select is(pg_temp.unplaced('49300000-0000-4000-8000-000000000001'), '4', '[9] the unlabelled photo is unplaced');
insert into t_ids values ('tok0', public.prepare_report_version('49300000-0000-4000-8000-000000000001') ->> 'values_token');
select pg_temp.as_user('a0000000-0000-4000-8000-000000000001');
select ok((select count(*) from public.cases c where c.case_ref like 'INV-%' and c.template_id is not null) > 0,
    '[10] the seed has cases with templates');
select is((select count(*)::int from public.cases c
            where c.case_ref like 'INV-%' and c.template_id is not null
              and pg_temp.no_ocr_flag(public.prepare_report_preview(c.id)) is distinct from pg_temp.old_preview(c.id)), 0,
    '[11] every seeded case: prepare_report_preview output identical to before (incl. values token)');
select is((select count(*)::int from public.cases c
            where c.case_ref like 'INV-%' and c.template_id is not null
              and exists (select 1 from jsonb_array_elements(public.prepare_report_preview(c.id) -> 'photos') x where x ? 'placement')), 0,
    '[12] no placement key for cases without choices');

-- =====================================================================
-- [13-27] Validation
-- =====================================================================
select pg_temp.as_user('49000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle', pg_temp.ph(array[9]))$$,
    '22023', null, '[13] a file of another case refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle', pg_temp.ph(array[6]))$$,
    '22023', null, '[14] a withdrawn file refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle', pg_temp.ph(array[7]))$$,
    '22023', null, '[15] a not-relevant file refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle', pg_temp.ph(array[5]))$$,
    '22023', null, '[16] a document (not a photo) refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'nope', pg_temp.ph(array[1]))$$,
    '22023', null, '[17] unknown section refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'claim', pg_temp.ph(array[1]))$$,
    '22023', null, '[18] a section without categories refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle',
                   jsonb_build_array(jsonb_build_object('evidence_id', pg_temp.e(1), 'position', 1), jsonb_build_object('evidence_id', pg_temp.e(2), 'position', 1)))$$,
    '22023', null, '[19] duplicate position refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle', pg_temp.ph(array[1, 1]))$$,
    '22023', null, '[20] the same file twice refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle',
                   (select jsonb_agg(jsonb_build_object('evidence_id', pg_temp.e(1), 'position', i)) from generate_series(1, 61) i))$$,
    '22023', null, '[21] more than 60 photos refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle',
                   jsonb_build_array(jsonb_build_object('evidence_id', pg_temp.e(1), 'position', 1, 'section_key', 'driver')))$$,
    '22023', null, '[22] unknown keys in a photo refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle',
                   jsonb_build_array(jsonb_build_object('evidence_id', pg_temp.e(1), 'position', 0)))$$,
    '22023', null, '[23] position below 1 refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle',
                   jsonb_build_array(jsonb_build_object('evidence_id', pg_temp.e(1), 'position', 1, 'caption', repeat('c', 301))))$$,
    '22023', null, '[24] caption over 300 characters refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000002', 'vehicle', pg_temp.ph(array[8]))$$,
    '55000', null, '[25] locked status refused');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle', pg_temp.ph(array[1]),
                   '49399999-0000-4000-8000-000000000009')$$,
    '22023', null, '[26] unknown draft id refused');
select pg_temp.as_user('49000000-0000-4000-8000-0000000000b2');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle', pg_temp.ph(array[1]))$$,
    '42501', null, '[27] office outside the case scope refused');
select pg_temp.as_user('49000000-0000-4000-8000-0000000000f1');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle', pg_temp.ph(array[1]))$$,
    '42501', null, '[28] field user refused');

-- =====================================================================
-- [29-44] Choices in prepare_report_version
-- =====================================================================
select pg_temp.as_user('49000000-0000-4000-8000-0000000000b1');
select is(public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle',
            jsonb_build_array(jsonb_build_object('evidence_id', pg_temp.e(4), 'position', 7, 'caption', ' Rear view '),
                              jsonb_build_object('evidence_id', pg_temp.e(2), 'position', 3))), 2,
    '[29] two photos chosen for the vehicle section');
select is(pg_temp.layout('49300000-0000-4000-8000-000000000001'),
    'vehicle:1:2:chosen:Vehicle photo | vehicle:2:4:chosen:Rear view | driver:1:3:category:DL front',
    '[30] the vehicle section shows exactly the choices in order; the driver section keeps category placement');
select is(pg_temp.unplaced('49300000-0000-4000-8000-000000000001'), '1', '[31] the displaced category photo is unplaced; chosen ones are not');
select is((select count(*)::int from jsonb_array_elements(public.prepare_report_version('49300000-0000-4000-8000-000000000001') -> 'photos') x),
          (select count(distinct x->>'evidence_id')::int from jsonb_array_elements(public.prepare_report_version('49300000-0000-4000-8000-000000000001') -> 'photos') x),
    '[32] no file twice');
select ok((select (x ? 'derivatives') and (x->>'evidence_type') = 'photo' from jsonb_array_elements(public.prepare_report_version('49300000-0000-4000-8000-000000000001') -> 'photos') x limit 1),
    '[33] chosen photos carry the same file fields');
select isnt(public.prepare_report_version('49300000-0000-4000-8000-000000000001') ->> 'values_token', (select v from t_ids where k = 'tok0'),
    '[34] the values token changes when choices are made');
insert into t_ids values ('tok1', public.prepare_report_version('49300000-0000-4000-8000-000000000001') ->> 'values_token');
select is(public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'driver', pg_temp.ph(array[2])), 1,
    '[35] a file chosen for another section moves');
select is(pg_temp.layout('49300000-0000-4000-8000-000000000001'),
    'vehicle:1:4:chosen:Rear view | driver:1:2:chosen:Vehicle photo', '[36] ... it left the vehicle section');
select is((select count(*)::int from public.report_photo_choices where case_id = '49300000-0000-4000-8000-000000000001'), 2, '[37] two choice rows');
select is(pg_temp.unplaced('49300000-0000-4000-8000-000000000001'), '1,3', '[38] both displaced category photos are unplaced');
select isnt(public.prepare_report_version('49300000-0000-4000-8000-000000000001') ->> 'values_token', (select v from t_ids where k = 'tok1'),
    '[39] the token changes again');
select is(public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'driver', '[]'), 0, '[40] [] clears a section');
select is(pg_temp.layout('49300000-0000-4000-8000-000000000001'),
    'vehicle:1:4:chosen:Rear view | driver:1:3:category:DL front', '[41] ... which returns to category placement');
select is(public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle', '[]'), 0, '[42] clear the other section too');
select is(public.prepare_report_version('49300000-0000-4000-8000-000000000001') ->> 'values_token', (select v from t_ids where k = 'tok0'),
    '[43] no choices left: the token is the one from before');
select is(pg_temp.no_ocr_flag(public.prepare_report_version('49300000-0000-4000-8000-000000000001')),
          pg_temp.old_prepare('49300000-0000-4000-8000-000000000001'), '[44] ... and the output too');
reset role;
select is((select count(*)::int from public.audit_log where action = 'REPORT_PHOTOS_CHOSEN' and record_id = '49300000-0000-4000-8000-000000000001'), 4,
    '[45] every change is audited');

-- preview of a locked case (choices made before it was submitted)
insert into public.report_photo_choices (case_id, section_key, position, evidence_id, caption, chosen_by)
values ('49300000-0000-4000-8000-000000000002', 'vehicle', 1, '49800000-0000-4000-8000-000000000008', 'Chosen earlier', '49000000-0000-4000-8000-0000000000b1');
select pg_temp.as_user('49000000-0000-4000-8000-0000000000b1');
select is((select x->>'placement' || ':' || (x->>'caption') from jsonb_array_elements(public.prepare_report_preview('49300000-0000-4000-8000-000000000002') -> 'photos') x),
    'chosen:Chosen earlier', '[46] prepare_report_preview prefers the choices');

-- =====================================================================
-- [47-52] Draft ids, RLS
-- =====================================================================
reset role;
insert into public.case_judgements (id, case_id, template_id, outcome_key, notes, created_by)
select '49500000-0000-4000-8000-000000000001', id, template_id, 'recommended', 'Fine', '49000000-0000-4000-8000-0000000000b1'
  from public.cases where id = '49300000-0000-4000-8000-000000000001';
insert into public.model_calls (id, feature, case_id, user_id) values
 ('49600000-0000-4000-8000-000000000001', 'draft', '49300000-0000-4000-8000-000000000001', '49000000-0000-4000-8000-0000000000b1');
insert into public.report_drafts (id, case_id, judgement_id, template_id, model_call_id, requested_by)
select '49700000-0000-4000-8000-000000000001', id, '49500000-0000-4000-8000-000000000001', template_id,
       '49600000-0000-4000-8000-000000000001', '49000000-0000-4000-8000-0000000000b1'
  from public.cases where id = '49300000-0000-4000-8000-000000000001';
-- the draft's photo plan names E1, E2 for vehicle (SEC-P2DB-2: a draft id is accepted only for photos of its plan)
update public.report_drafts set status = 'done', output = '{"fields":[],"photos":[
    {"handle":"E1","evidence_id":"49800000-0000-4000-8000-000000000001","section_key":"vehicle","position":1,"caption":""},
    {"handle":"E2","evidence_id":"49800000-0000-4000-8000-000000000002","section_key":"vehicle","position":2,"caption":""}]}',
       output_hashes = '{}', finished_at = now()
 where id = '49700000-0000-4000-8000-000000000001';
select pg_temp.as_user('49000000-0000-4000-8000-0000000000b1');
select is(public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle', pg_temp.ph(array[1, 2]),
                                          '49700000-0000-4000-8000-000000000001'), 2,
    '[47] a done draft of the latest judgement is accepted as the source');
select is((select count(*)::int from public.report_photo_choices where draft_id = '49700000-0000-4000-8000-000000000001'), 2, '[48] draft id stored');
select lives_ok($$select public.record_case_judgement('49300000-0000-4000-8000-000000000001', 'repudiate', 'Changed my mind')$$, '[49] a new judgement');
select throws_ok($$select public.set_report_photo_choices('49300000-0000-4000-8000-000000000001', 'vehicle', pg_temp.ph(array[1]),
                   '49700000-0000-4000-8000-000000000001')$$,
    '22023', 'Draft is out of date', '[50] the photo plan of an out-of-date draft refused');
select pg_temp.as_user('49000000-0000-4000-8000-0000000000b2');
select is((select count(*)::int from public.report_photo_choices), 0, '[51] other office reads no choices');
select pg_temp.as_user('49000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.report_photo_choices), 0, '[52] field user reads no choices (rule 4)');
reset role;

select * from finish();
rollback;
