# F. Task intention: "what to look for" (D84)

Spec for the UI and AI parts of D84 (user decision 2026-12-08). Data and rules: migration
`supabase/migrations/20261208600000_task_intention.sql`, pgTAP `64_task_intention.test.sql`, docs/07 D84.

## The idea in one line

Every field task says, in plain words, what the operator and the AI should look for. The checklist says *which*
photos; the intention says *why* and *what to notice*. The AI uses it as a **focus, not a limit**: it still labels,
describes and reads every file in full, and in addition says what the file shows about the intention.

## People and moments

| Who | Where / when | Question in their head | What they do |
|---|---|---|---|
| Office staff | `/tasks/new`, at a desk, just after reading the insurer's mail | "Why am I sending someone, and what must they bring back?" | Accept the pre-filled text from the checklist, change a phrase or two for this case (claim story, odd detail), assign. Seconds, not minutes. |
| Office staff | `/tasks/[id]`, later | "The insurer asked something new; the operator must also check X." | Edit the text on the open task; the operator is told. |
| Admin | `/admin/checklists/[id]` | "What does a typical garage-and-spot visit need to establish?" | Write the default once per checklist. |
| Operator | Field app, outdoors, phone in one hand, before shooting | "What am I really here to find out?" | Reads 2-3 lines at the top of the checklist tab; taps "More" for the rest. Offline. |
| Office staff | Evidence viewer / report panel, beside a photo | "Does this photo answer what we asked?" | Reads the verdict chip (Answers / Partly / Does not show / Not related) and the one-line note under the AI description. |
| Office staff | Report workspace, before Draft / approval | "Did the field work answer what we asked?" | Sees an amber advisory line per task whose files do not answer it yet (never blocks). |

## Screens

**`/tasks/new`** — field "What to look for" directly under Title (the reason for the visit comes before its
mechanics). 3 rows, grows to 6; counter only past 800 of 1000 characters. Pre-filled from the chosen checklist's
default; when the office changes the checklist and has not typed in the box, the text follows the checklist; once
typed, it stays and a small "Use the checklist's text" link appears. Empty is allowed. Hint: "Shown at the top of the
task to the operator, and used by the AI to judge each photo. Adjust it for this case."

**`/tasks/[id]`** — a "What to look for" section at the top of the left column: the text (pre-wrapped), "None
written." when empty. **Edit** (only when the task is open and the user manages it) opens the box in place with Save
/ Cancel; Save calls `set_task_intention`; toast "What to look for updated. The operator is notified."

**Admin checklist editor** — "Default: what to look for" textarea under the name, hint "Pre-fills each new task
with this checklist; the office adjusts it per task." Saved with the checklist (`p_default_intention`, '' clears).

**Field app, case screen, Checklist tab** — at the top, above the items: a quiet card "What to look for" with the
first 3 lines, "More" / "Less" toggle; cached with the task (D43) so it shows offline. Nothing when empty.

**File info (field) and evidence viewer (web)** — under the AI description: a chip with the verdict and the note
("Answers the task: Rear bumper pushed in, fits a rear-end hit."). Words, not icons: Answers / Partly answers /
Does not show it / Not related to the task. Operators see it too (user decision: part of the AI description).

## AI

- **Labeller `label-v6`**: the intention is a short delimited suffix of the user turn (`intentionInstruction()`),
  after the instruction and the OCR excerpt. The system prompt is unchanged, so its cache is shared by every file and
  files without an intention cost exactly what they did. Answer gains `intention_answered` (yes / partly / no /
  not_applicable) and `intention_note` (<= 500 characters). The escalation model gets the same suffix.
- **Draft** (`report-assist`, `assist-2026-12-08.1`): `# Field tasks` lines (task, status, intention, file count,
  verdict counts) and per file `intention_answered` / `intention_note`; redacted and escaped like all case text.
- **Gap checklist**: per task with an intention (not cancelled) — no file yet; files still waiting for the AI; or no
  file answers it (`yes`), with the notes of `partly` / `no` files. Rules only.

## Not done here

- Editing an intention does not relabel the task's files (cost); the verdicts then refer to the old wording.
- No intention for insurer mail files (no task) and no change to mail analysis (D77).
