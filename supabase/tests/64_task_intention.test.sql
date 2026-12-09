-- D84 task intention (20261208600000_task_intention.sql): checklist_templates.default_intention through
-- save_checklist_template(p_default_intention), tasks.intention through create_field_task(p_intention) and
-- set_task_intention(); field reads the intention of own tasks only and cannot change it; staff out of D44 scope
-- cannot edit; evidence_labels.intention_answered / intention_note: LLM rows only, shape-checked, immutable,
-- written by record_llm_labels, exposed by v_field_evidence_labels. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(58);

-- ---------------------------------------------------------------------
-- Fixture (prefix 64): a1 admin, b1 office (owns the case), b2 office (owns none), f1 / f2 field.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','64000000-0000-4000-8000-0000000000a1','authenticated','authenticated','ti-admin@example.com',null,'{"role":"admin","full_name":"TI Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','64000000-0000-4000-8000-0000000000b1','authenticated','authenticated','ti-off1@example.com',null,'{"role":"office","full_name":"TI Office"}','{}'),
 ('00000000-0000-0000-0000-000000000000','64000000-0000-4000-8000-0000000000b2','authenticated','authenticated','ti-off2@example.com',null,'{"role":"office","full_name":"TI Office Two"}','{}'),
 ('00000000-0000-0000-0000-000000000000','64000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919864000001','{"role":"field","full_name":"TI Field One"}','{}'),
 ('00000000-0000-0000-0000-000000000000','64000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919864000002','{"role":"field","full_name":"TI Field Two"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('64100000-0000-4000-8000-000000000001', 'TI Insurer', 'TII', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id, status)
values ('64200000-0000-4000-8000-000000000001', '64100000-0000-4000-8000-000000000001', 'TI-1', 'motor',
        '64000000-0000-4000-8000-0000000000b1', 'assigned');
insert into public.evidence_categories (id, code, name)
values ('64300000-0000-4000-8000-000000000001', 'ti_vehicle', 'TI vehicle'),
       ('64300000-0000-4000-8000-000000000002', 'ti_other', 'TI other');

create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated;
create temp table t_res (k text primary key, v text) on commit drop;
grant all on t_res to authenticated;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select v from t_ids where k = p $$;
-- reads whatever the caller's RLS
create function pg_temp.task_intention(p uuid) returns text
language sql stable security definer set search_path = '' as $$ select intention from public.tasks where id = p $$;
create function pg_temp.checklist_intention(p uuid) returns text
language sql stable security definer set search_path = '' as $$ select default_intention from public.checklist_templates where id = p $$;
create function pg_temp.as_user(p text) returns void language plpgsql as $$
begin
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
end $$;
create function pg_temp.as_owner() returns void language plpgsql as $$
begin
    perform set_config('role', 'postgres', true);
    perform set_config('request.jwt.claims', '', true);
end $$;

-- [1-6] columns
select has_column('public', 'tasks', 'intention', '[1] tasks has an intention column');
select has_column('public', 'checklist_templates', 'default_intention', '[2] checklist_templates has a default_intention column');
select has_column('public', 'evidence_labels', 'intention_answered', '[3] evidence_labels has an intention_answered column');
select has_column('public', 'evidence_labels', 'intention_note', '[4] evidence_labels has an intention_note column');
select is((select array_agg(column_name::text order by ordinal_position desc) from (
              select column_name, ordinal_position from information_schema.columns
               where table_schema = 'public' and table_name = 'v_field_evidence_labels'
               order by ordinal_position desc limit 2) x),
    array['intention_answered', 'intention_note'], '[5] the field view appends intention_note, intention_answered (old clients keep working)');
select ok(not has_function_privilege('authenticated',
        'private.create_field_task_core(uuid, uuid, text, text, uuid, public.task_kind, timestamptz, text, uuid, text, jsonb)', 'execute'),
    '[6] the renamed create_field_task core is not callable by signed-in users');

-- ---------------------------------------------------------------------
-- [7-12] create_field_task(p_intention) as the owning office user
-- ---------------------------------------------------------------------
select pg_temp.as_user('64000000-0000-4000-8000-0000000000b1');
select lives_ok($$insert into t_ids values ('t1', public.create_field_task(
        p_case_id => '64200000-0000-4000-8000-000000000001', p_assignee_id => '64000000-0000-4000-8000-0000000000f1',
        p_title => 'Garage visit', p_intention => E'  Confirm the damage matches the rear-end story.\r\nRead chassis no.  '))$$,
    '[7] the office creates a task with an intention');
select is(pg_temp.task_intention(pg_temp.id('t1')), E'Confirm the damage matches the rear-end story.\nRead chassis no.',
    '[8] ... stored trimmed with LF line ends');
select lives_ok($$insert into t_ids values ('t2', public.create_field_task(
        p_case_id => '64200000-0000-4000-8000-000000000001', p_assignee_id => '64000000-0000-4000-8000-0000000000f1',
        p_title => 'Spot visit'))$$,
    '[9] a call without p_intention keeps working (callers from before D84)');
select is(pg_temp.task_intention(pg_temp.id('t2')), null, '[10] ... and leaves the intention empty');
select throws_ok($$select public.create_field_task(
        p_case_id => '64200000-0000-4000-8000-000000000001', p_assignee_id => '64000000-0000-4000-8000-0000000000f1',
        p_title => 'Too long', p_intention => repeat('x', 1001))$$,
    '22023', 'What to look for can be at most 1000 characters', '[11] an intention over 1000 characters is refused');
select pg_temp.as_owner();
select is((select count(*)::int from public.tasks where case_id = '64200000-0000-4000-8000-000000000001' and title = 'Too long'), 0,
    '[12] ... and no task is created');

-- ---------------------------------------------------------------------
-- [13-21] set_task_intention
-- ---------------------------------------------------------------------
select pg_temp.as_user('64000000-0000-4000-8000-0000000000b1');
select is(public.set_task_intention(pg_temp.id('t2'), 'Look at the road and skid marks.'), true, '[13] the owner sets an intention on an open task');
select is(pg_temp.task_intention(pg_temp.id('t2')), 'Look at the road and skid marks.', '[14] ... stored');
select is(public.set_task_intention(pg_temp.id('t2'), '  Look at the road and skid marks.  '), false, '[15] the same text again changes nothing');
select pg_temp.as_owner();
select is((select old_data->'intention' from public.audit_log where action = 'TASK_INTENTION_UPDATED' and record_id = pg_temp.id('t2')),
    'null'::jsonb, '[16] the audit row keeps the old (empty) value ...');
select is((select new_data->>'intention' from public.audit_log where action = 'TASK_INTENTION_UPDATED' and record_id = pg_temp.id('t2')),
    'Look at the road and skid marks.', '[17] ... and the new text');
select is((select count(*)::int from public.case_messages where task_id = pg_temp.id('t2') and body = 'What to look for updated: Spot visit'
            and visibility <> 'staff'), 1, '[18] a thread line the operator sees says what to look for changed');
select is((select count(*)::int from public.notifications where user_id = '64000000-0000-4000-8000-0000000000f1'
            and title like '%what to look for changed'), 1, '[19] the operator is notified');
select pg_temp.as_user('64000000-0000-4000-8000-0000000000b1');
select is(public.set_task_intention(pg_temp.id('t2'), '   '), true, '[20] blank removes the intention');
select is(pg_temp.task_intention(pg_temp.id('t2')), null, '[21] ... now empty');
select lives_ok($$select public.set_task_intention(pg_temp.id('t2'), 'Look at the road and skid marks.')$$, '[22] set again');

-- [23-24] staff have no direct UPDATE on tasks
update public.tasks set intention = 'direct write' where id = pg_temp.id('t1');
select is(pg_temp.task_intention(pg_temp.id('t1')), E'Confirm the damage matches the rear-end story.\nRead chassis no.',
    '[23] a direct UPDATE by staff changes nothing (no staff UPDATE policy)');
select throws_ok($$select public.set_task_intention(pg_temp.id('t1'), repeat('y', 1001))$$, '22023', null::text,
    '[24] set_task_intention refuses over 1000 characters');

-- [25-26] staff out of D44 scope
select pg_temp.as_user('64000000-0000-4000-8000-0000000000b2');
select throws_ok($$select public.set_task_intention(pg_temp.id('t1'), 'Other office')$$, '42501', null::text,
    '[25] an office user out of scope cannot edit the intention');
select is((select count(*)::int from public.tasks where id = pg_temp.id('t1')), 0, '[26] ... nor read the task');

-- ---------------------------------------------------------------------
-- [27-31] field
-- ---------------------------------------------------------------------
select pg_temp.as_user('64000000-0000-4000-8000-0000000000f1');
select is((select intention from public.tasks where id = pg_temp.id('t1')), E'Confirm the damage matches the rear-end story.\nRead chassis no.',
    '[27] the assigned operator reads the intention of his task');
select throws_ok($$update public.tasks set intention = 'mine' where id = pg_temp.id('t1')$$, '42501', 'Field users may only update task status',
    '[28] the operator cannot change it');
select throws_ok($$select public.set_task_intention(pg_temp.id('t1'), 'mine')$$, '42501', null::text,
    '[29] the operator cannot call set_task_intention');
select pg_temp.as_user('64000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.tasks where id in (pg_temp.id('t1'), pg_temp.id('t2'))), 0,
    '[30] another operator reads no intention of tasks that are not his');
select throws_ok($$select public.create_field_task(p_case_id => '64200000-0000-4000-8000-000000000001',
        p_assignee_id => '64000000-0000-4000-8000-0000000000f2', p_title => 'Self', p_intention => 'x')$$, '42501', null::text,
    '[31] an operator cannot create a task with an intention');

-- [32] a finished task cannot be changed
select pg_temp.as_owner();
update public.tasks set status = 'cancelled' where id = pg_temp.id('t2');
select pg_temp.as_user('64000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.set_task_intention(pg_temp.id('t2'), 'late')$$, '22023', null::text,
    '[32] the intention of a cancelled task cannot be changed');

-- [33] constraint
select pg_temp.as_owner();
select throws_ok($$insert into public.tasks (case_id, title, intention) values ('64200000-0000-4000-8000-000000000001', 'Blank', '   ')$$,
    '23514', null::text, '[33] a blank intention violates the check (null instead)');

-- ---------------------------------------------------------------------
-- [34-40] checklist default intention
-- ---------------------------------------------------------------------
select pg_temp.as_user('64000000-0000-4000-8000-0000000000a1');
select lives_ok($$insert into t_ids select 'cl', id from public.save_checklist_template(null, null, 'TI motor', 'motor', null,
        '[{"description":"Vehicle photos"}]'::jsonb, p_default_intention => ' Match the damage with the story. ')$$,
    '[34] the admin saves a new checklist with a default intention');
select is(pg_temp.checklist_intention(pg_temp.id('cl')), 'Match the damage with the story.', '[35] ... stored trimmed');
select lives_ok($$select public.save_checklist_template(p_template_id => pg_temp.id('cl'), p_expected_version => 1, p_name => 'TI motor',
        p_claim_type => 'motor', p_insurer_id => null, p_items => '[{"description":"Vehicle photos"}]'::jsonb)$$,
    '[36] a save without p_default_intention keeps working');
select is(pg_temp.checklist_intention(pg_temp.id('cl')), 'Match the damage with the story.', '[37] ... and keeps the default');
select lives_ok($$select public.save_checklist_template(pg_temp.id('cl'), 2, 'TI motor', 'motor', null,
        '[{"description":"Vehicle photos"}]'::jsonb, '')$$, '[38] saving an empty default ...');
select is(pg_temp.checklist_intention(pg_temp.id('cl')), null, '[39] ... clears it');
select throws_ok($$select public.save_checklist_template(pg_temp.id('cl'), 3, 'TI motor', 'motor', null,
        '[{"description":"Vehicle photos"}]'::jsonb, repeat('z', 1001))$$, '22023', null::text,
    '[40] a default over 1000 characters is refused');
select pg_temp.as_user('64000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.save_checklist_template(pg_temp.id('cl'), 3, 'TI motor', 'motor', null,
        '[{"description":"Vehicle photos"}]'::jsonb, 'office')$$, '42501', null::text,
    '[41] office staff cannot save checklists (or their default intention)');

-- ---------------------------------------------------------------------
-- [42-52] labels
-- ---------------------------------------------------------------------
select pg_temp.as_user('64000000-0000-4000-8000-0000000000f1');
select lives_ok($$select public.post_thread_message('64200000-0000-4000-8000-000000000001', '64400000-0000-4000-8000-000000000001',
       'media', 'Garage photos', pg_temp.id('t1'), null, jsonb_build_array(jsonb_build_object(
         'evidence_type', 'photo', 'capture_source', 'camera', 'sha256', repeat('64', 32), 'mime_type', 'image/jpeg',
         'size_bytes', 1000, 'device_captured_at', now() - interval '1 minute',
         'storage_path', 'cases/64200000-0000-4000-8000-000000000001/tasks/' || pg_temp.id('t1') || '/' || repeat('64', 32) || '.jpg')))$$,
    '[42] the operator posts a photo on the task');
select pg_temp.as_owner();
insert into t_ids select 'e1', id from public.evidence where sha256 = repeat('64', 32);

select is(public.record_llm_labels(pg_temp.id('e1'),
    jsonb_build_object('pipeline_version', 'v1+esc', 'model', 'anthropic/claude-sonnet-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'ti_vehicle', 'confidence', 0.9),
                                                   jsonb_build_object('code', 'ti_other', 'confidence', 0.2)),
                       'needs_detail', false, 'description', 'Rear bumper pushed in at bumper height.',
                       'intention_answered', ' Partly ', 'intention_note', '  Rear damage fits a rear-end hit; chassis plate not shown.  '),
    jsonb_build_object('pipeline_version', 'v1', 'model', 'anthropic/claude-haiku-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'ti_vehicle', 'confidence', 0.4)),
                       'intention_answered', 'no', 'intention_note', 'Too dark.')) ->> 'labels', '2',
    '[43] the worker stores an answer with its intention verdict and note');
select is((select intention_answered || '|' || intention_note from public.evidence_labels
            where evidence_id = pg_temp.id('e1') and is_active and intention_answered is not null),
    'partly|Rear damage fits a rear-end hit; chassis plate not shown.', '[44] verdict lower-cased, note trimmed, on the first row');
select is((select count(*)::int from public.evidence_labels where evidence_id = pg_temp.id('e1') and is_active and intention_answered is null), 1,
    '[45] the second row of the answer carries no verdict');
select is((select intention_answered || '|' || intention_note from public.evidence_labels
            where evidence_id = pg_temp.id('e1') and not is_active and pipeline_version = 'v1'),
    'no|Too dark.', '[46] the superseded first answer keeps its own');
select is(public.record_llm_labels(pg_temp.id('e1'),
    jsonb_build_object('pipeline_version', 'v2', 'model', 'anthropic/claude-haiku-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'ti_vehicle', 'confidence', 0.9)),
                       'intention_answered', 'maybe', 'intention_note', 'Something')) ->> 'labels', '1',
    '[47] an answer with an invalid verdict is still stored');
select is((select coalesce(intention_answered, 'null') || '|' || coalesce(intention_note, 'null') from public.evidence_labels
            where evidence_id = pg_temp.id('e1') and is_active),
    'null|null', '[48] ... without the verdict and without the note');

select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, intention_answered)
                   values (pg_temp.id('e1'), '64300000-0000-4000-8000-000000000002', 1, 'human', 'yes')$$,
    '42501', 'Only labeller answers say whether a file answers the task''s intention', '[49] a non-LLM label cannot carry a verdict');
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, pipeline_version, intention_answered)
                   values (pg_temp.id('e1'), '64300000-0000-4000-8000-000000000002', 0.5, 'llm', 'x', 'maybe')$$,
    '23514', null::text, '[50] an unknown verdict violates the check');
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, pipeline_version, intention_note)
                   values (pg_temp.id('e1'), '64300000-0000-4000-8000-000000000002', 0.5, 'llm', 'x', 'a note')$$,
    '23514', null::text, '[51] a note without a verdict violates the check');
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, pipeline_version, intention_answered, intention_note)
                   values (pg_temp.id('e1'), '64300000-0000-4000-8000-000000000002', 0.5, 'llm', 'x', 'yes', repeat('n', 501))$$,
    '23514', null::text, '[52] a note over 500 characters violates the check');
select throws_ok($$update public.evidence_labels set intention_note = 'changed' where evidence_id = pg_temp.id('e1') and pipeline_version = 'v1'$$,
    '42501', 'Labels can only be deactivated', '[53] the verdict and note are immutable');

-- field view: put the escalation answer back as the current one
select public.record_llm_labels(pg_temp.id('e1'),
    jsonb_build_object('pipeline_version', 'v3', 'model', 'anthropic/claude-haiku-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'ti_vehicle', 'confidence', 0.9)),
                       'description', 'Rear bumper pushed in.', 'intention_answered', 'yes', 'intention_note', 'Damage fits a rear-end hit.'));
select pg_temp.as_user('64000000-0000-4000-8000-0000000000f1');
select is((select intention_answered || '|' || intention_note from public.v_field_evidence_labels where evidence_id = pg_temp.id('e1')),
    'yes|Damage fits a rear-end hit.', '[54] the operator reads the verdict and note of his file through the field view');
select is((select count(*)::int from public.evidence_labels), 0, '[55] ... but no evidence_labels row directly');
select pg_temp.as_user('64000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.v_field_evidence_labels where evidence_id = pg_temp.id('e1')), 0,
    '[56] another operator reads nothing of that file');
select pg_temp.as_user('64000000-0000-4000-8000-0000000000b1');
select is((select intention_answered from public.evidence_labels where evidence_id = pg_temp.id('e1') and is_active), 'yes',
    '[57] the owning office user reads the verdict');
select pg_temp.as_user('64000000-0000-4000-8000-0000000000b2');
select is((select count(*)::int from public.evidence_labels where evidence_id = pg_temp.id('e1')), 0,
    '[58] an office user out of scope reads nothing');

select * from finish();
rollback;
