-- D57 task checklist editing (20261129100000_task_checklist_editing.sql): extra checklist items,
-- create_field_task(p_items), office add / update / remove on an open task, field add / remove of own items,
-- staff without direct INSERT / DELETE, v_case_checklist origin / added_by. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(98);

-- ---------------------------------------------------------------------
-- Fixture (prefix d57): a1 admin, b1 office (owns the cases), b2 office (owns none), f1 / f2 field.
--   CL1 "TCE motor" (in use, linked to the case template): standard 01 (camera only, photo cat) and 02,
--       extra 03 (doc cat) and 04 (camera only). CL2 health (in use, not offered for the motor case).
--   C1 assigned (template), C2 submitted with an open task.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','d5700000-0000-4000-8000-0000000000a1','authenticated','authenticated','ce-admin@example.com',null,'{"role":"admin","full_name":"CE Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','d5700000-0000-4000-8000-0000000000b1','authenticated','authenticated','ce-off1@example.com',null,'{"role":"office","full_name":"CE Office"}','{}'),
 ('00000000-0000-0000-0000-000000000000','d5700000-0000-4000-8000-0000000000b2','authenticated','authenticated','ce-off2@example.com',null,'{"role":"office","full_name":"CE Office Two"}','{}'),
 ('00000000-0000-0000-0000-000000000000','d5700000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919857000001','{"role":"field","full_name":"Ravi Field"}','{}'),
 ('00000000-0000-0000-0000-000000000000','d5700000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919857000002','{"role":"field","full_name":"Mohan Field"}','{}');

insert into public.insurers (id, name, code, tat_days) values ('d5710000-0000-4000-8000-000000000001', 'Checklist Insurer', 'TCE', 10);
select public.load_case_template('{"insurer_code":"TCE","claim_type":"motor","variant":"od","name":"TCE OD","requires_approval":false,"output_formats":["pdf"],
  "sections":[{"key":"insured","title":"Insured","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake","required":true}]}]}');
insert into public.evidence_categories (id, code, name, is_active) values
 ('d5720000-0000-4000-8000-000000000001', 'tce_photo', 'TCE photo', true),
 ('d5720000-0000-4000-8000-000000000002', 'tce_old', 'TCE old', false),
 ('d5720000-0000-4000-8000-000000000003', 'tce_doc', 'TCE doc', true);
insert into public.checklist_templates (id, name, claim_type, insurer_id, is_active) values
 ('d5730000-0000-4000-8000-000000000001', 'TCE motor', 'motor', 'd5710000-0000-4000-8000-000000000001', true),
 ('d5730000-0000-4000-8000-000000000002', 'TCE health', 'health', null, true);
insert into public.checklist_template_items (id, template_id, position, description, required_evidence_type, is_mandatory, camera_only, category_id, is_extra) values
 ('d5740000-0000-4000-8000-000000000001', 'd5730000-0000-4000-8000-000000000001', 1, 'Vehicle photos', 'photo', true, true, 'd5720000-0000-4000-8000-000000000001', false),
 ('d5740000-0000-4000-8000-000000000002', 'd5730000-0000-4000-8000-000000000001', 2, 'RC book', 'document', true, false, null, false),
 ('d5740000-0000-4000-8000-000000000003', 'd5730000-0000-4000-8000-000000000001', 3, 'Repair estimate', 'document', false, false, 'd5720000-0000-4000-8000-000000000003', true),
 ('d5740000-0000-4000-8000-000000000004', 'd5730000-0000-4000-8000-000000000001', 4, 'Towing photo', 'photo', false, true, null, true),
 ('d5740000-0000-4000-8000-000000000005', 'd5730000-0000-4000-8000-000000000002', 1, 'Hospital front', 'photo', true, false, null, false);
insert into public.case_template_checklists (template_id, checklist_template_id, is_default)
select t.id, 'd5730000-0000-4000-8000-000000000001', true
  from public.case_templates t join public.insurers i on i.id = t.insurer_id where i.code = 'TCE' and t.is_active;

insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select x.id, 'd5710000-0000-4000-8000-000000000001', x.no, 'motor', t.id, 'd5700000-0000-4000-8000-0000000000b1', x.st::public.case_status
  from public.case_templates t join public.insurers i on i.id = t.insurer_id,
       (values ('d5750000-0000-4000-8000-000000000001'::uuid, 'TCE-1', 'assigned'),
               ('d5750000-0000-4000-8000-000000000002'::uuid, 'TCE-2', 'submitted')) x (id, no, st)
 where i.code = 'TCE' and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id) values
 ('d5760000-0000-4000-8000-000000000002', 'd5750000-0000-4000-8000-000000000002', 'Submitted visit', 'd5700000-0000-4000-8000-0000000000f1');
insert into public.task_checklist_items (id, task_id, position, description) values
 ('d5770000-0000-4000-8000-000000000002', 'd5760000-0000-4000-8000-000000000002', 1, 'Old item');

create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select v from t_ids where k = p $$;
-- security definer: reads rows whatever the caller's RLS
create function pg_temp.items(p_task uuid) returns setof public.task_checklist_items
language sql stable security definer set search_path = '' as $$ select * from public.task_checklist_items where task_id = p_task order by position $$;
create function pg_temp.msgs(p_case uuid, p_like text) returns int
language sql stable security definer set search_path = '' as $$
    select count(*)::int from public.case_messages where case_id = p_case and body like p_like and visibility = 'all' $$;
create function pg_temp.audits(p_action text, p_record uuid) returns int
language sql stable security definer set search_path = '' as $$
    select count(*)::int from public.audit_log where action = p_action and record_id = p_record and table_name = 'task_checklist_items' $$;

-- =====================================================================
-- [1-16] Schema, functions, grants
-- =====================================================================
select has_column('public', 'checklist_template_items', 'is_extra', '[1] checklist_template_items.is_extra');
select has_column('public', 'task_checklist_items', 'origin', '[2] task_checklist_items.origin');
select has_column('public', 'task_checklist_items', 'added_by', '[3] task_checklist_items.added_by');
select has_column('public', 'task_checklist_items', 'client_item_id', '[4] task_checklist_items.client_item_id');
select has_column('public', 'v_case_checklist', 'origin', '[5] v_case_checklist.origin');
select has_column('public', 'v_case_checklist', 'added_by', '[6] v_case_checklist.added_by');
select is((select count(*)::int from public.task_checklist_items where id = 'd5770000-0000-4000-8000-000000000002' and origin = 'template'), 1,
    '[7] rows without an origin are template rows');
select throws_ok($$insert into public.task_checklist_items (task_id, position, description, origin)
                   values ('d5760000-0000-4000-8000-000000000002', 9, 'Bad origin', 'robot')$$,
    '23514', null::text, '[8] origin is one of template / extra / office / field');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prosecdef and p.proconfig @> array['search_path=""']
              and p.proname in ('create_field_task', 'add_task_checklist_item', 'update_task_checklist_item',
                                'remove_task_checklist_item', 'add_field_checklist_item', 'remove_field_checklist_item')), 6,
    '[9] the six RPCs are security definer with an empty search_path');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'create_field_task'), 1, '[10] one create_field_task (no ambiguous overload)');
select ok(not has_function_privilege('anon',
    'public.create_field_task(uuid, uuid, text, text, uuid, public.task_kind, timestamptz, text, uuid, text, jsonb, text)', 'execute')
      and not has_function_privilege('anon', 'public.add_task_checklist_item(uuid, text, uuid, boolean, uuid)', 'execute')
      and not has_function_privilege('anon', 'public.update_task_checklist_item(uuid, text, uuid, boolean)', 'execute')
      and not has_function_privilege('anon', 'public.remove_task_checklist_item(uuid)', 'execute')
      and not has_function_privilege('anon', 'public.add_field_checklist_item(uuid, text, uuid)', 'execute')
      and not has_function_privilege('anon', 'public.remove_field_checklist_item(uuid)', 'execute'),
    '[11] anon cannot call the RPCs');
select ok(has_function_privilege('authenticated', 'public.add_task_checklist_item(uuid, text, uuid, boolean, uuid)', 'execute')
      and has_function_privilege('authenticated', 'public.add_field_checklist_item(uuid, text, uuid)', 'execute'),
    '[12] authenticated can call the RPCs');
select ok(not has_function_privilege('authenticated', 'private.checklist_item_in_use(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'private.lock_own_field_task(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'private.lock_task_for_checklist_edit(uuid)', 'execute'),
    '[13] helpers are not callable by clients');
select ok(not has_function_privilege('authenticated', 'public.apply_checklist_template(uuid, uuid)', 'execute'),
    '[14] apply_checklist_template is internal now');
select ok(not has_table_privilege('authenticated', 'public.task_checklist_items', 'insert')
      and not has_table_privilege('authenticated', 'public.task_checklist_items', 'delete'),
    '[15] authenticated has no INSERT / DELETE on task_checklist_items');
select ok(has_column_privilege('authenticated', 'public.task_checklist_items', 'status', 'update')
      and has_column_privilege('authenticated', 'public.task_checklist_items', 'note', 'update')
      and not has_column_privilege('authenticated', 'public.task_checklist_items', 'description', 'update')
      and not has_column_privilege('authenticated', 'public.task_checklist_items', 'origin', 'update'),
    '[16] direct UPDATE only of status / note');

-- =====================================================================
-- [17-23] save_checklist_template with extra items
-- =====================================================================
set local role authenticated;
set local request.jwt.claims to '{"sub":"d5700000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select lives_ok($$insert into t_ids select 'cl_new', id from public.save_checklist_template(null, null, 'TCE saved', 'motor', null,
    '[{"description":"Standard one"},{"description":"Extra one","is_extra":true},{"description":"Standard two","is_extra":false},
      {"description":"Extra two","is_extra":true,"is_mandatory":false}]'::jsonb)$$,
    '[17] admin saves a checklist with standard and extra items');
select results_eq($$select position, is_extra from public.checklist_template_items where template_id = pg_temp.id('cl_new') order by position$$,
    $$values (1, false), (2, true), (3, false), (4, true)$$, '[18] positions are one sequence; is_extra stored');
select lives_ok($$select public.save_checklist_template(pg_temp.id('cl_new'), 1, 'TCE saved', 'motor', null,
    (select jsonb_agg(jsonb_build_object('id', id, 'description', description, 'is_extra', not is_extra) order by position)
       from public.checklist_template_items where template_id = pg_temp.id('cl_new')))$$,
    '[19] items move between standard and extra on save');
select is((select count(*)::int from public.checklist_template_items where template_id = pg_temp.id('cl_new') and is_extra
             and description like 'Standard%'), 2, '[20] the moved items are extra now');
select throws_ok($$select public.save_checklist_template(null, null, 'TCE only extra', 'motor', null,
    '[{"description":"Extra only","is_extra":true}]'::jsonb)$$,
    '22023', 'A checklist needs 1 to 50 standard items', '[21] at least one standard item');
select throws_ok($$select public.save_checklist_template(null, null, 'TCE many extras', 'motor', null,
    (select jsonb_build_array(jsonb_build_object('description', 'Standard')) || jsonb_agg(jsonb_build_object('description', 'Extra ' || g, 'is_extra', true))
       from generate_series(1, 51) g))$$,
    '22023', 'A checklist can have at most 50 extra items', '[22] at most 50 extra items');
select lives_ok($$select public.save_checklist_template(null, null, 'TCE fifty extras', 'motor', null,
    (select jsonb_build_array(jsonb_build_object('description', 'Standard')) || jsonb_agg(jsonb_build_object('description', 'Extra ' || g, 'is_extra', true))
       from generate_series(1, 50) g))$$,
    '[23] 1 standard + 50 extra items is allowed');

-- =====================================================================
-- [24-29] create_field_task without p_items: standard items only
-- =====================================================================
set local request.jwt.claims to '{"sub":"d5700000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select lives_ok($$insert into t_ids values ('t_std', public.create_field_task('d5750000-0000-4000-8000-000000000001',
    'd5700000-0000-4000-8000-0000000000f1', 'Standard visit', null, 'd5730000-0000-4000-8000-000000000001'))$$,
    '[24] old call (no p_items) still works');
select results_eq($$select source_template_item_id, origin, added_by from pg_temp.items(pg_temp.id('t_std'))$$,
    $$values ('d5740000-0000-4000-8000-000000000001'::uuid, 'template'::text, 'd5700000-0000-4000-8000-0000000000b1'::uuid),
             ('d5740000-0000-4000-8000-000000000002'::uuid, 'template'::text, 'd5700000-0000-4000-8000-0000000000b1'::uuid)$$,
    '[25] only the standard items are copied, origin template, added_by the caller');
select lives_ok($$insert into t_ids values ('t_old10', public.create_field_task('d5750000-0000-4000-8000-000000000001',
    'd5700000-0000-4000-8000-0000000000f1', 'Ten args', null, 'd5730000-0000-4000-8000-000000000001', 'initial', null, 'Pune', null,
    'Insurer asked'))$$, '[26] the 10-argument positional call still works');
select is((select count(*)::int from pg_temp.items(pg_temp.id('t_old10'))), 2, '[27] ... and copies the standard items');
select is((select reason from public.tasks where id = pg_temp.id('t_old10')), 'Insurer asked', '[28] reason still stored');
select is((select created_by from public.tasks where id = pg_temp.id('t_std')), 'd5700000-0000-4000-8000-0000000000b1'::uuid,
    '[29] created_by is the caller (definer keeps auth.uid())');

-- =====================================================================
-- [30-47] create_field_task with p_items
-- =====================================================================
select lives_ok($$insert into t_ids values ('t1', public.create_field_task('d5750000-0000-4000-8000-000000000001',
    'd5700000-0000-4000-8000-0000000000f1', 'Garage visit', null, 'd5730000-0000-4000-8000-000000000001', 'initial', null, null, null, null,
    '[{"source_item_id":"d5740000-0000-4000-8000-000000000001","description":"Vehicle photos, all sides","category_id":"d5720000-0000-4000-8000-000000000001","is_mandatory":false},
      {"source_item_id":"d5740000-0000-4000-8000-000000000003","description":"Repair estimate","category_id":"d5720000-0000-4000-8000-000000000003","is_mandatory":true},
      {"source_item_id":null,"description":"Photo of the garage board","category_id":"d5720000-0000-4000-8000-000000000001","is_mandatory":true},
      {"description":"Name of the surveyor","is_mandatory":false}]'::jsonb))$$,
    '[30] office assigns with a selection: standard (edited), extra, two custom items');
select results_eq($$select position, source_template_item_id, description, origin, is_mandatory, camera_only, required_evidence_type::text, category_id
                      from pg_temp.items(pg_temp.id('t1'))$$,
    $$values (1, 'd5740000-0000-4000-8000-000000000001'::uuid, 'Vehicle photos, all sides'::text, 'template'::text, false, true, 'photo'::text, 'd5720000-0000-4000-8000-000000000001'::uuid),
             (2, 'd5740000-0000-4000-8000-000000000003'::uuid, 'Repair estimate'::text, 'extra'::text, true, false, 'document'::text, 'd5720000-0000-4000-8000-000000000003'::uuid),
             (3, null::uuid, 'Photo of the garage board'::text, 'office'::text, true, false, 'photo'::text, 'd5720000-0000-4000-8000-000000000001'::uuid),
             (4, null::uuid, 'Name of the surveyor'::text, 'office'::text, false, false, 'photo'::text, null::uuid)$$,
    '[31] exactly these items, in order; type / camera-only from the source; text / category / required from the entry');
select is((select count(*)::int from pg_temp.items(pg_temp.id('t1')) where source_template_item_id = 'd5740000-0000-4000-8000-000000000002'), 0,
    '[32] an unticked standard item is not copied');
select is((select count(*)::int from pg_temp.items(pg_temp.id('t1')) where added_by = 'd5700000-0000-4000-8000-0000000000b1'), 4,
    '[33] added_by is the caller for every row');
select lives_ok($$insert into t_ids values ('t_keys', public.create_field_task('d5750000-0000-4000-8000-000000000001',
    'd5700000-0000-4000-8000-0000000000f1', 'Keys default', null, 'd5730000-0000-4000-8000-000000000001', 'initial', null, null, null, null,
    '[{"source_item_id":"d5740000-0000-4000-8000-000000000004"}]'::jsonb))$$, '[34] an entry with only source_item_id');
select results_eq($$select description, is_mandatory, origin from pg_temp.items(pg_temp.id('t_keys'))$$,
    $$values ('Towing photo'::text, false, 'extra'::text)$$, '[35] missing keys keep the checklist''s values');
select lives_ok($$insert into t_ids values ('t_custom', public.create_field_task('d5750000-0000-4000-8000-000000000001',
    'd5700000-0000-4000-8000-0000000000f2', 'Custom only', null, null, 'initial', null, null, null, null,
    '[{"description":"Meet the witness","is_mandatory":true}]'::jsonb))$$, '[36] custom items without a checklist');
select is((select origin from pg_temp.items(pg_temp.id('t_custom'))), 'office', '[37] ... origin office');
select lives_ok($$insert into t_ids values ('t_empty', public.create_field_task('d5750000-0000-4000-8000-000000000001',
    'd5700000-0000-4000-8000-0000000000f2', 'Nothing ticked', null, 'd5730000-0000-4000-8000-000000000001', 'initial', null, null, null, null,
    '[]'::jsonb))$$, '[38] an empty selection with a checklist');
select is((select count(*)::int from pg_temp.items(pg_temp.id('t_empty'))), 0, '[39] ... gives no items');
select throws_ok($$select public.create_field_task('d5750000-0000-4000-8000-000000000001', 'd5700000-0000-4000-8000-0000000000f1', 'Other list',
    null, 'd5730000-0000-4000-8000-000000000001', 'initial', null, null, null, null,
    '[{"source_item_id":"d5740000-0000-4000-8000-000000000005","description":"Hospital front"}]'::jsonb)$$,
    '22023', 'Checklist item 1 is not part of the chosen checklist', '[40] a source item of another checklist is refused');
select throws_ok($$select public.create_field_task('d5750000-0000-4000-8000-000000000001', 'd5700000-0000-4000-8000-0000000000f1', 'No list',
    null, null, 'initial', null, null, null, null,
    '[{"source_item_id":"d5740000-0000-4000-8000-000000000001","description":"Vehicle photos"}]'::jsonb)$$,
    '22023', 'Checklist item 1 is not part of the chosen checklist', '[41] a source item without a checklist is refused');
select throws_ok($$select public.create_field_task('d5750000-0000-4000-8000-000000000001', 'd5700000-0000-4000-8000-0000000000f1', 'Twice',
    null, 'd5730000-0000-4000-8000-000000000001', 'initial', null, null, null, null,
    '[{"source_item_id":"d5740000-0000-4000-8000-000000000002"},{"source_item_id":"d5740000-0000-4000-8000-000000000002","description":"RC again"}]'::jsonb)$$,
    '22023', 'Checklist item "RC book" is listed twice', '[42] a duplicate source item is refused');
select throws_ok($$select public.create_field_task('d5750000-0000-4000-8000-000000000001', 'd5700000-0000-4000-8000-0000000000f1', 'Short',
    null, null, 'initial', null, null, null, null, '[{"description":"ab"}]'::jsonb)$$,
    '22023', 'A checklist item needs a description of 3 to 200 characters', '[43] a custom item needs 3-200 characters');
select throws_ok($$select public.create_field_task('d5750000-0000-4000-8000-000000000001', 'd5700000-0000-4000-8000-0000000000f1', 'Old category',
    null, null, 'initial', null, null, null, null,
    '[{"description":"Old style photo","category_id":"d5720000-0000-4000-8000-000000000002"}]'::jsonb)$$,
    '22023', 'Choose an evidence category that is in use', '[44] a category out of use is refused');
select throws_ok($$select public.create_field_task('d5750000-0000-4000-8000-000000000001', 'd5700000-0000-4000-8000-0000000000f1', 'Too many',
    null, null, 'initial', null, null, null, null,
    (select jsonb_agg(jsonb_build_object('description', 'Item ' || g)) from generate_series(1, 61) g))$$,
    '22023', 'A task can have at most 60 checklist items', '[45] at most 60 items');
select throws_ok($$select public.create_field_task('d5750000-0000-4000-8000-000000000001', 'd5700000-0000-4000-8000-0000000000f1', 'Not array',
    null, null, 'initial', null, null, null, null, '{"description":"x"}'::jsonb)$$,
    '22023', 'Checklist items must be a JSON array', '[46] p_items must be an array');
select is((select count(*)::int from public.tasks where case_id = 'd5750000-0000-4000-8000-000000000001'
             and title in ('Other list', 'No list', 'Twice', 'Short', 'Old category', 'Too many', 'Not array')), 0,
    '[47] a refused selection creates no task');

-- =====================================================================
-- [48-52] Direct writes
-- =====================================================================
select throws_ok(format($$insert into public.task_checklist_items (task_id, position, description) values (%L, 9, 'Direct')$$, pg_temp.id('t1')),
    '42501', null::text, '[48] staff cannot insert checklist items directly');
select throws_ok(format($$delete from public.task_checklist_items where task_id = %L$$, pg_temp.id('t1')),
    '42501', null::text, '[49] staff cannot delete checklist items directly');
select throws_ok(format($$update public.task_checklist_items set description = 'Sneaky' where task_id = %L$$, pg_temp.id('t1')),
    '42501', null::text, '[50] staff cannot change an item''s text directly');
select lives_ok(format($$update public.task_checklist_items set status = 'waived', note = 'Not needed' where task_id = %L and position = 4$$, pg_temp.id('t1')),
    '[51] staff still waive an item directly (status / note)');
set local request.jwt.claims to '{"sub":"d5700000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select throws_ok(format($$insert into public.task_checklist_items (task_id, position, description, origin) values (%L, 9, 'Mine', 'field')$$, pg_temp.id('t1')),
    '42501', null::text, '[52] field cannot insert checklist items directly');

-- =====================================================================
-- [53-77] Office edits on an open task
-- =====================================================================
set local request.jwt.claims to '{"sub":"d5700000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select lives_ok($$insert into t_ids values ('i_custom', public.add_task_checklist_item(pg_temp.id('t1'), '  Photo of the job card  ',
    'd5720000-0000-4000-8000-000000000003', true))$$, '[53] office adds a custom item');
select results_eq($$select position, description, origin, is_mandatory, added_by, source_template_item_id from public.task_checklist_items where id = pg_temp.id('i_custom')$$,
    $$values (5, 'Photo of the job card'::text, 'office'::text, true, 'd5700000-0000-4000-8000-0000000000b1'::uuid, null::uuid)$$,
    '[54] appended at the end, trimmed, origin office, added_by the caller');
select is(pg_temp.msgs('d5750000-0000-4000-8000-000000000001', 'Checklist updated for "Garage visit": added "Photo of the job card" (required)'), 1,
    '[55] thread message the operator can see (visibility all)');
select is(pg_temp.audits('TASK_CHECKLIST_ITEM_ADDED', pg_temp.id('i_custom')), 1, '[56] audit TASK_CHECKLIST_ITEM_ADDED');
select lives_ok($$insert into t_ids values ('i_extra', public.add_task_checklist_item(pg_temp.id('t1'), null, null, false,
    'd5740000-0000-4000-8000-000000000004'))$$, '[57] office adds an extra item of the checklist');
select results_eq($$select description, origin, camera_only, is_mandatory, source_template_item_id from public.task_checklist_items where id = pg_temp.id('i_extra')$$,
    $$values ('Towing photo'::text, 'extra'::text, true, false, 'd5740000-0000-4000-8000-000000000004'::uuid)$$,
    '[58] origin extra; text and camera-only from the checklist');
select throws_ok($$select public.add_task_checklist_item(pg_temp.id('t1'), null, null, true, 'd5740000-0000-4000-8000-000000000004')$$,
    '22023', 'This item is already on the task', '[59] the same checklist item twice is refused');
select throws_ok($$select public.add_task_checklist_item(pg_temp.id('t1'), null, null, true, 'd5740000-0000-4000-8000-000000000005')$$,
    '22023', 'Choose an item of a checklist that is in use for this case', '[60] an item of a checklist not offered for the case is refused');
select throws_ok($$select public.add_task_checklist_item(pg_temp.id('t1'), 'x', null, true)$$,
    '22023', 'A checklist item needs a description of 3 to 200 characters', '[61] description 3-200');
select throws_ok($$select public.add_task_checklist_item(pg_temp.id('t1'), 'Old category', 'd5720000-0000-4000-8000-000000000002', true)$$,
    '22023', 'Choose an evidence category that is in use', '[62] category out of use refused');
select throws_ok($$select public.add_task_checklist_item('d5760000-0000-4000-8000-000000000002', 'On submitted', null, true)$$,
    '22023', 'This case was submitted. Reopen it from Submissions when the insurer asks.', '[63] submitted case: reuses the D46 message');

select lives_ok($$select public.update_task_checklist_item(pg_temp.id('i_custom'), 'Photo of the signed job card', null, false)$$,
    '[64] office edits text, clears the category, makes it optional');
select results_eq($$select description, category_id, is_mandatory from public.task_checklist_items where id = pg_temp.id('i_custom')$$,
    $$values ('Photo of the signed job card'::text, null::uuid, false)$$, '[65] values replaced');
select is(pg_temp.msgs('d5750000-0000-4000-8000-000000000001',
    'Checklist updated for "Garage visit": changed "Photo of the job card" to "Photo of the signed job card" (now optional, evidence category changed)'), 1,
    '[66] change message');
select is(pg_temp.audits('TASK_CHECKLIST_ITEM_UPDATED', pg_temp.id('i_custom')), 1, '[67] audit TASK_CHECKLIST_ITEM_UPDATED');
select lives_ok($$select public.update_task_checklist_item(pg_temp.id('i_custom'), 'Photo of the signed job card', null, false)$$,
    '[68] saving the same values');
select is(pg_temp.audits('TASK_CHECKLIST_ITEM_UPDATED', pg_temp.id('i_custom')), 1, '[69] ... writes nothing');
select throws_ok($$select public.update_task_checklist_item(pg_temp.id('i_custom'), 'Photo', null, null)$$,
    '22023', 'Say whether the item is required', '[70] required flag is needed');

select lives_ok($$select public.remove_task_checklist_item(pg_temp.id('i_custom'))$$, '[71] office removes an item without files');
select ok(not exists (select 1 from pg_temp.items(pg_temp.id('t1')) where id = pg_temp.id('i_custom'))
          and pg_temp.msgs('d5750000-0000-4000-8000-000000000001', 'Checklist updated for "Garage visit": removed "Photo of the signed job card"') = 1
          and pg_temp.audits('TASK_CHECKLIST_ITEM_REMOVED', pg_temp.id('i_custom')) = 1,
    '[72] hard delete, thread message, audit TASK_CHECKLIST_ITEM_REMOVED');
select throws_ok(format($$select public.remove_task_checklist_item(%L)$$, (select id from pg_temp.items(pg_temp.id('t1')) where position = 4)),
    '22023', 'This item already has files; it cannot be removed', '[73] a ticked (waived) item cannot be removed');

-- other office / field on the office RPCs
set local request.jwt.claims to '{"sub":"d5700000-0000-4000-8000-0000000000b2","role":"authenticated"}';
select throws_ok($$select public.add_task_checklist_item(pg_temp.id('t1'), 'Not my case', null, true)$$,
    '42501', null::text, '[74] another office employee cannot add');
select throws_ok($$select public.update_task_checklist_item(pg_temp.id('i_extra'), 'Not my case', null, true)$$,
    '42501', null::text, '[75] ... nor edit');
select throws_ok($$select public.remove_task_checklist_item(pg_temp.id('i_extra'))$$,
    '42501', null::text, '[76] ... nor remove');
set local request.jwt.claims to '{"sub":"d5700000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select throws_ok($$select public.add_task_checklist_item(pg_temp.id('t1'), 'Field via office RPC', null, true)$$,
    '42501', null::text, '[77] field cannot use the office RPCs');

-- =====================================================================
-- [78-98] Field operator's own items
-- =====================================================================
select lives_ok($$insert into t_ids values ('i_field', public.add_field_checklist_item(pg_temp.id('t1'), 'Photo of the tyre',
    'd5780000-0000-4000-8000-000000000001'))$$, '[78] the operator adds an item');
select results_eq($$select origin, is_mandatory, category_id, added_by, client_item_id from public.task_checklist_items where id = pg_temp.id('i_field')$$,
    $$values ('field'::text, false, null::uuid, 'd5700000-0000-4000-8000-0000000000f1'::uuid, 'd5780000-0000-4000-8000-000000000001'::uuid)$$,
    '[79] origin field, optional, no category, added_by the operator');
select is(public.add_field_checklist_item(pg_temp.id('t1'), 'Photo of the tyre', 'd5780000-0000-4000-8000-000000000001'), pg_temp.id('i_field'),
    '[80] the same client_item_id returns the same item');
select is((select count(*)::int from public.task_checklist_items where task_id = pg_temp.id('t1') and origin = 'field'), 1, '[81] ... no second row');
select is(pg_temp.msgs('d5750000-0000-4000-8000-000000000001', 'Ravi Field added a checklist item to "Garage visit": "Photo of the tyre"'), 1,
    '[82] thread message once');
select results_eq($$select origin, added_by from public.v_case_checklist where checklist_item_id = pg_temp.id('i_field')$$,
    $$values ('field'::text, 'd5700000-0000-4000-8000-0000000000f1'::uuid)$$, '[83] the operator sees origin and added_by in v_case_checklist');
select ok((select count(*) from public.case_messages where case_id = 'd5750000-0000-4000-8000-000000000001'
             and body like 'Checklist updated for "Garage visit"%') >= 2, '[84] the operator reads the office''s checklist messages');
select throws_ok($$select public.add_field_checklist_item(pg_temp.id('t1'), 'ab', 'd5780000-0000-4000-8000-000000000002')$$,
    '22023', 'A checklist item needs a description of 3 to 200 characters', '[85] description 3-200');
select throws_ok($$select public.add_field_checklist_item(pg_temp.id('t1'), 'Spare tyre', null)$$,
    '22023', 'client_item_id is required', '[86] client_item_id is required');
select throws_ok($$select public.remove_field_checklist_item(pg_temp.id('i_extra'))$$,
    '42501', 'You can remove only items you added', '[87] the operator cannot remove an office item');
set local request.jwt.claims to '{"sub":"d5700000-0000-4000-8000-0000000000f2","role":"authenticated"}';
select throws_ok($$select public.add_field_checklist_item(pg_temp.id('t1'), 'Photo of the tyre', 'd5780000-0000-4000-8000-000000000001')$$,
    '23505', 'This item id is already used', '[88] another operator cannot reuse the client_item_id');
select throws_ok($$select public.add_field_checklist_item(pg_temp.id('t1'), 'Not my task', 'd5780000-0000-4000-8000-000000000003')$$,
    'P0002', 'Task not found', '[89] another operator cannot add to the task');
select throws_ok($$select public.remove_field_checklist_item(pg_temp.id('i_field'))$$,
    'P0002', 'Checklist item not found', '[90] ... nor remove its items');
set local request.jwt.claims to '{"sub":"d5700000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select throws_ok($$select public.add_field_checklist_item(pg_temp.id('t1'), 'Office via field RPC', 'd5780000-0000-4000-8000-000000000004')$$,
    '42501', null::text, '[91] office cannot use the field RPC');
select lives_ok($$select public.update_task_checklist_item(pg_temp.id('i_field'), 'Photo of the tyre', 'd5720000-0000-4000-8000-000000000001', true)$$,
    '[92] office gives a field item a category and makes it required');
reset role;
select ok(exists (select 1 from public.notifications where user_id = 'd5700000-0000-4000-8000-0000000000b1'
                    and kind = 'task_checklist_item_added' and dedupe_key = 'task_checklist_item_added:' || pg_temp.id('i_field'))
          and pg_temp.audits('TASK_CHECKLIST_ITEM_ADDED', pg_temp.id('i_field')) = 1,
    '[93] the case owner is notified; audit TASK_CHECKLIST_ITEM_ADDED');
-- 20 field items per task: fill the standard task up to the limit
insert into public.task_checklist_items (task_id, position, description, is_mandatory, origin, added_by)
select pg_temp.id('t_std'), 10 + g, 'Field item ' || g, false, 'field', 'd5700000-0000-4000-8000-0000000000f1' from generate_series(1, 20) g;
set local role authenticated;
set local request.jwt.claims to '{"sub":"d5700000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select throws_ok($$select public.add_field_checklist_item(pg_temp.id('t_std'), 'One too many', 'd5780000-0000-4000-8000-000000000005')$$,
    '22023', 'You can add at most 20 items to one task', '[94] at most 20 field items per task');
-- own item with a tick cannot be removed; without, it can
select lives_ok($$insert into t_ids values ('i_field2', public.add_field_checklist_item(pg_temp.id('t1'), 'Photo of the spare wheel',
    'd5780000-0000-4000-8000-000000000006'))$$, '[95] a second own item');
update public.task_checklist_items set status = 'not_available', note = 'No spare' where id = pg_temp.id('i_field2');
select throws_ok($$select public.remove_field_checklist_item(pg_temp.id('i_field2'))$$,
    '22023', 'This item already has files; it cannot be removed', '[96] a ticked own item cannot be removed');
select lives_ok($$select public.remove_field_checklist_item(pg_temp.id('i_field'))$$, '[97] the operator removes an own item without files');
reset role;
select ok(not exists (select 1 from public.task_checklist_items where id = pg_temp.id('i_field'))
          and pg_temp.msgs('d5750000-0000-4000-8000-000000000001', 'Ravi Field removed a checklist item from "Garage visit": "Photo of the tyre"') = 1
          and pg_temp.audits('TASK_CHECKLIST_ITEM_REMOVED', pg_temp.id('i_field')) = 1,
    '[98] hard delete, thread message, audit');

select * from finish();
rollback;
