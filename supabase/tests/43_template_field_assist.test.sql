-- P2 WP1: template attributes (20261130000000_template_field_assist.sql, D60, D63, D68): columns and their
-- checks, backfill / seed state, load_case_template() round trip of assist / draft / check / text_shape /
-- text_markup / judgement / draft_prompt, defaults for missing keys, refusals. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(68);

insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','43000000-0000-4000-8000-0000000000a1','authenticated','authenticated','tfa-admin@example.com',null,'{"role":"admin","full_name":"TFA Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','43000000-0000-4000-8000-0000000000b1','authenticated','authenticated','tfa-off@example.com',null,'{"role":"office","full_name":"TFA Office"}','{}');
insert into public.insurers (id, name, code) values ('43100000-0000-4000-8000-000000000001', 'Template Assist Insurer', 'TFA');

-- config builder: one section with the given fields, plus top-level extras
create function pg_temp.cfg(p_variant text, p_fields jsonb, p_extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('insurer_code', 'TFA', 'claim_type', 'motor', 'variant', p_variant, 'name', 'TFA ' || p_variant,
                            'output_formats', jsonb_build_array('pdf'),
                            'sections', jsonb_build_array(jsonb_build_object('key', 'main', 'title', 'Main', 'fields', p_fields)))
         || p_extra $$;
create function pg_temp.base() returns jsonb language sql as $$
  select '[{"key":"insurer_claim_no","label":"Claim","source":"intake","draft":false,"check":{"kind":"claim_no","group":"claim_no"}},
           {"key":"status_choice","label":"Status","type":"choice","options":["Recommended","Repudiate"]},
           {"key":"summary","label":"Summary","type":"long_text","text_shape":"ordered_list","text_markup":true},
           {"key":"notes","label":"Notes","type":"long_text","assist":"none"},
           {"key":"ground","label":"Ground"},
           {"key":"amount","label":"Amount","type":"number"},
           {"key":"loss","label":"Loss","type":"date","check":{"kind":"date"}},
           {"key":"flag","label":"Flag","type":"boolean"},
           {"key":"tags","label":"Tags","type":"multi_choice","options":["a","b"]}]'::jsonb $$;
create function pg_temp.judg(p_sets jsonb default '{"status_choice":"Recommended","ground":null}') returns jsonb language sql as $$
  select jsonb_build_object('judgement', jsonb_build_object('outcomes', jsonb_build_array(
             jsonb_build_object('key', 'recommended', 'label', 'Recommended', 'sets', p_sets),
             jsonb_build_object('key', 'repudiate', 'label', 'Repudiation', 'sets', jsonb_build_object('status_choice', 'Repudiate')))),
         'draft_prompt', 'Write a short report.') $$;
create function pg_temp.fld(p_variant text, p_key text) returns public.case_template_fields language sql as $$
  select f.* from public.case_template_fields f join public.case_templates t on t.id = f.template_id
   where t.insurer_id = '43100000-0000-4000-8000-000000000001' and t.variant = p_variant and t.is_active and f.key = p_key $$;
create function pg_temp.tpl(p_variant text) returns public.case_templates language sql as $$
  select t.* from public.case_templates t
   where t.insurer_id = '43100000-0000-4000-8000-000000000001' and t.variant = p_variant and t.is_active $$;

-- =====================================================================
-- [1-8] Columns
-- =====================================================================
select has_column('public', 'case_template_fields', 'assist_mode', '[1] case_template_fields.assist_mode');
select has_column('public', 'case_template_fields', 'draft_enabled', '[2] case_template_fields.draft_enabled');
select has_column('public', 'case_template_fields', 'text_shape', '[3] case_template_fields.text_shape');
select has_column('public', 'case_template_fields', 'text_markup', '[4] case_template_fields.text_markup');
select has_column('public', 'case_template_fields', 'check_kind', '[5] case_template_fields.check_kind');
select has_column('public', 'case_template_fields', 'check_group', '[6] case_template_fields.check_group');
select has_column('public', 'case_templates', 'judgement', '[7] case_templates.judgement');
select has_column('public', 'case_templates', 'draft_prompt', '[8] case_templates.draft_prompt');

-- =====================================================================
-- [9-14] Seed / backfill state
-- =====================================================================
select is((select count(*)::int from public.case_template_fields where field_type = 'long_text' and (assist_mode <> 'format' and assist_mode <> 'none')), 0,
    '[9] long_text fields are format or none');
select is((select count(*)::int from public.case_template_fields where field_type = 'long_text' and text_shape is null), 0,
    '[10] every loaded long_text field has a text shape (backfill / loader default)');
select is((select count(*)::int from public.case_template_fields where field_type <> 'long_text' and assist_mode <> 'none'), 0,
    '[11] no Format action on non-long-text fields');
select is((select count(*)::int from public.case_templates t join public.insurers i on i.id = t.insurer_id
            where i.code in ('ICL', 'IGI') and t.is_active and t.judgement is not null and t.draft_prompt is not null), 3,
    '[12] the three seeded templates carry a judgement and a draft prompt');
select is((select count(*)::int from public.case_template_fields f join public.case_templates t on t.id = f.template_id
            join public.insurers i on i.id = t.insurer_id
            where i.code in ('ICL', 'IGI') and t.is_active and f.key = 'insurer_claim_no' and not f.draft_enabled), 3,
    '[13] seeded claim numbers are draft: false');
select is((select count(*)::int from public.case_template_fields f join public.case_templates t on t.id = f.template_id
            join public.insurers i on i.id = t.insurer_id
            where i.code in ('ICL', 'IGI') and t.is_active and f.key = 'investigation_status' and f.draft_enabled), 3,
    '[14] seeded conclusion fields are drafted (from the judgement)');

-- =====================================================================
-- [15-21] Column checks (direct inserts as postgres)
-- =====================================================================
select lives_ok($$select public.load_case_template(pg_temp.cfg('plain', '[{"key":"insurer_claim_no","label":"Claim","source":"intake"},
                  {"key":"story","label":"Story","type":"long_text"},{"key":"when_at","label":"When","type":"number"}]'))$$,
    '[15] a template without any of the new keys loads');
select throws_ok($$update public.case_template_fields set assist_mode = 'draft' where id = (pg_temp.fld('plain', 'story')).id$$,
    '23514', null, '[16] assist_mode is format or none');
select throws_ok($$update public.case_template_fields set assist_mode = 'format' where id = (pg_temp.fld('plain', 'insurer_claim_no')).id$$,
    '23514', null, '[17] assist_mode format only on long_text');
select throws_ok($$update public.case_template_fields set check_kind = 'date' where id = (pg_temp.fld('plain', 'when_at')).id$$,
    '23514', null, '[18] check kind date only on date / datetime / text');
select throws_ok($$update public.case_template_fields set check_group = 'loss_date' where id = (pg_temp.fld('plain', 'insurer_claim_no')).id$$,
    '23514', null, '[19] check group needs a kind');
select throws_ok($$update public.case_template_fields set text_shape = 'ordered_list' where id = (pg_temp.fld('plain', 'insurer_claim_no')).id$$,
    '23514', null, '[20] text shape only on long_text');
select throws_ok($$update public.case_templates set judgement = '{"outcomes":[{"key":"a","label":"A"}]}', draft_prompt = 'x'
                   where id = (pg_temp.tpl('plain')).id$$,
    '23514', null, '[21] judgement needs 2-6 outcomes');
select throws_ok($$update public.case_templates set draft_prompt = 'x' where id = (pg_temp.tpl('plain')).id$$,
    '23514', null, '[22] draft_prompt only with judgement');
select throws_ok($$update public.case_templates set judgement = '{"outcomes":[{"key":"a","label":"A"},{"key":"b","label":"B"}]}',
                   draft_prompt = repeat('x', 8001) where id = (pg_temp.tpl('plain')).id$$,
    '23514', null, '[23] draft_prompt at most 8000 characters');

-- =====================================================================
-- [24-33] Defaults for missing keys
-- =====================================================================
select is((pg_temp.fld('plain', 'story')).assist_mode, 'format', '[24] long_text without assist -> format');
select is((pg_temp.fld('plain', 'story')).text_shape, 'paragraphs', '[25] long_text without text_shape -> paragraphs');
select is((pg_temp.fld('plain', 'story')).text_markup, false, '[26] long_text without text_markup -> false');
select is((pg_temp.fld('plain', 'insurer_claim_no')).assist_mode, 'none', '[27] text without assist -> none');
select is((pg_temp.fld('plain', 'insurer_claim_no')).text_shape, null, '[28] no text shape on text fields');
select is((pg_temp.fld('plain', 'insurer_claim_no')).draft_enabled, true, '[29] draft missing -> drafted');
select is((pg_temp.fld('plain', 'insurer_claim_no')).check_kind, null, '[30] no check -> no kind');
select is((pg_temp.tpl('plain')).judgement, null, '[31] no judgement -> null (no AI draft)');
select is((pg_temp.tpl('plain')).draft_prompt, null, '[32] no draft_prompt -> null');

-- =====================================================================
-- [33-44] Round trip with every key
-- =====================================================================
select lives_ok($$select public.load_case_template(pg_temp.cfg('full', pg_temp.base(), pg_temp.judg()))$$,
    '[33] a template with all attributes, judgement and draft prompt loads');
select is((pg_temp.fld('full', 'insurer_claim_no')).draft_enabled, false, '[34] draft: false stored');
select is((pg_temp.fld('full', 'insurer_claim_no')).check_kind, 'claim_no', '[35] check kind stored');
select is((pg_temp.fld('full', 'insurer_claim_no')).check_group, 'claim_no', '[36] check group stored');
select is((pg_temp.fld('full', 'loss')).check_group, null, '[37] check without group');
select is((pg_temp.fld('full', 'summary')).text_shape, 'ordered_list', '[38] text shape stored');
select is((pg_temp.fld('full', 'summary')).text_markup, true, '[39] text markup stored');
select is((pg_temp.fld('full', 'notes')).assist_mode, 'none', '[40] assist none on long_text kept');
select is((pg_temp.tpl('full')).draft_prompt, 'Write a short report.', '[41] draft prompt stored');
select is((pg_temp.tpl('full')).judgement -> 'outcomes' -> 0 ->> 'key', 'recommended', '[42] judgement stored');
select is((select created from public.load_case_template(pg_temp.cfg('full', pg_temp.base(), pg_temp.judg()))), false,
    '[43] identical config is a no-op');
select ok((select created from public.load_case_template(pg_temp.cfg('full', pg_temp.base(),
              pg_temp.judg() || '{"draft_prompt":"Write a longer report."}'))),
    '[44] a changed draft prompt is a new version');

-- =====================================================================
-- [45-56] Field attribute refusals
-- =====================================================================
select throws_like($$select public.load_case_template(pg_temp.cfg('bad1', '[{"key":"story","label":"S","type":"long_text","assist":"draft"}]'))$$,
    '%assist draft was removed (D68)%', '[45] assist: draft refused with the D68 message');
select throws_ok($$select public.load_case_template(pg_temp.cfg('bad2', '[{"key":"ground","label":"G","assist":"format"}]'))$$,
    '22023', null, '[46] assist: format refused on a text field');
select throws_ok($$select public.load_case_template(pg_temp.cfg('bad3', '[{"key":"ground","label":"G","assist":"rewrite"}]'))$$,
    '22023', null, '[47] unknown assist value refused');
select throws_ok($$select public.load_case_template(pg_temp.cfg('bad4', '[{"key":"ground","label":"G","draft":"no"}]'))$$,
    '22023', null, '[48] draft must be a boolean');
select throws_ok($$select public.load_case_template(pg_temp.cfg('bad5', '[{"key":"ground","label":"G","check":{"kind":"vin"}}]'))$$,
    '22023', null, '[49] unknown check kind refused');
select throws_ok($$select public.load_case_template(pg_temp.cfg('bad6', '[{"key":"ground","label":"G","check":{"kind":"name","strict":true}}]'))$$,
    '22023', null, '[50] unknown key in check refused');
select throws_ok($$select public.load_case_template(pg_temp.cfg('bad7', '[{"key":"amount","label":"A","type":"number","check":{"kind":"date"}}]'))$$,
    '22023', null, '[51] date check on a number field refused');
select throws_ok($$select public.load_case_template(pg_temp.cfg('bad8', '[{"key":"ground","label":"G","check":{"kind":"name","group":"Bad Group"}}]'))$$,
    '22023', null, '[52] check group must be snake_case');
select throws_ok($$select public.load_case_template(pg_temp.cfg('bad9', '[{"key":"story","label":"S","type":"long_text","text_shape":"table"}]'))$$,
    '22023', null, '[53] unknown text shape refused');
select throws_ok($$select public.load_case_template(pg_temp.cfg('bad10', '[{"key":"story","label":"S","type":"long_text","text_markup":"yes"}]'))$$,
    '22023', null, '[54] text_markup must be a boolean');
select is((select count(*)::int from public.case_templates where insurer_id = '43100000-0000-4000-8000-000000000001' and variant like 'bad%'), 0,
    '[55] refused loads leave no template rows');

-- =====================================================================
-- [56-68] Judgement refusals
-- =====================================================================
select throws_like($$select public.load_case_template(pg_temp.cfg('j1', pg_temp.base(), pg_temp.judg() - 'draft_prompt'))$$,
    '%judgement needs a draft_prompt%', '[56] judgement without draft_prompt refused');
select throws_like($$select public.load_case_template(pg_temp.cfg('j2', pg_temp.base(), '{"draft_prompt":"x"}'))$$,
    '%draft_prompt is refused without judgement%', '[57] draft_prompt without judgement refused');
select throws_ok($$select public.load_case_template(pg_temp.cfg('j3', pg_temp.base(),
                   '{"draft_prompt":"x","judgement":{"outcomes":[{"key":"only","label":"Only"}]}}'))$$,
    '22023', null, '[58] one outcome refused');
select throws_ok($$select public.load_case_template(pg_temp.cfg('j4', pg_temp.base(),
                   pg_temp.judg() || '{"judgement":{"outcomes":[{"key":"a1","label":"A"},{"key":"a2","label":"A"}],"default":"a1"}}'))$$,
    '22023', null, '[59] unknown key in judgement refused');
select throws_ok($$select public.load_case_template(pg_temp.cfg('j5', pg_temp.base(),
                   pg_temp.judg() || '{"judgement":{"outcomes":[{"key":"a1","label":"A"},{"key":"a1","label":"B"}]}}'))$$,
    '22023', null, '[60] duplicate outcome key refused');
select throws_ok($$select public.load_case_template(pg_temp.cfg('j6', pg_temp.base(),
                   pg_temp.judg() || '{"judgement":{"outcomes":[{"key":"A1","label":"A"},{"key":"a2","label":"B"}]}}'))$$,
    '22023', null, '[61] outcome key must be snake_case');
select throws_ok($$select public.load_case_template(pg_temp.cfg('j7', pg_temp.base(),
                   pg_temp.judg() || jsonb_build_object('judgement', jsonb_build_object('outcomes', jsonb_build_array(
                       jsonb_build_object('key', 'a1', 'label', repeat('L', 81)), jsonb_build_object('key', 'a2', 'label', 'B'))))))$$,
    '22023', null, '[62] outcome label at most 80 characters');
select throws_like($$select public.load_case_template(pg_temp.cfg('j8', pg_temp.base(), pg_temp.judg('{"verdict":"x"}')))$$,
    '%sets names unknown field verdict%', '[63] sets with an unknown field key refused');
select throws_like($$select public.load_case_template(pg_temp.cfg('j9', pg_temp.base(), pg_temp.judg('{"status_choice":"Maybe"}')))$$,
    '%sets status_choice must be one of the options%', '[64] sets with an invalid choice refused');
select throws_like($$select public.load_case_template(pg_temp.cfg('j10', pg_temp.base(), pg_temp.judg('{"insurer_claim_no":"X"}')))$$,
    '%may not be draft: false%', '[65] sets on a draft: false field refused');
select throws_ok($$select public.load_case_template(pg_temp.cfg('j11', pg_temp.base(), pg_temp.judg('{"amount":"5"}')))$$,
    '22023', null, '[66] sets on a number field refused');
select throws_ok($$select public.load_case_template(pg_temp.cfg('j12', pg_temp.base(), pg_temp.judg('{"loss":"05/11/2026","flag":"Yes"}')))$$,
    '22023', null, '[67] sets date must be yyyy-mm-dd');
select lives_ok($$select public.load_case_template(pg_temp.cfg('j13', pg_temp.base(),
                   pg_temp.judg('{"loss":"2026-11-05","flag":"No","tags":["a","b"],"summary":"Fixed **text**","ground":null}')))$$,
    '[68] valid sets for date, boolean, multi_choice, long_text and null load');

select * from finish();
rollback;
