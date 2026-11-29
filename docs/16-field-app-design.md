# Field app design (2026-11-29)

Design brief for the field operator app (`apps/field`). It replaces the look of the screens, not their behaviour contracts (outbox, comments, checklist RPCs, D43 offline rules in docs/11 stay as they are).

## Who and where

- About ten field operators, mid-range Android phones, mostly outdoors: sunlight, one hand (the other holds a document or steadies the phone), sometimes gloves, often weak or no signal.
- They are sent to a place to collect specific evidence for a case (photos of the vehicle, odometer, chassis number, documents, statements) and to talk to the office when something is unclear.
- They open the app with two questions: "Which case next?" and "What do I still have to capture there?". Everything else is secondary.

## Principles

1. **Answer the screen's question first.** The top of every screen answers why the operator opened it. Order follows their decisions, not the data model.
2. **Say it once.** A fact appears once per screen. No line that does not change what the operator does next (no "Field work assigned to …" previews, no full insurer name in two lines, no repeated claim numbers).
3. **One strong element per area.** Each card or section has exactly one emphasised thing (the item left to shoot, the due date that is late, the primary button). The rest is quiet.
4. **Built for sunlight and one thumb.** Solid surfaces, firm borders instead of faint shadows, body text ≥ 16 sp with ≥ 7:1 contrast for primary text, touch targets ≥ 48 dp, the primary action in the bottom third of the screen.
5. **Network is a first-class state.** One plain line tells the operator whether everything has reached the office. Per-file ticks stay, but the operator never has to scan for them.
6. **Colour means something.** Blue = the action you can take. Green = done. Amber = needs you. Red = failed or late. Grey = information. The Toyam orange appears only on the sign-in screen as the brand.

## Visual system

Derived from the constraints above (not borrowed from the web app).

- **Surfaces:** screen `#EEF1F4`, cards `#FFFFFF` with a 1 dp border `#D3D9E0`, radius 14. No drop shadows (they vanish in sunlight); separation comes from the border and the grey screen.
- **Text:** primary `#101828`, secondary `#475467`, tertiary `#667085` (still ≥ 4.5:1 on white). Never lighter than tertiary for anything that must be read.
- **Accent:** action blue `#1D4ED8` (pressed `#1E40AF`, tint `#E8EEFC`). Status: done green `#067647` on `#E7F6EC`; needs-you amber `#93370D` on `#FEF0C7`; failed/late red `#B42318` on `#FDECEA`; info grey `#344054` on `#F2F4F7`. Brand orange `#E36C0A` (sign-in only).
- **Type (Roboto):** screen title 22/28 bold; card title 18/24 semibold; body 16/22; secondary 15/20; label (small caps feel) 13/16 semibold, letter-spacing 0.4, tertiary colour, uppercase; numbers that matter (counts, due) semibold and tabular.
- **Spacing:** 4 dp grid; screen gutter 16; card padding 16; 12 between cards; 24 between sections.
- **Controls:** primary button 52 dp tall, full width in its area, radius 12, white bold text on action blue; secondary button 48 dp, white with action-blue 1.5 dp border and blue text; quiet text button blue, 48 dp hit area. Status chips 28 dp tall, radius 8, label + colour (never colour alone).
- **Icons:** no icon library is installed. Use a small set of geometric icons drawn with Views (2 dp strokes, 20/24 dp boxes): back chevron, chevron-right, plus, camera, check, cross, more (⋮), upload arrow, clock, alert, wifi-off, document. One `Icon` component so a library can replace it later in one file.
- **Motion:** keep the existing toolkit (src/ui/motion.tsx); everything instant with reduce-motion.

## Screens

### Sign-in (brand moment)

```
            TOYAM                      (orange, bold, 40)
   INVESTIGATION AND VALUATION         (label style, letter-spaced)

  ┌─────────────────────────────────┐
  │  Field app                      │  card title
  │  Email                          │
  │  [ name@toyam…            ]     │  56 dp, filled #F2F4F7, focus = blue border
  │  Password                       │
  │  [ ••••••••          Show ]     │
  │  [        Sign in           ]   │  primary
  └─────────────────────────────────┘
   Forgot your password? Ask the office.
```

Keyboard Next → Go (existing). Errors inline under the field, in red with an alert icon.

### Case list — "Which case next?"

```
 Good morning, Feroz                    (·)  ← initials avatar → menu: Outbox, Sign out
 2 cases · 1 overdue · ✓ everything sent      ← all sent and online: said here, quietly (no card)
 ┌ status line (only when it needs you) ──┐
 │ ⬆ 3 waiting for signal              ›  │  amber, tap → Outbox; also "1 not sent" (red), "Sending 2 of 5",
 └────────────────────────────────────────┘  "No signal · showing what is saved on this phone"
 [ Open 2 | Completed 2 ]                 segmented control, equal halves, 48 dp, no clipping

 ┌────────────────────────────────────────┐
 │ INV-2026-000002          [Overdue 2 d] │  card title + one status chip
 │ Claim 3126349032 · IndusInd            │  secondary, one line (insurer: first word / short)
 │ Spot and garage inspection             │  task title, body
 │ ▓▓▓▓▓░░░  3 of 7  · 2 required left    │  progress bar + text (amber when required left)
 └────────────────────────────────────────┘
```

The card shows the case's **current task** (the latest open task the operator holds): its title, due chip and its own checklist progress (never items of two tasks added together).

Order: overdue first, then by due date. A blue dot + "New message" line only when the office wrote something unread. Pull to refresh; skeleton cards; empty state "No open cases. New work from the office shows up here."

### Case screen — "What do I still have to capture?"

```
 ←  INV-2026-000002                      ⋮
    Claim 3126349032
 ┌────────────────────────────────────────┐
 │ ‹          TASK 1 OF 2               › │  only when the operator holds several open tasks on the case
 │ Spot and garage inspection   Due 3 Dec │
 │ ▓▓▓▓▓░░░  3 of 7 · 2 required left     │  the only place counts appear
 │ Details ▾   (insurer, location, instructions — collapsed)
 └────────────────────────────────────────┘  scrolls away with the checklist
 [ Checklist | Messages • 1 ]              segmented control, pinned at the top while the list scrolls

 Checklist tab (items of the task on the card only):
 REQUIRED
 ┌────────────────────────────────────────┐
 │ ○  Odometer reading         [📷 Shoot] │  one ~64 dp row: 24 dp mark | text | small Shoot (40 dp, 48 dp hit)
 ├────────────────────────────────────────┤
 │ ◷  Chassis and engine no.   [📷 Shoot] │
 │    2 photos sent · checking            │  muted second line only when there is a capture state
 └────────────────────────────────────────┘
 OPTIONAL
 ┌────────────────────────────────────────┐
 │ ○  Photo with insured       [📷 Shoot] │
 └────────────────────────────────────────┘
 DONE
 ┌────────────────────────────────────────┐
 │ ✓  Vehicle — all four sides   [▣▣▣ +2] │  thumbnails of matched files
 └────────────────────────────────────────┘
 + Add item                                (D57, online only)

 bottom bar (thumb zone):
 [ 📷 Take photos ]   [ ✓ Mark task done ]   ← "Mark task done" becomes primary when nothing required is left
```

- "Shoot" sets the draft category to the item's `category_code` and opens the camera; the camera's Done queues the photos with that category (existing draft + camera flow). Items without a category open the camera with no category.
- Items tick when the server labels and matches the files (D41); between capture and tick show "2 photos sent · checking" in grey, so the operator knows it worked.
- The checklist belongs to a task. The card shows the current task (latest open task the operator holds); with several open tasks "Task 1 of 2" ‹ › switches the card, checklist, progress, Shoot / Take photos, Add item and Mark task done to that task. Required-ness is said once, by the REQUIRED / OPTIONAL section (no per-row chip, no counts on section labels or the tab).
- Messages tab: the current thread and composer. The task card shrinks to one line ("Spot and garage inspection · 3 of 7 · 2 required left ▾", tap to expand) so the thread gets the room. System events ("Field work assigned …") become a small centred grey line, not a paragraph. Own text messages: blue bubble, white text; office messages: white card with border and a small "Office" label. Messages with photos or files have no bubble: the thumbnails on their own (radius 12), then caption and the meta line ("5 files · 21:18 ✓✓", "Seen by the office") in secondary colour, on the right for own messages; ✓✓ seen in action blue. Category chips in the composer only appear when files are attached, as a compact wrapping row (not cut off at the edge).
- The status line from the case list appears under the header when anything is waiting.

### Outbox — "Has everything reached the office?"

Sections: **Needs you** (failed, with the reason and Retry), **Waiting for signal**, **Sending** (k of n), **Sent today** (collapsed). Rows: 48 dp thumbnail, item (category or "Message"), case ref, status chip. One "Retry all" at the top when anything failed.

### Share target, camera, viewer

- Share: "Send 3 files to…" + thumbnail strip, then the same case cards as the list as large radio rows; primary "Continue" in the bottom bar.
- Camera: keep the full-screen preview; bottom bar shows the item being shot ("Odometer reading") when opened from a checklist row, the photo counter and Done.
- Viewer: black background, top bar "2 of 5" with close, the AI description and comments in a bottom card.

## Verification

Done means: the APK is installed on the test phone and each screen above has been captured with `adb exec-out screencap`, checked against this document (no clipped text, one emphasis per area, contrast, tap sizes), fixed and re-captured. Checks (vitest, tsc, expo lint, expo export) must also pass.
