# Catalogue: insurers and case types

One row per template (insurer × claim type × variant). Update this file in the same commit that adds or changes a template. The hosted version numbers are in CLAUDE.md "Current status".

Status values: **live** (loaded on hosted, used for real cases), **draft** (loads, but not checked against a real sample), **planned** (samples asked for, no file yet).

## Templates

| Insurer (code) | Claim type / variant | Template file | Sections · fields | Checklist(s) | Map reviewed | Judgement + draft prompt | Status | Written from |
|---|---|---|---|---|---|---|---|---|
| ICICI Lombard (`ICL`) | motor / od | `icl-motor-od.yaml` | 11 · 74 (16 intake) | Motor OD — garage and spot visit | no | yes | live | real ICICI OD mails and report |
| IndusInd / Reliance (`IGI`) | motor / od | `igi-motor-od.yaml` | 15 · 97 (21 intake) | Motor OD — garage and spot visit | no | yes | live | real IndusInd OD mails and report |
| IndusInd / Reliance (`IGI`) | motor / theft | `igi-motor-theft.yaml` | 15 · 92 (20 intake) | Motor theft — spot and documents (default), Motor OD — garage and spot visit | no | yes | draft | derived from the OD template and the insurer's theft points; **no theft sample report yet** |

Every template has a layout (`layouts/<same name>.yaml`) and a map (`maps/<same name>.yaml`).

## Insurers

| Code | Insurer | Sender domains | How the subject picks the template | Note for the next template of this insurer |
|---|---|---|---|---|
| `ICL` | ICICI Lombard | `icicilombard.com` | `OD Investigation Case No - MOT… // <reg> // <insured>`. There is **no variant group**: the only template takes every matching subject | A second ICL case type needs its own subject pattern (e.g. "Theft Investigation Case No"), or a variant group added to both ICL patterns |
| `IGI` | IndusInd General (formerly Reliance General), RCU department | `indusindinsurance.com` | `<OD\|THEFT> \|\| <claim no> \|\| <insured> \|\| <vehicle class>`. The variant group picks `od` or `theft` | A new variant: add it to the `(OD\|THEFT)` group in **all** IGI templates, then add the template |

The firm works with about 10 insurers. The other eight have no template yet. Their mails go to review (`unmatched` until the insurer row exists, then `review`).

## Planned

Add a row when samples are asked for, so nothing is forgotten.

| Insurer | Claim type / variant | Samples received (mails · reports · instructions · checklist) | New categories likely | Open questions |
|---|---|---|---|---|
| — | — | — | — | — |

## Field keys shared across templates

Keep these keys and meanings the same in every template that has the value. The web app and the database read some of them by name. Cross-checks and copying between templates depend on the rest.

| Key | Type | Used by |
|---|---|---|
| `insurer_claim_no` | text | **required in every template**; copied to the case, unique per insurer (rule 6) |
| `policy_no` | text | copied to the case, case header, cross-check `policy_no` |
| `insured_name` | text | case header, cross-check `insured_name` |
| `date_of_loss` (date) or `loss_datetime` (datetime) | date / datetime | sets the case's incident date; cross-check `loss_date` |
| `investigation_points` | long_text | the insurer's numbered points; can become checklist items; `draft: false` |
| `vehicle_no`, `reg_number` | text | cross-check `vehicle_reg` |
| `chassis_no`, `engine_no` | text | cross-checks; `chassis_engine_photo` map |
| `driver_name` | text | cross-check `driver_name` |
| `conclusion` / `final_conclusion`, `investigation_status`, `repudiate_ground` | long_text / choice / text | conclusion fields fixed by `judgement.sets` |

For a new claim type, set up its own shared keys the first time and add them here. For example, health could use `patient_name`, `hospital_name`, `admission_date`, `discharge_date`, `diagnosis`, `claimed_amount` (currency), and death or personal accident could use `deceased_name`, `date_of_death`, `cause_of_death`.
