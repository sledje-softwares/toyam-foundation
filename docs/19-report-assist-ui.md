# 19 — Report workspace: text assist and AI draft (design brief, WP5)

Method: `~/.claude/skills/ui-design-method`. Contracts: `docs/17-phase2-intelligence.md` (Web UI, §A–C, Provenance). Visual
language: `docs/17-web-design-review.md` (slim readiness bar, three columns from 1280 px, files drawer below).

## Person and moment

An office employee finishing a report at a desk, many cases a day; sometimes on a phone (390 px) to check or accept
something. Field work is done; the photos and statements are in. They know what they think of the claim before they
write a word. What slows them down is turning rough notes (often Hinglish) into formal report prose, and filling 40
fields across 10 sections.

## One question per area

| Area | Question | One action |
|---|---|---|
| Judgement card (above the sections) | "Have I recorded my decision, and can the AI write it up?" | Record judgement → then **Draft report** |
| Draft progress (same card) | "Is it working?" | wait / Try again |
| Draft summary (same card) | "What did the AI propose and where?" | Go to the next suggestion |
| Suggestion under a field | "Is this sentence right compared with what is there?" | Accept / Reject |
| Photo plan (top of a photo section) | "Are these the photos for this section?" | Accept photos |
| Format (under a long text) | "Can this be report prose?" | Format → Replace |
| Formatter box (Alt+J) | "Turn this idea into prose before I know where it goes" | Format → Copy (the box never writes into a field, D70) |

## Cuts and choices

- **One place per decision.** The AI value is shown once, under its field, beside the value it would replace (diff for
  a change). The card only counts and navigates; it does not repeat the values.
- **No "Accept all empty"** (removed by D71, WP10): the finished draft pre-fills the empty boxes on the server, so the
  office reviews boxes instead of accepting them. Suggestions beside boxes with text are still accepted one by one.
- The outcome is never pre-selected from AI (rule 5). "Change" prefills the user's own previous choice.
- Hidden: everything for templates without `judgement`; Format and the box for read-only viewers and locked statuses;
  suggestions once the case is locked. "Same" suggestions are not shown (they change nothing).
- A failure from an earlier visit older than an hour is not shown (noise); a draft for an older judgement shows only
  "Judgement changed — draft again".
- Colour: amber = needs you ("No source — check", `[to be confirmed: …]`, Accept bar of a change), primary = the one
  action, everything else neutral.

## Wireframes

Desktop, no judgement yet, office review:

```
┌ Judgement ───────────────────────────────────────────────────────────────┐
│ What is the outcome? The AI draft states it; it never chooses it.         │
│ ○ Claim recommended     ○ Repudiation recommended   ○ Insurer discretion  │
│   Investigation status:   Investigation status: …     …                   │
│ Notes [ What did the investigation find, and why this outcome?          ] │
│                                            12 / 4 000  [Record judgement] │
│ ── [renderPreDraft slot: gap items] ──                                    │
│ Record your judgement first.                          [Draft report] (off)│
└──────────────────────────────────────────────────────────────────────────┘
```

Recorded → one line + Draft (strong element) → progress → summary:

```
│ Judgement  Repudiation recommended · Uma Office, 30/11/2026 14:05  Change · History (2)    [Draft report] │
│ “Driver's licence expired before the date of loss …” (two lines)                                          │
│ ◌ Drafting the report… 0:12   Queued ✓ · Writing · Checking            (usually under a minute)          │
│ AI draft 30/11/2026 14:07 · 28 to fill · 9 changes · 2 gaps   [Next suggestion]  Draft again             │
│ Check every sentence against the files before you save.  Sections: Claim 5 · Driver 3 · …                 │
│ ▸ 2 gaps · 1 field not drafted                                                                           │
```

Field with a suggestion (in the form):

```
Brief remarks of the accident *
[ textarea …                                                       ]
                                                   312 · [✦ Format]
┌ AI filled ──────────────────────── [E3 ▣ RC photo] [E17 ▣ Spot] ┐
│ The insured stated that the vehicle was parked …                 │
│ Note: time from the written statement                            │
│ [Accept] [Reject]                              No source — check │
└──────────────────────────────────────────────────────────────────┘
```

Format preview (inline under the field; same block on phones):

```
┌ Formatted · translated from Hindi · 1 ID number removed ─ Show original ┐
│ 1. The insured …                                                         │
│ [Replace] [Insert] [Discard]                                             │
└──────────────────────────────────────────────────────────────────────────┘
```

Formatter box: pill "Format text  Alt+J" bottom-right (desktop); 380 px panel docked bottom-right when open
(non-modal); at 390 px the button sits in the section heading row and the panel is a bottom sheet (≤ 70 % height).

States: loading (Formatting… / Cancel, textarea read-only), rate limited ("Limit reached — try again at 14:05"),
switched off (button disabled, reason in the title), errors as toasts, draft failed (plain reason + Try again), slow
(> 7 min: "Taking longer than expected — try again"), out of date (judgement changed), many suggestions (counts per
section, Next suggestion walks them).

## Slots for WP6

- `SectionEditor` / `ReportWorkspace` prop `renderFieldBadge?: (fieldKey: string) => ReactNode` — rendered in the
  field's footer line under the control (left).
- `ReportWorkspace` prop `renderPreDraft?: () => ReactNode` — rendered in the judgement card above the Draft button.
- Fill a field from outside (e.g. "Use this value"): `fillReportField(key, value)` from `components/reports/assist`
  (window event `report:fill-field`), handled by the open section's editor (unsaved, dirty).
- Function props cannot cross the server → client boundary: pass them from a client wrapper around `ReportWorkspace`.

## D71 review of pre-filled boxes (WP10)

**Moment.** The office employee clicked Draft report and kept working; a minute later most empty boxes hold AI text.
They open the report (now or the next morning) and need to see at a glance **which boxes are AI text they have not
checked**, check them quickly against the files, and add their own words (typed, dictated with the mic, or formatted
with the box's AI button).

| Area | Question | One action |
|---|---|---|
| Toast when the draft finishes | "What did it do?" | — ("Draft ready — 12 boxes filled, 3 suggestions beside your text.") |
| Box with AI text | "Is this sentence right?" | **Reviewed ✓** (or edit it: it becomes the office's text on save) |
| Section line (top of the open section) | "How much AI text is left here?" | **Mark all reviewed (n)**; quiet **Clear AI text…** |
| Section list / select | "Where is unreviewed AI text?" | open the section (amber count beside it) |
| Judgement card summary | "How much is left in the whole report?" | **Next to review** (Alt+N: boxes and suggestions together) |
| Readiness card | "Can I generate / send for approval?" | gap line "N AI boxes not reviewed · Open the first" |
| Generate / Request approval | "Am I sending unchecked AI text?" | warning prompt (Generate anyway / Review first); never a block |

Choices:

- **Marker under the box**, one amber strip: "✦ AI draft · not reviewed", the cited files as chips, **Reviewed** at
  the end. The box's border turns amber too, so a scroll down the section shows which boxes are unchecked. Amber =
  needs you (the colour rule of this brief); nothing else in the box changes colour.
- **Editing is reviewing.** As soon as the text in the box differs from the saved AI text, the strip turns into a
  quiet grey line "AI draft · edited — saved as your text when you save" and the Reviewed button goes; after Save the
  box is the office's text (D62) and the line goes. Typed and dictated text is never formatted (D70).
- **Suggestion hidden on a pre-filled box**: the box already holds that AI text, so editing it never shows the AI text
  back as a "change". Boxes with office text keep the suggestion with Replace / Keep mine.
- **Reviewed is optimistic** (`mark_fields_reviewed`); it does not change the values or their author, so the form
  is not reloaded. On error the marker comes back with a toast.
- **Refresh when the draft finishes**: the values reload in place (no conflict message). If the open section has
  unsaved typing the reload waits until it is saved or discarded (a reload would remount the form); the toast says so.
- **Stale pre-fills** (the judgement changed after the draft): unreviewed AI text stays. "Clear AI text…" in the
  section line empties the section's boxes that still hold unreviewed, unedited AI text through the normal save
  (compare-and-set) after a confirm, so Draft again can fill them; refused while the section has unsaved changes. The
  judgement card says how many boxes of the earlier draft are left and points to it.
- **Locked report**: read view shows the "AI draft · not reviewed" pill only (no actions).

```
Brief remarks of the accident *                                               ✦
┌──────────────────────────────────────────────────────────────────────────┐  ← amber border
│ The insured stated that the vehicle was parked …                          │
└──────────────────────────────────────────────────────────────────────────┘
🎤 EN                                                            312 · ✦ Format
┌ ✦ AI draft · not reviewed  [▣ E3 · RC photo] [▣ E17 · Spot]     [✓ Reviewed] ┐
└──────────────────────────────────────────────────────────────────────────────┘

Section top:
┌ ✦ 3 AI boxes not reviewed   Read each against the files…   Clear AI text…  [✓ Mark all reviewed (3)] ┐
```


Screens (local stack, stub provider, case INV-2026-000008, 2026-11-30): `screenshots/phase2-review/` (git-excluded) —
03 overview with gap line, 04 section markers, 05 after Reviewed, 06 editing (edited line), 07 after save, 09 Generate
warning, 10 Clear confirm, 11 Draft again confirm, 13 draft-ready toast, 14 refilled section, 15 mic button, 20–23 at
390 px.
