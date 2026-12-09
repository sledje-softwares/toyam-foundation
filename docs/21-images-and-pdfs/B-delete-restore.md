# B. Operator deletes a file they sent; the office restores it (D80)

Spec written before the UI was built (method: `~/.claude/skills/ui-design-method`). Data and rules: migration
`20261208200000_operator_file_delete.sql`, decision D80 in docs/07, pgTAP 60.

## What it is for

An operator sends the wrong photo (another case's car, a selfie, a blurred duplicate) and wants it gone from the
case. Until now the only fix was withdraw (D19), which works for 10 minutes. D80: an operator can delete **any file
they sent, at any time**. Nothing is erased: the file leaves the thread, the checklist, the evidence board and the
report for everyone, and the office can put it back.

## Field operator (phone, one hand, outdoors, often in sun and on a weak network)

**Moment.** They are looking at a file they just sent (or scrolled back to) and see it is wrong. One question:
"Can I take this out?" One action: Delete.

**Where Delete sits.** In the file's info panel (photo viewer, file sheet for PDF / audio / video), as the **last
row**, below comments and "Add comment", separated by a divider: a full-width text button with a trash icon,
"Delete this file", red text on the panel background (not a filled red button). Not in the viewer's top bar, not
next to Send / Add comment / Close, not on a long-press of the bubble: all of those are frequent actions or easy to
hit by accident with a thumb. Shown only on the operator's own sent files (not on office files, insurer files,
other operators' files, files still in the outbox, withdrawn files).

**Confirm** (the shared `Confirm` dialog; destructive button on the right):

> **Delete this photo?**
> It will be removed from the case for you and the office. The office keeps a copy and can put it back if needed.
> [Cancel] [Delete]

"photo" follows the file type (photo / video / voice note / document / file).

**After Delete.** The viewer / sheet closes, the file leaves the thread at once (also offline), a snackbar says
"Photo deleted · the office can restore it" (offline: "… · will sync when online"). The delete is queued like a
comment (`src/deletes`, own sqlite, `client_request_id`, retries with back-off; a refusal from the server — file not
found, withdrawn — is shown once and the file comes back).

**Deleted by me.** Per case, at the bottom of the Messages tab, a quiet row "Deleted by me · 2" (only when there is
at least one) that opens a list screen. Each row: 56 px thumbnail (or the file-type icon), type and sent time
("Photo · sent 5 Dec, 14:02"), "Deleted 8 Dec, 09:15", and "Waiting to sync" while queued. Tapping opens the
normal viewer **read-only**: no Delete, no comment box, a line "You deleted this file. Ask the office if it should
come back." There is no undelete on the phone; only the office restores. A restored file leaves the list and is back
in the thread on the next refresh.

**Outbox.** A file still in the outbox (not yet sent) is removed the existing way (Outbox → remove), not here.

## Office staff (desktop, Evidence tab of a case)

**Moment.** Reviewing a case's files, or after the staff-only thread note "Ramesh deleted a photo sent on 5 Dec
2026, 14:02 …". Question: "What did the operator take out, and should it stay out?" Action: Restore (rare).

**Where.** Below the evidence board, a collapsed section **"Deleted by operator · 2"** (`<details>`, closed by
default; not shown when there are none). Deleted files are never mixed into the board's groups, filters, missing
slots or counts.

Open, it lists one row per file: thumbnail (opens the shared lightbox / file view), file name and type, "Sent by
Ramesh Kumar · 5 Dec, 14:02", "Deleted by Ramesh Kumar · 8 Dec, 09:15", and a secondary button **Restore** (only
for staff who can edit the case: office owner, orchestrator, admin; read-only viewers see the list without the
button).

**Restore flow.** `useConfirm()`:

> **Restore this file?**
> It goes back into the thread, checklist and report for everyone, including the operator.
> Reason (optional) [__________]
> [Cancel] [Restore]

then a success toast "File restored" and the row moves back into the board (page refresh). Errors show as a toast
("Could not restore the file: …").

## Not in scope

- Operator undelete on the phone; bulk delete; deleting other people's files.
- Re-sending the exact same bytes after a delete: the server keeps one row per `(case, sha256)` (rule 6), so the
  re-send is a duplicate and the file stays deleted until the office restores it (open question in the D80 report).

## Status (2026-12-09)

Built on branch `worktree-agent-a685011ec636af4a2`. Tests pass (pgTAP 60, field, web, pipeline). **Not seen:** the web
section was not screenshotted (too little free memory for a dev server + Chrome) and the field UI has not run on a
phone.
