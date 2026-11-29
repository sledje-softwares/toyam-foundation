# Authoring prompt: a new template from sample files

Paste the prompt below into Claude Code in this repository. Fill in the four lines at the top first. Claude writes a **first draft** of the template, layout, map and `draft_prompt`. A person still checks each against the samples (runbook `README.md` in this folder, section 6).

The samples hold personal data. Keep them **outside the repository** (e.g. `~/toyam-samples/…`), and do not let anything from them reach git except anonymised fixtures (rule 7).

---

```text
Add a new case template to this repository.

Insurer:            <name> (short code <CODE>; new insurer: yes/no)
Claim type/variant: <claim_type> / <variant>
Samples folder:     <~/toyam-samples/<insurer>/<type>/>  (referral mails .eml, completed reports .docx/.pdf,
                    insurer instructions, the firm's field checklist; personal data, never copy into git)
Closest existing:   <config/templates/xxx.yaml>

Read first: CLAUDE.md, docs/18-new-case-type/README.md (the runbook; follow its order), docs/09-template-model.md,
docs/13-report-layouts.md, the closest existing template with its layout and map, and
config/templates/_categories.yaml. Then read every sample in the folder.

Produce, in this order, and stop after each step to report what you found:

1. Sample analysis (write it in your reply, not in a file):
   - subjects of all mails and the regex that matches them (with Re:/Fw: prefixes) without matching the mails of
     this insurer's other templates; which subject groups give which fields;
   - the label/value pairs in the mail tables, and which appear in EVERY mail (only those may be required);
   - the report's sections in order, each field with its label, type and whether it comes from the mail or the
     office; fixed wording; how long texts are printed (numbered list, bullets, one per line, statement blocks);
   - the outcome wording the insurer uses in conclusions, and the points the insurer asks the firm to check;
   - evidence kinds seen (attachment file names, photos, documents) mapped to existing category codes, and any
     kind that needs a NEW category (with a one-line visual description and file-name patterns from the samples).

2. config/templates/_categories.yaml: only the new categories, if any (never rename an existing code).

3. config/templates/<insurer>-<claim>-<variant>.yaml, from docs/18-new-case-type/starter-template.yaml and the
   closest template:
   - reuse the standard field keys where the value is the same (insurer_claim_no, policy_no, insured_name,
     date_of_loss or loss_datetime, vehicle_no, reg_number, chassis_no, engine_no, driver_name, investigation_points)
     and the keys of the closest template for shared sections;
   - required only on fields every sample mail has; check {kind, group} on facts that appear in several places;
     draft: false on mail identifiers and investigation_points; help text that matches how the layout prints;
   - section categories; checklists: [{name: <proposed checklist name>, default: true}];
   - judgement with the insurer's own outcome wording and sets that fix the conclusion fields;
   - draft_prompt in the five parts of the runbook (section 5.2): purpose, what to establish (from the insurer's
     points and the sample reports), section notes only for special shapes, conclusion, and the common rules block
     copied verbatim. No placeholders, no case data, no field lists, at most 8 000 characters.

4. config/templates/layouts/<same name>.yaml: a faithful copy of the sample report's layout per docs/13,
   starting from the closest existing layout; shared assets from layouts/assets/; no signatures.

5. config/templates/maps/<same name>.yaml: every category listed, every field mapped or in unmapped_fields,
   generated_by: claude (semantic match, <date>), reviewed: false.

6. Checklist proposal (in your reply, for the admin to enter in Admin → Checklists): name, claim type, items with
   an evidence category each and whether mandatory. Also add it to supabase/seed.sql beside the existing
   checklist inserts.

7. An anonymised fixture mail services/intake/test/fixtures/<code>-new-<variant>.eml (names, numbers, addresses
   replaced) shaped like the samples, and a case in services/intake/test/parser.test.ts expecting create_case with
   the required fields filled.

8. Run and fix until clean (Node with type stripping, see CLAUDE.md):
   npm run templates:json -w services/intake
   npm run maps:check -w services/intake        (only "not reviewed" may remain)
   npm run seed:templates -w services/intake
   npm test -w services/intake
   Also run every real sample mail through the parser locally (output not saved in the repo) and report which
   required fields failed to fill.

9. Add the template's row to docs/18-new-case-type/catalogue.md (status draft), the insurer's subject note, and
   any new shared field keys.

Do not load anything on hosted, do not change the claim_type enum, and do not create the insurer or checklist in
any database; list those as steps for me. End with: the files changed, the open questions for the firm (wording,
fields you guessed, outcomes), and what to compare when the office previews the first report.
```

---

## Prompt for the `draft_prompt` only

Use this when the template already exists and only its AI draft instructions need writing or improving.

```text
Write (or improve) the draft_prompt and judgement of config/templates/<t>.yaml.
Read: docs/18-new-case-type/README.md section 5, docs/17-phase2-intelligence.md sections C and "Prompts outline",
the template itself and its layout, the draft_prompt of config/templates/igi-motor-theft.yaml as a model, and these
samples (outside git, personal data, do not quote them): <paths to 2–3 completed reports and the insurer's
instructions>.
Rules: five parts in the runbook's order; the common rules block copied verbatim; the insurer's own outcome wording
in judgement.outcomes; sets must fix every conclusion field the outcome decides (choice values from the field's
options, null for "must be empty"), and no field in sets may be draft: false; no placeholders, no case data, no
field lists, at most 8 000 characters. Then run npm run templates:json -w services/intake and fix any error.
Show the old and new text side by side and explain each change in one line.
```
