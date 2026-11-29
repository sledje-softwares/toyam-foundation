# Office web: design review and brief (2026-11-29)

Method: `~/.claude/skills/ui-design-method` (person and setting → one question per screen → cut → hierarchy → verify on screenshots). Builds on the current look of branch `NM-UI-Refinements`; this brief changes structure and emphasis, not the visual language. Screenshots of the current state: `screenshots/web-review/` in the main checkout (local stack, case INV-2026-000008 with 33 files).

## Person and setting

- **Office staff:** desktop, all day, about 30 open cases each. Their work: read why the insurer referred the case, send field work, then write the report section by section from the photos and documents, and get it approved.
- **Orchestrator / admin:** same screens, plus oversight and approvals.
- They switch between cases many times a day, so recognition (insured name, claim no.) and "what is next" must be instant. Screens are wide; density is welcome when it is calm.

## Principles

1. Answer the screen's question first.
2. Say it once per screen (status, claim no., dates, task names).
3. One strong element per area; the primary action matches the case stage.
4. Group by meaning (evidence by category, report by section), not by arrival time.
5. Show exceptions, hide normal: show a confidence only when it is low, a source only when it matters.
6. Dates read as `dd Mmm yyyy` / `dd/mm/yyyy hh:mm` everywhere (no ISO strings).

## Menu (sidebar)

Question: "Where is my work waiting?"

- Keep search at the top. Items with a **count of things waiting for this user** (pill on the right): Cases (cases needing me), Reports (reports with required fields left or changes requested), Submissions (approved, not sent) for office; plus Approvals waiting for orchestrators. Counts come from data the pages already load; skip a count that would need a new query per page load beyond one small RPC/view call.
- One group label at most ("Work", then "Admin" for admin pages); Intake and Failed mail stay in Work for roles that see them.
- Account: a compact row (avatar, name, role in muted text, one menu button for My account / Sign out), not a card.
- Mobile drawer uses the same structure.

## Case page (header + overview + thread + history)

Question: "What state is this case in, and what do I do now?"

```
Cases › INV-2026-000008
INV-2026-000008  Test Insured 105 (sample)                [ primary action for the stage ]  ⋮
Claim 9900000105 · IndusInd · Motor · Due 5 Dec (in 5 d) · Owner Uma Office
●───●───●───◉ Office review ─── ○ ─── ○ ─── ○            (stepper: the only place the stage name appears)
[ Overview | Thread 7 | Evidence 33 | History ]
```

- Header shows the **insured name** next to the ref; facts on one muted line; remove "Template" and "Received" from the header (Received moves to Details). The status badge next to the title goes; the stepper carries the stage. Keep the "Due" badge only when due soon/overdue (amber/red).
- **Primary action depends on the stage** (same logic as the Next step card): Assigned → Assign field work; In the field → View task; Office review → Open the report; Awaiting approval → View report (orchestrator: Review and approve); Approved → Send to insurer. Secondary actions (Re-investigation, Assign another task, Reassign) move into the ⋮ menu.
- Overview, top to bottom: **Referral brief** card first ("Why it was referred" + "Red flags / points to address", the investigation's purpose), then Next step (title = what to do, not the stage name again), Field tasks, Details.
- Details: only template intake fields, grouped by section, **deduplicated** against the header (claim no., policy no., due, insured name appear once), dates formatted, empty values hidden behind "Show empty fields". Assignment card: drop for the owner viewing their own case (owner is in the header; history keeps the trail); keep for orchestrators as a compact line with Reassign.
- Thread: the task name appears once per task group (or as a small chip on the first message of a run), not on every message; attachments show as thumbnails (64 px) with the file name on hover, opening the viewer; composer unchanged.
- History: unchanged except formatted dates.

## Supporting photos (case Evidence tab + report "Files for section" panel + viewer)

Question: "Do we have the evidence we need, and which file shows what?"

- **Default grouping by category**, in the order of the case template's checklist / report sections. Group header: "Vehicle photo · 15". Categories the checklist requires with no file yet appear as an empty slot ("Odometer photo — none yet", amber) at the top.
- Compact tiles: thumbnail-first (about 6 per row at 1440 px), label as a small caption under the image only when the tile is in "All" view (inside a category group the label is the group). Per tile visible by default: image, file name (one line, truncated). On hover/focus: source icon + date, relevance toggle, open, download, change label. Confidence appears only below 70% as an amber "Check label" chip. "Not relevant" and unlabelled files collapse into groups at the end.
- **Near-duplicates:** files with the same file name stem across sources show as one tile with a "+2" stack indicator (no data model change; purely visual grouping by normalised name within a category).
- Filters: one row — From (All / Field / Insurer email / Shared), Show (Relevant / All / Not relevant), and a grid/list toggle; the sort pill goes (grouping defines order; within a group newest first).
- **Report panel ("Files for this section"):** same tile component, smaller (3 per row in the side panel), grouped by the section's categories; the panel header shows only the section name and a count; the per-file match % appears only when low. Relevance toggle and label change on hover. The panel scrolls on its own and stays sticky beside the form.
- **Viewer:** a lightbox with ← → between files of the current group, Esc to close, the AI description and comments beside the image, actions (relevant, label, download) in one bar.

## Report workspace

Question: "What's left to write, and where is the evidence for it?"

- Header: ref + insured name; one muted line (claim · insurer · due). Remove the template name and owner from it (owner is the user).
- **Approval card collapses to a slim bar** while required fields are empty ("5 required fields left · Go to first" … "Generate report" disabled with the reason); it expands into the full readiness/versions card once all required fields are filled or a version exists. Versions list stays inside it.
- Three columns stay (sections · form · files) at ≥ 1280 px; below that the files panel becomes a drawer. Section nav: unchanged structure, quieter (no "x/y filled" on sections that have no required fields left and are untouched).
- Form: provenance chips ("Entered", "From email") become a small icon/dot with a tooltip, shown only for values not typed by staff (e.g. From email, From OCR); keep the field hint line single and short.

## Reports list

Question: "Which report should I work on next?"

- Columns: Case (ref + insured name + claim no. small), Due (with overdue chip), Progress (required filled bar + "3/8"), Stage (chip, no wrap), Last change (relative). Hide Owner for office users (always themselves); hide Version unless a version exists (show "v1" inline with the stage instead).
- Default sort: overdue first, then due date.

## Out of scope

Dashboard (already reworked on this branch), sign-in, admin pages. No database migrations; new reads only through existing tables/views under RLS.

## Verification

After merge: run the branch locally against the seeded stack (`/dev photos` on INV-2026-000008), capture every screen above at 1440×900 and 390×844, review against `~/.claude/skills/ui-design-method/review-checklist.md`, fix, re-capture. Tests, typecheck, lint and build must pass.
