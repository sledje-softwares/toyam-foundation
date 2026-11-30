# 18 — Adding an insurer or a case type

How to add a new insurer, or a new kind of case for an insurer we already have, from the sample files to a template that runs on hosted. Read this before you touch `config/templates/`.

Files in this folder:

| File | Use |
|---|---|
| `README.md` | This runbook: decisions, steps, commands, the `draft_prompt` guide, done checklist, common errors |
| `starter-template.yaml` | A commented skeleton of a template. Copy it to `config/templates/<insurer>-<claim>-<variant>.yaml` |
| `authoring-prompt.md` | A prompt to paste into Claude Code, with the sample files, to produce the first draft of the template, layout, map and `draft_prompt` |
| `catalogue.md` | Every insurer and case type in the system: template files, checklists, status, how each insurer's subject picks the template, shared field keys. **Update it with every new template** |

Reference for every key: `docs/09-template-model.md` (template, map, attributes) and `docs/13-report-layouts.md` (layout). This runbook says **in what order** and **what to watch for**. It does not repeat the full key reference.

## 1. What a "case type" is

One **template** for each **insurer × claim type × variant** controls the whole case (rule 8, D20). Examples: `IGI · motor · od`, `IGI · motor · theft`, `ICL · motor · od`. A template is made of up to four files and two database records:

| Part | Where | Who writes it | What it controls |
|---|---|---|---|
| Insurer | `insurers` row, **Admin → Insurers** | admin in the web app | code, sender domains (mail matching), TAT, submission channel, report email |
| Evidence categories | `config/templates/_categories.yaml` (shared by all templates) | developer | labels for files, file-name rules, what the labeller looks for |
| Field checklist | `checklist_templates`, **Admin → Checklists** | admin in the web app | what the operator must capture; each item has a category |
| Template | `config/templates/<t>.yaml` | developer | intake rules, report sections and fields, judgement outcomes, `draft_prompt`, output options |
| Report layout | `config/templates/layouts/<t>.yaml` | developer | the exact look of the insurer's report (PDF and Word) |
| Category → field map | `config/templates/maps/<t>.yaml` | developer (Claude drafts it), office reviews | which report fields a file of each category is evidence for |

The template, layout and map are hashed together. Any change you load becomes a **new template version**. Cases keep the version they started with.

## 2. Decide what you are adding

| Situation | What to do |
|---|---|
| New insurer, claim type we already handle (e.g. a third insurer's motor OD) | New insurer row + new template copied from the closest existing one (`icl-motor-od` or `igi-motor-od`) |
| Insurer we have, new variant (e.g. IGI motor cashless) | New template with the same `insurer_code` and `claim_type` and a new `variant`. Make the subject patterns of the sibling templates tell the variants apart (section 4.3) |
| A new claim type: health, death, personal accident, property | `claim_type` is a database enum, fixed to `health`, `motor`, `death`, `personal_accident`, `property`, `other`. These already exist, so only the template is new. **Expect new categories and a new checklist**: a health claim has hospital records, not RC photos |
| A claim type that is not in the enum (e.g. marine, fire, liability) | Either use `property` / `other` with a clear `variant` (`fire`, `marine`), or add an enum value in **its own migration** first (conventions: a new enum value goes in a separate migration before anything uses it). Ask the user which. Do not change the enum without asking |
| Same insurer and type, changed report format | Edit the existing files and reload. That is a new version, not a new template (section 9) |

### Same case type, different companies

Two insurers' "motor OD" cases are **two templates**, never one shared template. Each insurer sends its own mail format, asks its own points, expects its own report layout and outcome wording. ICICI's OD report has 11 sections and IndusInd's has 15, with different conclusion fields. What they share, and should keep shared:

- **categories** (one list for all templates; an RC photo is `rc_document` for every insurer);
- **standard field keys** (`catalogue.md` "Field keys shared across templates"), so the case header, incident date, cross-checks and maps work the same way;
- **checklists**, when the field work is the same. One checklist can be linked from several templates (both OD templates use "Motor OD — garage and spot visit"). If an insurer needs extra items, make an insurer-specific checklist with the **same name**: it overrides the all-insurer one for that insurer (K7);
- **judgement keys** (`recommended`, `repudiate`, `discretion`) where the meaning is the same, while the labels and `sets` use each insurer's own wording;
- the **common rules block** of the `draft_prompt` (section 5.2). Parts 1–4 are per insurer.

What differs per insurer and must come from that insurer's samples: `intake_rules` (domains, subject, table labels), sections, field labels, layout, `judgement` wording, and `draft_prompt` parts 1–4. When you start from another insurer's template, rewrite all of these. Copying them unchanged gives a report in the wrong insurer's format.

## 3. Collect the samples first

You cannot write a template without seeing the real mails and reports. Ask the firm for:

1. **Mails:** 20–30 referral mails from this insurer for this case type, including follow-ups and reminders. Raw `.eml` exports are best (Q19). Gmail print-outs lose the HTML tables the parser reads.
2. **Reports:** 2–3 completed reports the firm sent for this case type, as `.docx` if possible (layout, fonts, fixed wording), plus the PDF.
3. **The insurer's instructions:** the points they ask the firm to check ("RCU trigger", "please ensure the following points"), the outcome wording they expect, and any portal or format rules.
4. **The firm's field checklist** for this case type: what the operator photographs and collects.

**Personal data (rule 7, Q18):** keep samples **outside the repository**, e.g. `~/toyam-samples/<insurer>/<type>/`. Test fixtures in git must be anonymised copies, with names, numbers and addresses replaced.

## 4. Steps

Do them in this order. Each step names its check.

### 4.1 Insurer (only for a new insurer)

**Admin → Insurers → New** in the web app (local stack first, hosted later):

- **Short code**: 2–10 capital letters or digits. It must equal the template's `insurer_code`. Pick it once and never change it: it appears in report file names and portal packs.
- **Sender domains**: every domain the referral mails come from (`indusindinsurance.com`). Mail from other domains is `unmatched`.
- **Turnaround**, **Channel** (email / portal), **Report email**.

Check: a test mail from that domain is no longer `ignored` (it goes to review until the template exists).

### 4.2 Evidence categories

Open `config/templates/_categories.yaml` and **reuse** what fits (25 categories today, all motor-oriented: vehicle, RC, DL, policy, claim form, statements, FIR, spot, CCTV, loan, and so on). Add a category only when files of that kind need their own place in the report or on the checklist. Hospital records for health claims, death certificates and post-mortem reports for death claims are typical new ones.

For a new category:

```yaml
- code: discharge_summary            # snake_case, permanent: never rename a code once loaded
  name: Discharge summary            # shown in the office and the field app; may be renamed later
  description: 'Hospital discharge summary or discharge card listing diagnosis, dates and treatment'
  default_evidence_type: document    # documents get OCR by default
  filename_patterns: ['discharge']   # case-insensitive regex, from real insurer attachment names
  text_patterns: ['discharge summary', 'date of discharge']
```

- `description` is what the **vision labeller** reads. Describe what the file looks like, in one line. All active categories go into the labeller prompt for every template, so a vague description can steal files from other categories.
- `filename_patterns` label insurer attachments for free, without the LLM. Take them from real file names in the samples. Identifier tokens (claim numbers, dates) are removed before matching (docs/10 "File-name rules").
- `ocr: true` on a photo category whose photos carry text the report needs (odometer, chassis number).
- After adding categories, add a few files of the new kind to the labeller ground truth and rerun the bake-off when you can (`services/labeller/README.md`).

Check: `npm run templates:json -w services/intake` loads the categories without errors.

### 4.3 Template YAML

Copy `docs/18-new-case-type/starter-template.yaml` (or the closest real template) to `config/templates/<insurer>-<claim>-<variant>.yaml`. Lower case, e.g. `bajaj-health-reimbursement.yaml`. Files starting with `_` are not loaded as templates.

**Intake rules: how a mail finds this template.** The parser takes the insurer from the sender domain. Then it tries that insurer's templates in turn and uses the first one whose `subject_pattern` matches. If the pattern captures a `variant` group, that value must equal the template's `variant`.

- If one insurer sends several case types, give the sibling templates **the same pattern with a variant group** (IGI: `(OD|THEFT)` in both `igi-motor-od` and `igi-motor-theft`). Each template then takes only its own variant. A subject whose variant has no template goes to review with a note.
- An insurer with exactly one template and no `subject_pattern` gets every mail. Do not rely on this once a second template exists.
- Allow `Re:` / `Fw:` prefixes: `'^(?:(?:re|fw|fwd):\s*)*…'`.
- `subject_groups` may fill fields straight from the subject (`insurer_claim_no`, `insured_name`, `vehicle_class`).
- `table_parser: label_value_two_column` reads the two-column "label | value" tables the insurers send. `investigation_points: {starts_after, until}` captures the numbered points to check.

**Sections and fields: the report, in order.** Follow the sample report's sections exactly. For each field:

- `key`: snake_case and **unique across the whole template**, not only within its section. The template **must** have `insurer_claim_no`.
- **Reuse the standard keys.** Code depends on them by name: `insurer_claim_no` and `policy_no` are copied to the case (with a uniqueness check), `insured_name` shows in the case header, `date_of_loss` (date) or `loss_datetime` (datetime) sets the case's incident date. Use these exact keys when the report has that value. For vehicles keep `vehicle_no`, `reg_number`, `chassis_no`, `engine_no`, `driver_name`. The cross-checks and maps of the existing templates use them, and copying from a sibling works best when the keys agree.
- `source: intake` + `extract: {labels: [...], within: ...}` for values the mail gives. `labels` are the exact label texts in the mail's table. Mark `required: true` only on what every mail really has: **a case is created without review only when all required intake fields are found** (rule 5, D26).
- `type`: `text`, `long_text`, `number`, `currency`, `date`, `datetime`, `choice` / `multi_choice` (with `options`), `boolean`.
- `check: {kind, group}` on facts that appear in several places and must agree (dates of loss, registration, chassis, engine, policy, claim number, names). Fields in the same `group` are compared with each other, with the mail and with OCR.
- `draft: false` on identifiers that come from the insurer's mail (`insurer_claim_no`, `policy_no`, intake registration / chassis / engine numbers) and on `investigation_points`. The AI draft must not rewrite them.
- `help`: say how the office should write a long text when the layout prints it in a special way (numbered list, one per line, `---` between statements). The help text and the layout must agree.
- `categories` on a section: the evidence categories whose photos appear beside that section in the workspace and in the report.

**Checklist link:** `checklists: [{name: <exact name>, default: true}]`. The name must match a checklist that exists **and is in use** (4.6). The loader skips a missing name without an error, so check that it is linked.

**Output:** `requires_approval`, `output_formats`, `default_output_format`, `report_email` (reply on thread, subject, attachment name).

### 4.4 Report layout

Copy the sample report into `config/templates/layouts/<t>.yaml` (format: docs/13). Start from the closest existing layout. `services/intake/test/fixtures/report/example-layout.yaml` uses every block type.

- Copy the fixed wording, fonts, colours, table shapes and order exactly. Put a `{{field.<key>}}` placeholder wherever a case value goes.
- Choose the block by how the value prints. The loader derives each long text field's **text shape** from it, and Format and the AI draft write to that shape: `list` with `ordered: true` (numbered findings), `list` unordered (bullets), `repeat` with `split: auto` (one per line), `repeat` with `split: sections` (statements separated by `---`), a `rowspan` cell (short lines), otherwise paragraphs. Set `markup: true` only where the insurer's report uses bold inside text.
- A `photos` block per section that prints photos.
- Letterhead, logo and seal live in `layouts/assets/` and are shared. Signatures stay out of git (`{runtime: true}`).
- Set `report_layout: layouts/<t>.yaml` in the template.

Check: the dry run prints `report layout` and no `report_layout $…` errors. Then generate a **Preview** on the local stack and lay it beside the sample PDF.

### 4.5 Category → field map

Create `config/templates/maps/<t>.yaml` and set `category_map: maps/<t>.yaml`. List **every** category (`{}` = evidence for no field of this template). Every field is either mapped or listed in `unmapped_fields`. Scores run from 0 to 1 and say how directly a file of that kind shows the field's value (docs/09 "Category → field map"). Claude drafts it (`authoring-prompt.md`) with `reviewed: false`. The office sets `reviewed: true` after checking it.

Check: `npm run maps:check -w services/intake`. It prints the template's pairs and any unmapped categories or fields.

### 4.6 Field checklist

**Admin → Checklists → New** in the web app. Use the same **name** as in the template's `checklists:`, set its claim type (and the insurer if it is insurer-specific), give **every item an evidence category** (items tick themselves when a labelled file of that category arrives, D41), then **Put in use**. For local dev, add the same checklist to `supabase/seed.sql`, next to the existing checklist inserts.

Check: after loading, the template shows the checklist linked (`case_template_checklists`), and `/tasks/new` for a case of this type offers its items.

### 4.7 Judgement and `draft_prompt`

Required for the AI draft of the whole report (D68). Without `judgement` the template works, but has no **Draft report** button. Section 5 explains how to write both.

### 4.8 Validate, test, load

```bash
# Node with type stripping (the system /usr/bin/node lacks it; see CLAUDE.md)
npm run templates:json -w services/intake       # dry run: validates every template, layout, map, judgement
npm run maps:check -w services/intake
npm run seed:templates -w services/intake       # regenerate the template blocks of supabase/seed.sql
npm test -w services/intake                     # parser, layouts, template attributes
```

1. **Intake:** add an **anonymised** fixture mail `services/intake/test/fixtures/<insurer>-new-<variant>.eml` and a case in `parser.test.ts` that expects `create_case` with the required fields filled. Run the real sample mails through the parser locally (outside git), or post them to the local `intake` function (`services/intake/README.md`). Fix the patterns and labels until every required field fills without review.
2. **Local stack:** `npx -y supabase@3.1.0 db reset` (the seed loads the templates), create a case of this type (`/cases/new` or by posting the fixture), assign a task, upload a few files, fill the report, record a judgement, Draft (stub provider), **Preview**, and compare with the sample report.
3. **Hosted (ask the user first):** create the insurer and checklist in the hosted admin, then `SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npm run templates:load -w services/intake -- config/templates/<t>.yaml`. Loading the same config again changes nothing. A changed config becomes the new active version.

## 5. Writing the judgement and the `draft_prompt`

The AI draft fills every draftable field in one call. It writes from the case files, the field values and the **judgement the office recorded**. The server builds most of the prompt itself (`_shared/assist/prompts.ts`): the system rules, the case data, and an output schema generated from the template's fields. The `draft_prompt` is the only case-type-specific part. It tells the model **what this insurer expects from this kind of report**.

### 5.1 Judgement outcomes

```yaml
judgement:
  outcomes:
    - {key: recommended, label: Claim recommended, sets: {investigation_status: Recommended, repudiate_ground: null}}
    - {key: repudiate, label: Repudiation recommended, sets: {investigation_status: Repudiate}}
    - {key: discretion, label: Left to insurer discretion, sets: {investigation_status: Insurer discretion, repudiate_ground: null}}
```

- 2–6 outcomes. Use the **insurer's own outcome wording**, taken from the sample reports.
- `sets` fixes the conclusion fields for each outcome. The server rejects a draft that writes anything else (rule 5: the office decides, the AI only phrases). `null` means the field must stay empty (no repudiation ground on a recommended claim). A `choice` value must be one of the field's `options`. A long text field may get the exact sentence the insurer expects (ICL `investigation_status`).
- A field named in `sets` must not be `draft: false`.
- Keep the keys stable (`recommended`, `repudiate`, `discretion`) across templates where the meaning is the same.

### 5.2 `draft_prompt` structure

Plain instructions, 1–8 000 characters, **no placeholders and no case data**. It is cached per template version, so it must be identical for every case. Write it in five parts, in this order:

1. **What the report is for** (2–3 sentences): insurer, department, case type, and the question the investigation must answer ("whether the vehicle was stolen as claimed…", "whether the hospitalisation was genuine and the treatment matches the diagnosis…").
2. **What to establish**: the points this insurer wants checked, as one flowing list. Take them from the insurer's instructions and the sample reports. This is the most valuable part, because it is what the model cannot know.
3. **Section notes**: only for sections with a special shape or expectation ("Observations: a numbered list, one finding each, covering every trigger point in order"; "Written statements: one block per person, in the person's own account, name and relation first"). Do not list every field: the schema already carries them.
4. **Conclusion**: how the conclusion paragraph should read and which fields the outcome fixes ("The Investigation Status choice and the Repudiate ground are fixed by the recorded outcome; do not rephrase them").
5. **The common rules**: copy this block **as it is**. Every template uses it:

```text
Tone: formal English, factual, third person, past tense for what was done and found. Write dates as dd/mm/yyyy.
Judgement: the office has recorded an outcome and notes. They are the human decision. The conclusion text must
follow them and never contradict or soften them; where the notes give reasons, restate them in plain words.
Evidence: state only what the supplied evidence, field values and statements support, and cite it through the refs
given. Do not invent facts, names, amounts, dates or places. When something needed is not available, write
"Not available" (or leave the field empty) rather than guess.
Personal data: never copy Aadhaar, driving licence, PAN or other ID numbers into prose; refer to the document by name.
Do not draft fields excluded from the draft; use them only as read-only context.
```

Do **not** put in the `draft_prompt`:

- field keys, types or options (the schema has them), case values, names or sample text from a real case (rule 7);
- instructions that contradict the server rules (citing evidence, keeping quotes verbatim, ID-number removal) or the judgement;
- formatting the layout already handles (list markers, bold where `markup` is off);
- `{{…}}` placeholders (they are not filled).

Real examples: `config/templates/icl-motor-od.yaml`, `igi-motor-od.yaml`, `igi-motor-theft.yaml`. `authoring-prompt.md` drafts the `draft_prompt` together with the template.

### 5.3 Check the draft

With the local stub provider you can check the flow, not the wording. Once the provider is approved (Q22), draft 2–3 synthetic cases of the new type (no real data) and read every field: no invented facts, the conclusion follows the judgement, shapes print correctly in Preview. Change the `draft_prompt`, reload (a new version), and draft again.

## 6. Done checklist

- [ ] Insurer row (code = `insurer_code`, sender domains, TAT, channel, report email), local and hosted
- [ ] New categories added with description and file-name patterns. No existing `code` renamed
- [ ] Template: sections and fields match the sample report. Standard keys reused. `insurer_claim_no` present. Only fields every mail really has are required
- [ ] Subject pattern matches every sample subject and takes no sibling template's mails
- [ ] Anonymised fixture mail + parser test give `create_case` with all required fields
- [ ] Layout: Preview matches the sample report side by side (fonts, tables, fixed wording, photos, letterhead)
- [ ] Map: `maps:check` clean apart from `reviewed: false`. Office review requested
- [ ] Checklist created in the admin UI, every item has a category, in use, linked to the template. Also in `seed.sql`
- [ ] `judgement` with the insurer's outcome wording. `draft_prompt` in the five parts, with the common rules copied as they are
- [ ] `templates:json`, `maps:check`, `seed:check`, `npm test -w services/intake` pass
- [ ] Walked through on the local stack: case → task → files → report → judgement → draft → preview
- [ ] Loaded on hosted (with the user's approval). The active version is noted in CLAUDE.md
- [ ] Samples with personal data kept outside git
- [ ] `catalogue.md` row added or updated (and the insurer's subject note, and any new shared keys)

## 7. Common loader errors

| Message | Cause |
|---|---|
| `template needs an insurer_claim_no field` | Every template must have this key (case uniqueness, rule 6) |
| `duplicate field key x` | Keys must be unique across the whole template, not only within a section |
| `unknown category x in <section>` | The code is not in `_categories.yaml` (spelling, or not added yet) |
| `bad subject_pattern` / `bad regex in x` | Invalid regex. Test it on the sample subjects |
| `assist draft was removed (D68)…` | An old annotation. Delete `assist: draft`, and use `draft: false` to exclude a field |
| `report_layout $.body[3].rows[2]…: …` | A layout row does not cover the table's columns, or names an unknown field or section |
| `category_fields.x: unknown field y` | The map names a field the template does not have |
| Load fails with an unknown insurer | Create the insurer (4.1) first, with the same code |
| Template loads but no checklist is offered | The `checklists:` name does not match a checklist that is in use |
| Mails for the new type land on a sibling template | The sibling's pattern also matches. Add a `variant` group to both |

## 8. Changing a template later

Edit the YAML, layout or map and reload. That makes a new version: open cases stay on theirs, and only new cases use the change (rule 8). Never edit loaded `case_template*` rows by hand. Never rename a field key that cases already hold values for: add a new field instead and keep the old one until no open case uses it. Setting `reviewed: true` on a map is not a new version, because the review metadata is not hashed.
