# 09 — Template Model (D20)

One template per **insurer × claim type × variant** drives everything a case needs:

```
case template (e.g. IGI · motor · od)
 ├─ intake_rules         how to recognise the email and read its fields
 ├─ sections[]           the report, in order
 │   ├─ fields[]         source intake (from the email) or office (filled in the workspace)
 │   └─ categories[]     evidence categories whose images appear beside this section
 ├─ checklists[]         default field checklist (items carry categories)
 ├─ judgement            outcomes the office chooses before the AI draft, with the values each fixes (D68)
 ├─ draft_prompt         case-type instructions for the whole-report draft (D68)
 └─ output               requires_approval, output_formats, default_output_format,
                         docx_template_path, report_email
```

The same `evidence_categories` codes are used by the field checklist (pinned in the thread), the labelling pipeline (its target labels) and the report sections (its image panel). A photo labelled `dl_document` therefore ticks "DL" on the operator's checklist **and** appears beside the "Driver details" section.

## Files

| File | Purpose |
|---|---|
| `config/templates/_categories.yaml` | All evidence categories with file-name and text patterns |
| `config/templates/<insurer>-<claim>-<variant>.yaml` | One template, e.g. `igi-motor-od.yaml`, `icl-motor-od.yaml` |
| `config/templates/layouts/<template>.yaml` | Report layout of a template (D51, docs/13) |
| `config/templates/maps/<template>.yaml` | Category → report field map of a template, with scores (below) |

Both drafts were written from the real sample emails and reports (IndusInd/Reliance OD, ICICI Lombard OD) and load cleanly: IGI 15 sections / 92 fields (21 from intake), ICICI 11 sections / 72 fields (16 from intake). The subject patterns match the real subjects, and all 11 sample ICICI attachment names are labelled correctly by file-name rules alone.

## Template YAML reference

```yaml
insurer_code: IGI                 # insurers.code
claim_type: motor                 # claim_type enum
variant: od                       # lower-case key; od, theft, cashless, reimbursement, death ...
name: IndusInd (Reliance) — Motor OD investigation
requires_approval: true           # D23
output_formats: [pdf, docx]       # allowed at send time (D22)
default_output_format: pdf
docx_template_path: report-templates/igi-motor-od.docx   # not used by the generator (D51)
report_layout: layouts/igi-motor-od.yaml                 # report layout (D51, docs/13-report-layouts.md)
category_map: maps/igi-motor-od.yaml                     # category → field map with scores (below)

intake_rules:
  sender_domains: [indusindinsurance.com]
  subject_pattern: '<regex>'      # case-insensitive; capture groups named in subject_groups
  subject_groups: {variant: 1, insurer_claim_no: 2, insured_name: 3}
  table_parser: label_value_two_column
  investigation_points: {starts_after: 'following points', until: 'Claim Intimation Details'}
  attachments_as_evidence: true

report_email:
  reply_on_thread: true
  cc_from_original: true
  subject: 'Re: {{original_subject}}'
  attachment_name: '{{insurer_claim_no}}_{{insured_name}}_IR'

checklists:
  - {name: Motor OD — garage and spot visit, default: true}

judgement:                        # D68, optional; without it the template has no AI draft
  outcomes:
    - key: recommended            # snake_case, unique; stored in case_judgements.outcome_key
      label: Claim recommended    # shown in the judgement form
      sets: {investigation_status: Recommended, repudiate_ground: null}   # values the outcome fixes; null = empty
    - {key: repudiate, label: Repudiation, sets: {investigation_status: Repudiate}}
    - {key: discretion, label: Insurer discretion, sets: {investigation_status: Insurer discretion, repudiate_ground: null}}

draft_prompt: |                   # D68, required with judgement: what this insurer expects, tone, section notes
  IndusInd motor OD investigation report. …

sections:
  - key: driver                   # unique in the template
    title: Driver details
    guidance: optional help shown in the workspace
    categories: [dl_document]
    fields:
      - key: driver_name          # unique in the template (not only in the section)
        label: Driver name
        type: text                # text | long_text | number | currency | date | datetime | choice | multi_choice | boolean
        source: intake            # intake (filled from the email) | office (default)
        required: true
        options: []               # for choice / multi_choice
        extract: {labels: [Name], within: Driver Details}   # intake parser hints
        help: optional help text
        assist: format            # D60, long_text only: format | none (default format for long_text, none otherwise)
        draft: false              # D68: leave this field out of the AI draft (default: drafted)
        check: {kind: date, group: loss_date}   # D63: cross-verification kind and comparison group
```

`extract` keys used by the intake parser (M3 3.5): `labels` (one or more label texts from the email table, joined in order), `within` (the block heading under which the label appears), `regex` (optional pattern with one capture group).

## Loading

```
YAML  ──(loader script, M2 2.5)──►  JSON  ──►  public.load_evidence_categories(json)
                                         └──►  public.load_case_template(json, 'config/templates/x.yaml', true)
```

- Admin (or service role) only. Unknown category codes and unknown insurer codes are rejected.
- The SHA-256 of the JSON is stored; loading identical config is a no-op. Any change creates a new version and (with `activate = true`) makes it the active one.
- Cases keep the template version they started with, so editing a template never changes a report in progress.
- Categories are upserted by `code`; never rename a `code` once used.
- `report_layout` (D51): the loader reads the named file from `config/templates/layouts/`, embeds its asset images, validates it against this template's fields and sections, and sends it inside the JSON; `load_case_template()` stores it in `case_templates.report_layout`. The layout is part of the hashed config, so a layout change is a new version. Format: `docs/13-report-layouts.md`.

- `category_map` (gap 26): the loader reads the named file from `config/templates/maps/`, validates it against this template's fields and `_categories.yaml`, and sends only the scores as `category_fields` (`{<category code>: {<field key>: score}}`); `load_case_template()` checks every code and key again (an unknown one fails the load: `category_fields.dl_document: unknown field dl_nmber`) and stores the pairs in `case_template_category_fields`. The scores are part of the hashed config, so a score change is a new version; the review metadata (`generated_by`, `reviewed`, `unmapped_fields`) is not sent, so marking a map reviewed does not.

## Field attributes: `assist`, `draft` and `check` (D60, D63, D68)

All are optional, written on a field in the YAML and sent inside the field's JSON (so a change is a new template version; cases keep theirs). Design: `docs/17-phase2-intelligence.md`.

| Attribute | Values | Default | Loader rules |
|---|---|---|---|
| `assist` | `format` · `none` | `format` for `long_text`, `none` otherwise (the loader writes the default into the JSON) | `format` only on `long_text`: the field gets the **Format** button. **`draft` is no longer a value (D68):** the loader refuses `assist: draft` with "assist draft was removed (D68): the whole report is drafted; use draft: false to exclude a field". The former refusal of draft on conclusion keys (`NO_DRAFT_KEYS`, section `conclusion`) is dropped: conclusion fields are drafted from the recorded judgement. |
| `draft` | `false` | drafted | `false` leaves the field out of the AI draft's output (its value is still sent as read-only context). Proposed on identifiers filled from the insurer's mail (`insurer_claim_no`, `policy_no`, intake-sourced registration / chassis / engine numbers) and `investigation_points`. A field named in a `judgement` outcome's `sets` may not be `draft: false`. Stored as `case_template_fields.draft_enabled`. |
| `check` | `{kind, group?}` | none | `kind`: `date`, `datetime`, `amount`, `reg_no`, `chassis_no`, `engine_no`, `policy_no`, `claim_no`, `name`. `date` / `datetime` only on date, datetime or text fields. `group` (snake_case) joins fields that must agree; a field without a group is compared only with the intake extraction and OCR values for its own key. No other keys. |

Shipped annotations: every long_text field (73 in all) is `format` (the 48 `assist: draft` annotations of the first pass are removed by WP4b). `check` groups: `loss_date` (ICL `date_of_loss`; IGI `loss_datetime` + the three `loss_dt_*`), `intimation_date`, `vehicle_reg` (`vehicle_no`, `reg_number`), `chassis_no`, `engine_no`, `policy_no`, `claim_no`, `insured_name`, `driver_name`, `registration_date`. No template has amount fields yet.

## Template keys: `judgement` and `draft_prompt` (D68)

| Key | Shape | Loader rules |
|---|---|---|
| `judgement.outcomes` | 2–6 items `{key, label, sets?}` | `key` `^[a-z][a-z0-9_]{1,40}$`, unique; `label` 1–80 characters; `sets` maps field keys of this template to the value the outcome fixes, valid for the field's type (choice: one of `options`; multi_choice: list of options; boolean: `Yes` / `No`; text ≤ 4 000; long_text ≤ 20 000; date `yyyy-mm-dd`) or `null` (the field must be empty). Unknown keys anywhere are refused |
| `draft_prompt` | text, 1–8 000 characters | required when `judgement` is present, refused without it; plain instructions to the drafting model (what the insurer expects in each section, tone, wording of the conclusion per outcome); no placeholders, no case data |

Both are stored on the template version (`case_templates.judgement`, `case_templates.draft_prompt`) and are part of the hashed config, so a change is a new version. The office records a judgement per case (`record_case_judgement()`); the outcome's `sets` values are enforced on the AI draft by the server (rule 5: the outcome is the office's, the AI phrases it). Conclusion fields today: ICL `final_conclusion`, `investigation_status` (long_text), `repudiate_ground`; IGI OD / theft `conclusion`, `investigation_status` (choice: Recommended, Repudiate, Insurer discretion), `repudiate_ground`. For ICL's long_text `investigation_status`, `sets` holds the fixed sentence the insurer expects per outcome.

**Derived text shape.** For every long_text field the loader also writes `text_shape` and `text_markup` into the JSON, read from the template's report layout (not written in the YAML): `ordered_list` (`list` block, `ordered: true`), `bullet_list` (`list`, unordered), `lines` (`repeat` with `split: auto`), `sections` (`repeat` with `split: sections`), `merged_cell` (`{{field.x}}` in a `rowspan` cell), else `paragraphs`; when a field is used in several places the most specific shape wins. `text_markup` is true where the layout cell / paragraph has `markup: true`. Format and the draft use them so that the writers print the text correctly (docs/13 "Splitting"). Backward compatible: the database ignores keys it does not know, and an older version simply has none of these keys (readers treat missing `assist` as the default, missing `draft` as drafted, missing `text_shape` as `paragraphs`, missing `judgement` as no AI draft). Storing them needs columns on `case_template_fields` (`assist_mode`, `draft_enabled`, `check_kind`, `check_group`, `text_shape`, `text_markup`), on `case_templates` (`judgement`, `draft_prompt`) and `load_case_template()` to read the keys (migration `20261130000000_template_field_assist`).

## Category → field map

Field matches (which report fields a file is evidence for) came only from the vision LLM call (D35), so files labelled without it — insurer attachments labelled by file name, operator tags, office corrections — were never offered beside their fields or for tap-to-fill (docs/14 gap 26). Each template therefore carries a **map from evidence category to report fields with a score 0–1**, decided once per template version by comparing each category's meaning (code, name, description) with the template's fields (key, label, help, section), and kept in config for people to review:

```yaml
# config/templates/maps/icl-motor-od.yaml
generated_by: claude (semantic match, 2026-11-19)
reviewed: false                 # set true (and add who / when in a comment) after the office checks it
categories:
  dl_document:
    dl_number: 0.95             # how directly a file of this kind shows the field's value
    dl_classes: 0.9
    dl_rto: 0.9
    driver_name: 0.85
    dl_observation: 0.75
  policy_document: {policy_no: 0.95, policy_period: 0.95, policy_type: 0.9, …}
  reminder_letter: {}           # reviewed: evidence for no field of this template
unmapped_fields:                # reviewed: fields no file is evidence for (visit, enquiry, conclusion)
  - final_conclusion
```

- Every category is listed (`{}` for none) and every field is either mapped or in `unmapped_fields`, so a new category or field shows up as "not reviewed". `npm run maps:check -w services/intake` prints per template the pairs, the categories not in the map, the fields no category maps to and validation errors; it exits 1 on errors or unreviewed items (`--report` only on errors). Run it after changing fields or categories.
- Typically 0–6 fields per category; documents that carry a whole block of the report (RC, DL in the IndusInd template) map to all of its rows.
- How the map is applied to files (score = map score × label confidence, model `category_map`) is in `docs/10-processing-pipeline.md` "Field matches from the template map".
- The first maps of both templates were written by Claude as the semantic matcher (2026-11-19) and are **not reviewed yet**. The ICICI template has no chassis / engine number fields (docs/14 gap 23), so `chassis_engine_photo` only supports `make_model` there until those fields are added as a new template version.

## Checklist and investigation points

- The template's default checklist is copied onto each field task (`create_field_task(..., checklist_template_id)`), editable per case.
- The insurer's numbered points ("RCU trigger", "Red flag case") are stored in the intake field `investigation_points`; the workspace can turn selected points into extra checklist items for the operator.

## Adding an insurer

Full runbook, starter template, authoring prompt and the catalogue of insurers and case types: **`docs/18-new-case-type/`**. In short:

1. Collect 20–30 emails (incl. follow-ups) and 2–3 completed reports (M0).
2. Add missing categories to `_categories.yaml` (with file-name / text patterns seen in the samples).
3. Copy the closest template, adjust `intake_rules` against real subjects, then sections and fields against the report layout.
4. Load on the local stack; run the intake parser on the samples; fix until required fields fill without review.
5. Transcribe the insurer's sample report into `config/templates/layouts/<template>.yaml` (docs/13) and set `report_layout`.
