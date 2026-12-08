# C. Insurer files shared with the operator; field "Case info" sheet (D81)

Spec written before the build (method: `~/.claude/skills/ui-design-method`). Decision D81 in docs/07.

## Who, where, what question

| Person | Moment | One question | One action |
|---|---|---|---|
| Office employee at `/tasks/new` | Desk, assigning a visit; the insurer's mail came with a claim form, RC, DL, a few photos | "Which of the insurer's files will the operator need on site?" | Tick 0–5 files, assign |
| Office employee at `/tasks/[id]` | Operator calls: "I don't have the RC" | "What does the operator have from the insurer?" | Share one more / stop sharing one |
| Field operator, case open on the phone | Outdoors, one hand, at a garage or spot | "What is this case, and what did the insurer send?" | Open the RC / the photos to compare |

## Office: `/tasks/new`

- A collapsed section **"Files from the insurer (n)"** below the checklist (a `<details>`; collapsed by default so the
  form is not longer for the usual case; the summary says "none chosen" / "2 chosen").
- Inside, one row per shareable file (images and PDFs of insurer mails linked to the case): **checkbox (unticked)**,
  64 px thumbnail (PDF tag for PDFs), **file name**, **AI category** (the file's active label), size, and the mail it
  came with (subject, date) as quiet text. The decision needs: what the file is (thumbnail + category), and whether it is
  heavy for a phone (size). Description is not shown in the row (too long); the thumbnail opens the file in a new tab.
- Files that cannot go to the phone (Word, HTML…) are not listed; one quiet line says "2 other files (Word, HTML) stay with
  the office."
- No files: the section is not shown at all.
- After "Assign", the task is created first, then the files are shared. If sharing fails, the task stands and the toast
  says "Task assigned. The insurer files could not be shared: share them on the task page" with a link.

## Office: `/tasks/[id]`

- Section **"Files from the insurer"** (own component, below Summary): the files shared now, each with thumbnail, name,
  category, "shared 3 Dec by A. Kumar" and a **Stop sharing** button (confirm: "The operator no longer sees it.").
- "Share more files…" opens the same checkbox list with the not-shared files and a **Share** button.
- History: unshared files stay listed quietly under "Stopped sharing" with who / when (append-only rows).
- Shown to staff who manage the task (D44). Sharing only while the task is open; stopping is always possible.

## Field: Case info sheet

- **Entry:** tap the case title in the header (case ref + claim line) on the case screen; the title gets a small chevron
  and the accessibility hint "Opens case info". The ⋮ menu also lists "Case info" (discoverable for those who never tap
  titles), with "· 3 files from the insurer" when there are any.
- **Sheet (BottomSheet, scrolls, ~85 % height):**
  1. Case essentials, as the operator may already see them (no widening): insurer, claim no., policy no., incident date,
     insured / other parties (name, phone as tap-to-call, address), the intake values the template marks as intake
     fields (vehicle no., place of loss…), suspicion summary.
  2. **Your tasks:** title, status, due, location, instructions / reason (as the task card).
  3. **Files from the insurer (n):** a 3-column grid of thumbnails (PDF tile with icon + name for PDFs); under each,
     the AI category. Tap an image → the existing full-screen Viewer (with the info sheet: AI description, categories,
     details); tap a PDF → opened in the system viewer through an evidence-view link. None shared: the section is not shown.
- Offline: essentials and the file list come from the case cache; images open from the phone's file store if fetched
  before, else "Needs a connection". PDFs need a connection.
- Shared files are not thread messages, never tick the checklist, cannot be deleted or commented by the operator.

## Visibility rule (decided, D81)

Shares belong to the task. Reassigned → the new operator sees them, the previous one loses them at once. Cancelled →
hidden. Completed → still visible (read-only reference). Unshared → hidden from then on.
