# UX foundation (keyboard, motion, prompts, dates, mobile)

Shared behaviour for the office web app. Everything is exported from `@/components/ui` (pure logic from `@/lib/*`).
`<UxProvider>` is mounted once in `app/(app)/layout.tsx`; it provides `useConfirm`, the Enter-nav listener, the global
shortcuts and the `?` overlay. Nothing here needs an npm dependency.

Contents: [Motion](#motion) · [Toasts and flash](#toasts-and-flash) · [Prompts](#prompts-useconfirm-modaldialog-confirmdialog) ·
[Unsaved changes](#unsaved-changes) · [Validation and error summary](#form-validation-and-error-summary) ·
[Enter-nav](#enter-nav) · [Lists and tables](#arrow-keys-in-lists-and-tables) · [Shortcuts](#shortcuts) ·
[Dates](#dates-ddmmyyyy) · [Loading and errors](#loading-skeletons-and-error-boundaries) ·
[StickyActions](#stickyactions) · [Mobile](#mobile) · [Checklist for new pages](#checklist-for-new-pages)

The live demo of each piece is `/dev/ui` (development builds, admin).

---

## Motion

Tokens (`app/globals.css`, `:root`): `--motion-fast` 120 ms, `--motion-base` 180 ms, `--motion-slow` 260 ms,
`--ease-out` (entering), `--ease-in` (leaving), `--ease-in-out`, plus `--safe-bottom` (= `env(safe-area-inset-bottom)`).

Utilities:

| Class | Use |
| --- | --- |
| `animate-fade-in`, `animate-slide-up`, `animate-scale-in` | One-off entrance of an element (panel, inline alert, popover). |
| `animate-toast-in`, `animate-toast-out` | Used by the Toaster. |
| `skeleton` | Shimmering placeholder block (`<Skeleton className="h-4 w-40" />`). |
| `collapsible` + `data-open="true\|false"` | Expand / collapse without measuring: `<div className="collapsible" data-open={open}><div>…</div></div>` (one child). |
| `details-animated` | On a `<details>`: content slides in when opened. |

- Every native `<dialog>` fades and scales in and out (CSS `@starting-style` + `allow-discrete`), backdrop too; below
  `sm` dialogs are bottom sheets that slide up. Add `data-dialog="center"` to keep a centred box on phones.
- Route changes: `app/(app)/template.tsx` and `template.tsx` in `cases`, `tasks`, `reports`, `intake`, `admin`,
  `submissions` wrap the page in `<RouteTransition>` (React `<ViewTransition enter/exit="page-fade">`). Only
  navigations animate, not server-action refreshes or filter changes. To animate a new section, add the same
  4-line `template.tsx`. A shared-element morph: `<ViewTransition name="case-INV-1" share="auto" default="none">`
  on both pages (see `node_modules/next/dist/docs/01-app/02-guides/view-transitions.md`).
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` at the end of `globals.css` zeroes every animation
  and transition, the shimmer and view transitions. Do not add motion with inline JS timing; use these classes or
  `transition-* duration-[var(--motion-base)]` so the rule covers it.

## Toasts and flash

```ts
import { toast, dismissToast } from "@/components/ui";
toast("Saved.");                                   // success (old form, still works)
toast("Could not save. Try again.", "error");      // success | info | warning | error
toast({ message: "Task assigned.", action: { label: "View task", href: `/tasks/${id}` } });
toast({ kind: "info", message: "Comment deleted.", undo: { onUndo: () => restore(id) } });  // "Undo" button
toast({ kind: "warning", title: "Partly saved", message: "2 fields were changed by someone else.", duration: 0 });
```

- Auto-dismiss: success / info 5 s, warning 8 s, error stays (`duration: 0` = stays, any ms otherwise). The timer pauses
  while the toast is hovered or has focus; Esc on a focused toast closes it. At most 4 at once.
- `aria-live="polite"` region; error toasts are `role="alert"`. Toasts sit above the phone safe area and above an
  open `StickyActions` bar.
- Server actions: `await setFlash(message, kind?, { action? })` from `@/lib/flash-server` before `redirect()`:

  ```ts
  await setFlash("Task assigned.", "success", { action: { label: "View task", href: `/tasks/${taskId}` } });
  redirect(`/cases/${ref}`);
  ```

  `href` must be a same-origin path (`/…`); anything else is dropped (the cookie is browser-writable). Kinds:
  `success | info | warning | error`.

## Prompts: `useConfirm`, `ModalDialog`, `ConfirmDialog`

```tsx
const confirm = useConfirm();
if (!(await confirm({ title: "Cancel this task?", body: "The operator is told.", confirmLabel: "Cancel task", tone: "danger" }))) return;

// With a required reason (resolves to the trimmed text, or null when cancelled):
const reason = await confirm({
  title: "Reassign case?",
  confirmLabel: "Reassign",
  reason: { label: "Reason", hint: "Kept in the case history.", minLength: 3, maxLength: 500 },
});
if (reason === null) return;
```

- `tone`: `default` (primary button, OK focused), `warning`, `danger` (red button, **Cancel** focused first).
- Ctrl/Cmd+Enter in the reason box confirms. Calls queue if several arrive at once. Without the provider it falls
  back to `window.confirm` / `window.prompt`.
- `ModalDialog` is the controlled primitive (`open`, `onClose`, `title`, `description`, `footer`, `size`, `initialFocus`,
  `center`, `closeOnBackdrop`): native `<dialog>`, focus trapped, Esc and backdrop click close, focus returns to the
  opener. Use it for any custom dialog instead of a raw `<dialog>`. `size="xl"` is viewer-wide; `bare` lets the children
  draw the whole box (own header, no padding; `title` stays the accessible name), with `className` / `onKeyDown` on the
  `<dialog>`. Example: the evidence viewer (`components/evidence/evidence-viewer.tsx`: `EvidenceViewer` + `useViewerList`,
  opened from `EvidenceCard` in `components/evidence/evidence-card.tsx`; pure helpers in `@/lib/evidence-item`).
- `ConfirmDialog` (trigger button + dialog posting a server action with the fields in `children`) is unchanged for
  callers. It now sits on `ModalDialog`, accepts `tone="warning"`, and its form has Enter-nav.

## Unsaved changes

```tsx
const [dirty, setDirty] = useState(false);
const { confirmLeave } = useUnsavedChangesGuard(dirty, { title: "Discard changes to this section?" });
<form onChange={() => setDirty(true)} …>
<Button onClick={async () => { if (await confirmLeave()) router.push(back); }}>Cancel</Button>
```

- While `dirty`: reload / tab close shows the browser's prompt; in-app link clicks and Back / Forward show the in-app
  dialog ("Discard changes" / "Keep editing"). Back / Forward use the Navigation API (Chromium, Safari 26.2+,
  Firefox 147+); older browsers only get the reload / close prompt for Back.
- Several guards on one page share one prompt. `data-unsaved-guard-ignore` on a link (or ancestor) lets it pass.
- Set dirty back to false after a successful save (the guard releases at once).
- The older copies `components/reports/unsaved-guard.ts` and `app/(app)/admin/checklists/unsaved-guard.tsx` now
  re-export this hook.

## Form validation and error summary

```tsx
// Destructure the result: reading v.errors off the whole object trips the react-hooks/refs lint (it holds a ref).
const { errors, summary, summaryRef, formProps } = useFormValidation({
  rules: { title: (s) => (s.trim().length >= 3 ? null : "Enter at least 3 characters.") },
});
<form {...formProps} action={formAction} data-enter-nav>
  <ErrorSummary ref={summaryRef} errors={summary} />
  <FormField label="Title" required error={errors.title ?? state.fieldErrors.title}>
    {(p) => <TextInput {...p} name="title" required />}
  </FormField>
```

- A field is validated on blur (once it has a value or was already flagged) and every field on submit. A failed
  submit is cancelled (the server action does not run), the summary (danger alert listing "Label: message" links)
  appears and takes focus, and invalid controls get `aria-invalid`. Clicking a link focuses and scrolls to the field.
- Fields without a rule use the browser's constraint validation: `required`, `minLength`, `pattern`, `type="email"`,
  and the date fields' own format check. Rules are keyed by the control's `name` (DateField: its hidden `name`).
- Also returned: `validateAll()` (run the checks yourself, e.g. before a `requestSubmit` from a dialog) and
  `clear(key?)`. `formProps` = `{ ref, onSubmit, onBlur, noValidate }`; if the form needs its own `onSubmit`,
  call `formProps.onSubmit(e)` first and stop when `e.defaultPrevented`.
- `data-validate-skip` on a control or wrapper excludes it. Server errors still go to `FormField error`;
  `serverErrorSummary(fieldErrors, { key: { id, label } })` turns them into summary items.
- `formProps` sets `noValidate` (no browser bubbles) — keep it.

## Enter-nav

Opt in per form with the attribute: `<form data-enter-nav …>`. Handled by a document listener in `UxProvider`.

| Key | In | Does |
| --- | --- | --- |
| Enter | single-line input, select, checkbox, radio | focus the next field in DOM order (skips hidden, disabled, read-only, `tabIndex=-1`, non-submit buttons; a radio group is one stop; selects the text of the next input). On the **last** field: `form.requestSubmit()` |
| Ctrl/Cmd+Enter | anywhere in the form, textareas too | submit |
| Enter | textarea | new line (unchanged) |
| Shift+Enter, Alt+Enter | any | untouched |

- A widget that uses Enter itself (combobox, popover list) must `preventDefault()` its keydown or keep
  `aria-expanded="true"` on its input while open; Enter-nav then leaves it alone. DateField's calendar does this.
- `data-enter-nav-skip` on a control or wrapper removes it from the order (e.g. an inline "add row" input).
- `data-enter-submit` on one submit button makes Enter on the last field and Ctrl/Cmd+Enter submit with that button
  as the submitter (default: the first submit button). The report section editor marks "Save & next".
- A disabled submit button (pending save) blocks the Enter submit, so double submits do not happen.
- For a form outside `UxProvider` (none today) call `enterNavKeyDown(e)` from its `onKeyDown`.

## Arrow keys in lists and tables

- `DataTable` rows: the first-column link of each row is one tab stop for the whole table; ↑/↓ move between rows,
  Home / End jump, Enter opens the row (native link). The focused row is highlighted. Phone cards behave the same,
  and the whole card is the tap target (other links / buttons in a card stay clickable above it).
- Reuse for any list:

  ```tsx
  const { ref, onKeyDown } = useRovingFocus<HTMLUListElement>({ orientation: "vertical", loop: false });
  <ul ref={ref} onKeyDown={onKeyDown}>{sections.map((s) => <li key={s.id} data-roving-item><a data-roving-target href={…}>…</a></li>)}</ul>
  ```

  Options: `itemSelector` (default `[data-roving-item]`), `targetSelector` (default the item's `[data-roving-target]`
  or the item), `orientation` (`vertical | horizontal | both`), `loop`, `singleTabStop` (default true),
  `onActivate(item, index)` for Enter / Space on non-link items (radio cards). `<RovingRows>` is the same as a
  wrapper div for server-rendered markup. Pure step logic: `nextRovingIndex` in `@/lib/roving`.

## Shortcuts

```tsx
useShortcut("g s", () => router.push("/submissions"), { description: "Submissions", scope: "Go to" });
useShortcut("mod+s", () => formRef.current?.requestSubmit(), { description: "Save section", scope: "Report" });
```

- Spec: space-separated steps (`"g d"` = g then d within 1 s); steps join modifiers with `+`: `mod` (Ctrl, or ⌘ on
  Mac), `alt`, `shift`; keys `enter`, `escape`, `arrowdown`, `/`, `?`, letters. Printable characters already imply
  Shift (`"?"`, not `"shift+/"`).
- Options: `description` (listed in the `?` overlay when set), `scope` (overlay group; default "This page"),
  `enabled`, `inInputs` (default: true only when a step has `mod`/`alt`), `preventDefault` (default true).
- Ignored while typing in inputs (unless `inInputs`) and inside an open dialog. Later registrations win (a page
  overrides the shell). `useRegisteredShortcuts()` lists them (for a command palette); `<ShortcutKeys keys="g d" />`
  and `<Kbd>` render key hints.
- Registered by `UxProvider`: `g d` dashboard, `g c` cases, `g t` tasks, `g r` reports, `/` focus the page's search
  (`[data-page-search]`, set on FilterBar's box; else the first visible `main input[type=search]`), `?` overlay
  (also opens on `window.dispatchEvent(new Event("app:shortcuts"))`).
- **Ctrl+K is free for the command palette:** in the palette component,
  `useShortcut("mod+k", () => setOpen(true), { description: "Command palette", scope: "Help" })` (fires in inputs
  because it has `mod`). The palette can read `useRegisteredShortcuts()` to offer the same actions.

## Dates (dd/mm/yyyy)

```tsx
<FormField label="Date of loss" required>{(p) => <DateField {...p} name="f:date_of_loss" defaultValue="2026-11-20" required />}</FormField>
<FormField label="Due (India time)">{(p) => <DateTimeField {...p} name="due_at" value={v.due_at} onValueChange={(w) => setV({ ...v, due_at: w })} />}</FormField>
```

- Shows `dd/mm/yyyy` (`DateTimeField`: `dd/mm/yyyy hh:mm`, 24 h, India time). Submits through a hidden input named
  `name`: `yyyy-mm-dd` / `yyyy-mm-ddThh:mm`, exactly what `type="date"` / `type="datetime-local"` sent, so server
  actions are unchanged. Empty = `""`. Invalid text is submitted as typed, so the server rejects it (never silently
  empty, which some actions read as "now").
- Typing: `20112026`, `20/11/2026`, `20-11-2026`, `2/11/26`, `20/11` (current year), pasted ISO `2026-11-20`; slashes
  are inserted; Backspace is never fought. DateTime: `201120261430`, `20/11/2026 9:05`.
- ↑ / ↓ change the day, month or year under the cursor (date arithmetic: 31/01 + 1 day = 01/02; empty → today);
  in DateTimeField also hours / minutes. Alt+↓ or the calendar button opens the calendar: arrows ±1 day / week,
  Home / End week start / end, PageUp / PageDown month (Shift: year), Enter picks, Esc closes, "Today" button. Weeks
  start on Sunday. On phones the calendar is a full-width bottom sheet with 44 px day buttons.
- On blur / Enter the text is completed and validated ("31/02/2026 is not a real date."); the inline error is
  announced via `aria-describedby`, and the input's custom validity feeds `useFormValidation`.
- Props: `name`, `id`, `defaultValue` | `value` + `onValueChange(wire)`, `required`, `disabled`, `readOnly`, `min`,
  `max` (ISO), `autoFocus`, `className`, the aria props FormField passes. `Calendar` is exported for inline use.
- Pure helpers in `@/lib/date-input`: `parseDateText`, `maskDateText`, `stepSegment`, `isoToDmy`, `isoLocalToDmyHm`,
  `istToday`, `monthGrid`, `calendarKeyTarget`.
- Display: `formatDate` → `20 Nov 2026`, `formatDateTime` → `20 Nov 2026, 14:05`, `formatDmy` → `20/11/2026`
  (all India time, `@/lib/format`). Never print raw ISO dates.
- Do not use `type="date"` / `type="datetime-local"` in this app.

## Loading skeletons and error boundaries

- `Skeleton`, `HeaderSkeleton`, `FormSkeleton`, `DetailSkeleton`, `TilesSkeleton`, `ThreadSkeleton`, `TableSkeleton`.
  Each (except `Skeleton`) is a `role="status"` region with a hidden "Loading…" label.
- Every route under `app/(app)` has a `loading.tsx` (or inherits a fitting one) and an `error.tsx` boundary
  (`ErrorState`); `app/(app)/error.tsx` is the catch-all. Add both for new routes.

## StickyActions

```tsx
const row = useRef<HTMLDivElement>(null);
<form …>
  …
  <div ref={row} className="flex justify-end gap-2"><SubmitButton>Save section</SubmitButton></div>
  <StickyActions anchorRef={row} dirty={dirty} status="3 of 7 required filled">
    <Button variant="secondary" onClick={discard}>Discard</Button>
    <SubmitButton>Save section</SubmitButton>
  </StickyActions>
</form>
```

Shows a fixed bottom bar while the form is on screen but its own submit row is below the viewport. Render it inside
the `<form>` so its buttons submit that form. Respects `safe-area-inset-bottom`, starts right of the lg sidebar,
buttons are full width on phones, and toasts move above it. Hidden (`inert`) while the real row is visible.

## Mobile

Target 360–414 px wide, touch.

- **Shell:** below lg a sticky top bar with the menu button opens the sidebar as a slide-in drawer: focus moves into
  it and is trapped (Tab cycles), Esc or a tap on the overlay closes it and focus returns to the menu button; it
  closes on navigation. Animated with the motion tokens; instant under reduced motion.
- **Tap targets ≥ 44 px below `sm`:** `Button`, `ButtonLink`, `TextInput`, `Select` are `h-11` on phones and `h-9` from
  `sm`. Use them (or `min-h-11 sm:min-h-8`) for anything tappable.
- **Inputs:** 16 px font below `sm` (no iOS zoom on focus, set globally in `globals.css`). Give hints: `inputMode`
  (`numeric`, `decimal`, `tel`, `email`) and `autoComplete` (`off` for case data, `tel`, `email`, `name` where real).
  DateField already uses `inputMode="numeric"`.
- **Tables:** `DataTable` shows cards below `md` (each row a card, the first column is the card's link, whole card
  tappable, sort chips above); the table from `md`.
- **Dialogs:** bottom sheets below `sm` (full width, rounded top, above the safe area, footer buttons stacked full
  width). `data-dialog="center"` opts out.
- **Toasts** sit above `safe-area-inset-bottom` and above `StickyActions`; full width on phones.
- **StickyActions** pads for the safe area. **DateField** calendar is a full-width bottom sheet on phones.
- Keyboard features (Enter-nav, shortcuts) do nothing harmful on touch; Enter on a phone keyboard ("Go"/"Next")
  follows Enter-nav in `data-enter-nav` forms.

## Checklist for new pages

1. Forms: `data-enter-nav`, `useFormValidation` + `ErrorSummary` for forms with more than two fields,
   `useUnsavedChangesGuard` when work can be lost, `StickyActions` when the submit row can be off screen.
2. Dates: `DateField` / `DateTimeField`, never native date inputs; display with `@/lib/format`.
3. Feedback: `toast` / `setFlash` with an action link to the thing just created; `useConfirm` for destructive steps
   (`tone: "danger"`, a `reason` when the history needs one).
4. Lists: `DataTable` (keyboard rows for free) or `useRovingFocus`; a FilterBar search answers `/`.
5. `loading.tsx` and `error.tsx` for the route; page shortcuts via `useShortcut` with a `description`.
6. Check at 360 px: no horizontal scroll, 44 px targets, dialogs as sheets.
