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
- **"Accept all empty" is per section** (in the section's draft line): accepted values go into the open form unsaved,
  and only the open section has a form; review section by section with Save & next.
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
