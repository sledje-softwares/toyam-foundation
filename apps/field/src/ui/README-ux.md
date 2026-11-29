# Field app UX toolkit

Shared building blocks for the field app's UX. Import everything from one place:

```ts
import { useSnackbar, useConfirm, BottomSheet, PressableScale, haptic, formatDmy } from '../src/ui/ux';
```

Users are field operators on mid-range Android phones, often outdoors, one-handed, with a flaky network.
So: tap targets of **48 dp or more**, body text **16** (≥ 7:1 contrast), short animations, and
nothing that depends on a gesture library. Every animation turns instant when the phone's
"Remove animations" setting is on. The look follows docs/16 ("Visual system"); see **Design system** below.

`SnackbarProvider` and `ConfirmProvider` are mounted in `app/_layout.tsx` (outside `OutboxProvider`), so every
screen can use them, the drain page included. The docs/11 offline behaviours are unchanged: the offline bar, clock
sheet, outbox and checklist keep their texts (`src/ui-logic/offline.ts`). These helpers only change how things look
and move.

## 0. Design system (docs/16 "Visual system")

Tokens in `src/theme.ts`, pieces in `src/ui/kit.tsx`, `src/ui/Icon.tsx`, `src/ui/AppHeader.tsx`; all exported from
`src/ui/ux.ts`. Pure text logic in `src/ui-logic/progressSummary.ts`, `statusLine.ts`, `initials.ts` (tested).

**Rules.** Grey screen, white cards with a 1 dp border, no shadows. One emphasised element per card. Colour always
comes with a label. Blue = action, green = done, amber = needs you, red = failed / late, grey = info; orange
(`colors.brand`) on sign-in only. No hint lines under things unless the brief asks for one.

### Tokens

| export | values |
|---|---|
| `colors` | surfaces `screen #EEF1F4`, `card #FFF`, `border #D3D9E0`, `field #F2F4F7` (input fill), `track #E4E7EC`; text `text #101828`, `text2 #475467`, `text3 #667085`; `action #1D4ED8`, `actionPressed #1E40AF`, `actionTint #E8EEFC`, `onAction`; `brand #E36C0A`; `overlay`, `inverse / onInverse / inverseAction`, `skeleton`, `ripple`, `rippleOnPrimary` |
| `tones` | `done` `#067647 on #E7F6EC`, `needs` `#93370D on #FEF0C7`, `late` `#B42318 on #FDECEA`, `info` `#344054 on #F2F4F7`, `blue` (action tint); each `{ fg, bg, border }`. Colour-name aliases `green amber red grey` = done / needs / late / info |
| `ink` | `primary secondary tertiary screen border action` (aliases of the text tiers / surfaces) |
| `typo` | `screenTitle 22/28 bold`, `cardTitle 18/24 600`, `body 16/22`, `bodyStrong`, `secondary 15/20 text2`, `meta 15/20 text3`, `label 13/16 600 uppercase +0.4 text3`, `num` (600, tabular), `button 16 bold`, `chip 13 600` |
| `space` | 4 dp grid: `xs 4 sm 8 md 12 lg 16 xl 20 xxl 24 xxxl 32`, plus `gutter 16`, `cardPad 16`, `betweenCards 12`, `section 24` |
| `radius` | `card 14`, `button 12`, `chip 8`, `sheet 20` (and the old `sm md lg pill`) |
| `size` | `touch 48`, `primary 52`, `secondary 48`, `segmented 48`, `chip 28`, `row 56`, `header 56`, `icon 24`, `iconSmall 20`, `avatar 40`, `control 56` (inputs) |
| `hairline` | `StyleSheet.hairlineWidth` (app bar, row dividers) |

**Legacy keys** still work and point at the new values (marked `@deprecated`): `bg→screen`, `muted→text2`,
`primary→action`, `primaryDark→actionPressed`, `onPrimary→onAction`, `badge / error* → tones.late`,
`success* → tones.done`, `warning* → tones.needs`, `info* → tones.info` (grey now, was blue). `font` and `s` are
restyled to the new scale (`font.body` is 16, `font.title` 18 semibold, `font.h1` 22). New code: `typo`, `tones`.

### Pieces

```tsx
import {
  Avatar, BottomBar, Button, Card, Chip, Facts, Icon, IconButton, ListRow, ProgressSummary, SectionLabel, Segmented,
  StatusLine, progressSummary, progressSummaryFromRows, statusLine, typo, tones, space,
} from '../src/ui/ux';
import { SyncStatusLine } from '../src/ui/StatusStack';     // wired to the outbox (not in the barrel)
import { HeaderTitle } from '../src/ui/AppHeader';

// case card (case list)
<Card onPress={open} accessibilityLabel={`${ref}, ${dueText}`} style={{ marginHorizontal: space.gutter, gap: space.xs }}>
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
    <Text style={[typo.cardTitle, { flex: 1 }]} numberOfLines={1}>{ref}</Text>
    <Chip label="Overdue 2 d" tone="late" />
  </View>
  <Text style={typo.secondary} numberOfLines={1}>Claim 3126349032 · IndusInd</Text>
  <Text style={typo.body}>Spot and garage inspection</Text>
  <ProgressSummary view={progressSummary({ done: 3, total: 7, requiredLeft: 2 })} />  {/* "3 of 7 · 2 required left", amber */}
</Card>

// sync line: "3 waiting for signal" / "Sending 2 of 5" / "1 not sent" / "No signal · …"; tap → Outbox
// Everything sent + online is never a card: syncCard() returns null and the case list says it in its summary line
// ("1 case · ✓ everything sent"). Only states that need the operator render the card.
const card = syncCard(statusLine(snapshot), snapshot.online);
{card ? <StatusLine status={card} onPress={card.allSent ? undefined : openOutbox} /> : null}
<SyncStatusLine hideWhenSent />     // connected version (renders nothing while everything is sent)

// tabs: equal halves, 48 dp, one line that shrinks to fit (never clipped). Counts are said once (in the task card),
// so the Checklist tab has no "4 left"; Messages keeps its unread count + dot.
<Segmented value={tab} onChange={setTab} options={[
  { key: 'checklist', label: 'Checklist' },
  { key: 'messages', label: 'Messages', count: unread || null, dot: unread > 0 },
]} />

// checklist: sections REQUIRED / OPTIONAL / DONE (no per-row "Required" chip, no counts on the labels);
// one ~64 dp row per item: 24 dp mark | text (≤ 2 lines) + muted state line | small Shoot (40 dp, 48 dp hit area)
<SectionLabel>Required</SectionLabel>
<Card padded={false}>
  <ListRow first title="Odometer reading" subtitle="2 photos sent · checking"
    right={<Button label="Shoot" icon="camera" variant="secondary" small onPress={shoot} />} />
</Card>

// details (label over value; empty values are skipped)
<Facts items={[{ label: 'Insurer', value: 'IndusInd' }, { label: 'Location', value: city }, { label: 'Instructions', value: notes }]} />

// thumb-zone actions (children share the width; safe area included)
<BottomBar>
  <Button label="Take photos" icon="camera" variant={required ? 'primary' : 'secondary'} onPress={camera} />
  <Button label="Mark task done" icon="check" variant={required ? 'secondary' : 'primary'} onPress={done} />
</BottomBar>

// header: menu avatar on the case list, ⋮ on the case screen, two-line title
<Stack.Screen options={{ headerRight: () => <Avatar name={user.name} onPress={openMenu} accessibilityLabel="Menu" /> }} />
<Stack.Screen options={{
  headerTitle: () => <HeaderTitle title={caseRef} subtitle={`Claim ${claimNo}`} />,
  headerRight: () => <IconButton name="more" accessibilityLabel="Case menu" onPress={openMenu} />,
}} />

<EmptyState icon="check" title="No open cases" body="New work from the office shows up here." />
```

| piece | props (besides `style`) |
|---|---|
| `Card` | `children, onPress?, padded = true, accessibilityLabel?, accessibilityHint?, haptic?`. With `onPress`: one 48 dp+ button, ripple, no scale. |
| `SectionLabel` | `children: string, right?`. Uppercase 13 sp label, role header. |
| `Chip` | `label` (or `text`), `tone?: 'done'\|'needs'\|'late'\|'info'\|'neutral'` (default) or a colour name `'blue'\|'green'\|'amber'\|'red'\|'grey'`, `icon?`. 28 dp, radius 8. |
| `ProgressBar` | `fraction, tone?: 'done'\|'needs'\|'neutral'\|'info'` or a colour name, `warn?` (= needs), `height = 6`. Grows to fill a row (`flexGrow: 1`). |
| `ProgressSummary` | `view` from `progressSummary({ done, total, requiredLeft })` or `progressSummaryFromRows(rows)` → `{ text, tone, fraction, left, leftText, requiredLeft, allDone, empty, accessibilityLabel }`. |
| `Button` | `label, onPress?, variant?: 'primary' (52, white on blue) \| 'secondary' (48, blue outline) \| 'quiet' (blue text), icon?: IconName, tone?: 'danger', disabled?, busy?, haptic?, accessibilityLabel?, accessibilityHint?, flex?, compact?, small?`. Full width of its area unless `compact` / `quiet` / `small`. `small`: 40 dp tall with a 4 dp hitSlop (48 dp target), for a button inside a dense row (checklist Shoot). |
| `Btn` (legacy) | same props as before + `hint`, `icon`; draws `Button` (secondary is now the blue outline). |
| `IconButton` | `name, onPress?, accessibilityLabel (required), accessibilityHint?, color?, haptic = 'light'`. 48 dp. |
| `Segmented` | `options: { key, label, count?, dot?, accessibilityLabel? }[], value, onChange`. Role tablist / tab. |
| `StatusLine` | `status` from `statusLine({ online, items, sending })` (or `syncCard(view, online)`: null when everything is sent and online, `NO_SIGNAL_LINE` when sent but offline) → `{ kind: 'sent'\|'sending'\|'waiting'\|'offline'\|'failed', tone, icon, text, waiting, failed, allSent }`, `onPress?` (adds a chevron). `failed` = held items ("N not sent"); the outbox never says "failed". |
| `SyncStatusLine` | `hideWhenSent?, onPress?` (default → `/outbox`). In `src/ui/StatusStack.tsx`. |
| `FactRow` / `Facts` | `label, value` / `items: { label, value }[]`. Label over value; empty values not rendered. |
| `Avatar` | `name` (or ready `text` initials), `size = 40, onPress?, accessibilityLabel?` (alias `label`). Initials via `initials()`; with `onPress` a 48 dp button. |
| `ListRow` | `title, subtitle?, left?, right?, chevron?, onPress?, first?, titleStyle?`. 56 dp, hairline divider above unless `first`. Use inside `<Card padded={false}>`. |
| `BottomBar` | `children, safeArea = true`. White, hairline top, children in equal columns. |
| `Icon` | `name, size = 24, color = colors.text, stroke = 2`. Names: `back chevron-right chevron-down chevron-up plus camera check cross more upload clock alert wifi-off document chat send` (`ICON_NAMES`). Decorative (hidden from screen readers). Drawn with Views; replace the drawing in `Icon.tsx` only. |
| `AppHeader` | set as the Stack `header` in `app/_layout.tsx`: white bar, hairline border, back chevron, title 18 semibold; honours `title`, `headerTitle` (string or function), `headerLeft`, `headerRight`, `headerBackVisible`. `HeaderTitle({ title, subtitle? })` for two lines. |
| `EmptyState` | `title, body?, icon?: IconName` (64 dp circle), `actionLabel?/onAction?` (secondary button; `actionVariant="primary"` for the screen's one action, still compact), `secondaryLabel?/onSecondary?` (quiet). |

Restyled to the system (same APIs): `Banner` (icon + tone pair, quiet action buttons), `Bar`, `Fresh`, `ClockSheet`,
`BottomSheet` / `Sheet` (card title, 16 gutter, bordered top), `Snackbar` (radius 12, 52 dp, action not upper-cased),
confirm sheet (`Button`s; warning tone = amber alert icon + amber body), `Skeleton` / `SkeletonList`.

## 1. Theme tokens (`src/theme.ts`)

See section 0 for the current tokens. Kept for old code: `font` (`caption 13, small 15, body 16, bodyStrong, label 15/600,
button 16/700, title 18/600, h1 22`, all `@deprecated`, use `typo`), `s` (shared styles, restyled), and
`motion` = `{ duration, press }` from `src/ui-logic/motion.ts`: `duration.fast 100, base 180, slow 260, toast 200,
shimmer 1200`; `press.scale 0.97`, `press.opacity 0.85`.

```tsx
<Text style={typo.cardTitle}>Case INV-2026-000012</Text>
<View style={{ padding: space.lg, minHeight: size.touch }} />
```

## 2. Reduce motion and motion helpers (`src/ui/motion.tsx`)

- `useReducedMotion(): boolean`: the phone's reduce-motion setting, live (one shared `AccessibilityInfo` listener).
- `isReducedMotion()`: the same value outside React.
- `useMotion()` → `{ reduced, ms(token | ms) }`: `ms()` is 0 when reduced.
- `timing(value, toValue, token | ms, { easing?, delay?, reduced? })`: `Animated.timing` with the native driver
  that honours reduce motion. `easing.standard | decelerate | accelerate`.
- Pure mapping (tested): `motionDuration(d, reduced)`, `enterOffset(reduced)`, `staggerDelay(i, reduced)` in
  `src/ui-logic/motion.ts`.

**`PressableScale`**: a `Pressable` that scales a little and dims on press-in, with an Android ripple (foreground) and
an optional haptic on press. Default `accessibilityRole="button"`. `style` must be a plain style (not a function).

```tsx
<PressableScale onPress={open} haptic="light" style={[s.card, { minHeight: size.touch }]} accessibilityLabel="Open case">
  <Text style={font.bodyStrong}>{title}</Text>
</PressableScale>
```
Props: everything `Pressable` takes plus `haptic?: 'light'|'selection'|'success'|'warning'|'error'|false`,
`scaleTo?` (default 0.97; use `1` for full-width rows: opacity and ripple only), `ripple?: boolean | colour`.

**`FadeIn` / `SlideUp`**: mount animations (`delay`, `duration`, `SlideUp` also `distance`).

```tsx
<SlideUp delay={80}><Banner kind="info" text="3 new files from the office" /></SlideUp>
```

**`EnterItem` + `useNewKeys`**: animate only the items that are new since the screen opened (new thread messages,
new cases). Items present on the first render never animate; changing `resetKey` (e.g. another case id) starts over.
`EnterItem` decides at mount, so later re-renders never replay or remount the row.

```tsx
const isNew = useNewKeys(rows.map((r) => r.key), caseId);
renderItem={({ item }) => <EnterItem animate={isNew(item.key)}><Bubble row={item} /></EnterItem>}
```

**`Skeleton` / `SkeletonList`**: loading placeholders that pulse gently (still when reduced). `Skeleton` is hidden
from screen readers; `SkeletonList` announces "Loading".

```tsx
{loading && rows.length === 0 ? <SkeletonList count={5} /> : <FlatList … />}
<Skeleton width="60%" height={20} />
```

## 3. Haptics (`src/ui/haptics.ts`)

`haptic.light() / selection() / success() / warning() / error()` and `playHaptic(kind | false)`. Fire and forget,
never throws, no-op when the native module or vibrator is missing. On Android it uses the system haptic constants
(they follow the phone's own touch-feedback setting and need no VIBRATE permission), falling back to the impact /
notification calls on older phones. One switch: `HAPTICS_ENABLED` (true).

Use: `light` on a primary action or toggle, `selection` on picking a chip, `success` after sent / saved / task done,
`warning` when a danger confirm opens (done for you), `error` on a refusal. Snackbars play the matching one
(success / warning / error) unless `haptic: false`.

**Needs a rebuilt APK**: `expo-haptics` is a native module. On an APK built before it was added, every call does
nothing (no crash).

## 4. Snackbar (`src/ui/Snackbar.tsx`)

```tsx
const snackbar = useSnackbar();
snackbar.show({ message: 'Sent', kind: 'success' });
snackbar.show({ message: 'Could not refresh', kind: 'error', action: { label: 'Retry', onPress: reload } });
snackbar.show({ message: 'Saved on this phone; sends when online', kind: 'info', duration: 5000 });
```

- `show({ message, kind?: 'success'|'info'|'warning'|'error', action?: { label, onPress }, duration?, haptic? })`.
  Default kind `info`. Default duration: 3.5 s, warning 5 s, error 6 s, with an action at least 6 s; `0` = until
  tapped. With a screen reader on, durations double (at least 10 s).
- One at a time; the rest wait (up to 3; the same message already showing or waiting is not added again; errors are
  dropped last). Tap the message to dismiss; the action dismisses too. `dismiss()` and `clear()` (e.g. sign-out).
- Position: above the bottom safe area, above the keyboard, and above a bottom composer when the screen registers it:

```tsx
const [h, setH] = useState(0);
useSnackbarOffset(h);
<View onLayout={(e) => setH(e.nativeEvent.layout.height)}><Composer … /></View>
```

- Accessibility: announced with `announceForAccessibility` ("Error: …" / "Warning: …", "Retry available"), live
  region on the bar, action is a 48 dp button.
- Shown under an open sheet / Modal: close the sheet first, then show the snackbar.
- Use it for outcomes that need no decision (sent, saved, refreshed, could not refresh). Keep `Alert.alert` /
  `useConfirm` for questions.

## 5. Confirm sheet (`src/ui/Confirm.tsx`)

```tsx
const confirm = useConfirm();
if (!(await confirm({ title: 'Remove this file?', body: 'It was not sent and will be deleted from this phone.',
  confirmLabel: 'Remove', tone: 'danger' }))) return;

const reason = await confirm({
  title: 'Mark task done?', body: '2 of 5 required items have no files yet.', confirmLabel: 'Mark done',
  tone: 'warning', reason: { label: 'Why is it done without them?', placeholder: 'e.g. garage closed', minLength: 5 },
});
if (reason === null) return; // cancelled
```

- Without `reason`: resolves `true` / `false`. With `reason`: resolves the trimmed text or `null` (overloads, so the
  type follows).
- `tone`: `danger` (red confirm button, warning haptic), `warning` (amber rule, warning haptic), `default`.
- `reason: { label, placeholder?, required? = true, minLength? = 3, maxLength? = 300 }`: Confirm stays disabled
  until enough text; hint text under the input (`src/ui-logic/confirm.ts`).
- Android Back, the backdrop and Cancel resolve as cancelled. A second confirm while one is open cancels the first.

## 6. BottomSheet (`src/ui/BottomSheet.tsx`) and `Sheet`

```tsx
<BottomSheet visible={open} onClose={() => setOpen(false)} title="Add photo or file"
  footer={<Btn label="Cancel" secondary onPress={() => setOpen(false)} />}>
  …rows…
</BottomSheet>
```

Slides up (260 ms) over a fading backdrop and slides down on close (it stays mounted until the animation ends;
`onClosed` fires after). Android Back and the backdrop call `onClose` (`dismissOnBackdrop={false}` to keep it open on
a backdrop tap). Keyboard-aware: inputs inside stay above the keyboard; content scrolls with
`keyboardShouldPersistTaps="handled"`; `scroll={false}` when the child scrolls itself; `maxHeightRatio` (0.85);
bottom padding covers the navigation bar. Drag handle is visual only (no drag).

The existing `Sheet` (in `components.tsx`) now renders a `BottomSheet`, so the clock sheet, checklist sheet and the
composer's attach menu animate already. `Sheet` gained an optional `title`.

## 7. Buttons and banners (`src/ui/components.tsx`)

- `Btn` keeps its props (`label, onPress, secondary, compact`) and adds `tone="danger"`, `disabled`, `busy`
  (spinner, presses ignored), `haptic`, `accessibilityLabel`, `hint`, `icon`. It draws `Button` (section 0).
- `Banner` keeps its props and adds `kind?: 'offline'|'warning'|'error'|'info'|'success'` (default `warning`, amber;
  `info` is grey now) and `closeLabel` (default "OK"). Live region, so screen readers hear it.

```tsx
{!online ? <Banner kind="offline" text="No signal. Files are kept on the phone and sent later." /> : null}
<Banner kind="error" title="Could not load the case" text={message} action="Try again" onAction={reload} />
```

## 8. Keyboard (`src/ui/keyboard.tsx`)

**`useFieldChain({ count, onSubmit?, lastKey?: 'done'|'send'|'go', enabled?: boolean[] })`** →
`{ props(i), focus(i), refs }`. Spread `props(i)` on the i-th `TextInput`: it sets `ref`, `returnKeyType`
("next", or `lastKey` on the last enabled field), `submitBehavior` (`submit` keeps the keyboard up while moving on,
`blurAndSubmit` on the last) and `onSubmitEditing` (focus next / call `onSubmit`). `enabled[i] = false` skips a
field. Do not chain a multiline field except as the last one.

```tsx
const chain = useFieldChain({ count: 2, onSubmit: signIn, lastKey: 'go' });
<TextInput {...chain.props(0)} keyboardType="phone-pad" … />
<TextInput {...chain.props(1)} secureTextEntry … />
```

`chainedInputProps(i, refs, options)` is the same without the hook. Pure next-target logic: `src/ui-logic/fieldChain.ts`.

**`KeyboardAwareScreen`**: screen wrapper so the keyboard never covers inputs or a bottom bar.

```tsx
// form screen
<KeyboardAwareScreen contentContainerStyle={s.pad}>…inputs…</KeyboardAwareScreen>
// thread: own FlatList + composer pinned at the bottom
<KeyboardAwareScreen scroll={false} footer={<Composer caseId={id} />}><FlatList … /></KeyboardAwareScreen>
```

Props: `scroll` (default true; ScrollView with `keyboardShouldPersistTaps="handled"`), `footer`, `edges` (safe-area
edges, default `['bottom']`; the bottom edge is dropped while the keyboard is up), `style`, `contentContainerStyle`,
`scrollProps`. It uses `KeyboardAvoidingView behavior="padding"` on Android too, offset by its own position on screen,
so it only pads the part the keyboard really covers. That works whether or not the window resizes (`adjustResize`,
edge-to-edge). Use it in place of a bare `KeyboardAvoidingView` (with no `behavior` it does nothing on Android,
as in `app/sign-in.tsx` today).

`useKeyboard()` → `{ visible, height, screenY }`.

## 9. Dates (`src/ui-logic/dates.ts`)

Always **dd/mm/yyyy**, 24 h, India time (fixed +05:30, no Intl time-zone dependency):

| function | example |
|---|---|
| `formatDmy(v)` | `29/11/2026` (a bare `yyyy-mm-dd` is shown as that day) |
| `formatDmyTime(v)` | `29/11/2026 14:05` |
| `formatTime24(v)` | `14:05` |
| `parseDmy('9/1/2026')` | `'2026-01-09'`, or `null` for an impossible date |

`v` is an ISO string, ms number or `Date`; empty or invalid gives `''`. `relativeTime()` (`src/lib/time.ts`) now uses
`formatDmy` for dates older than a week.

## 10. Pull to refresh and empty states

```tsx
const refresh = useRefresh(load, () => snackbar.show({ message: 'Could not refresh. Check the signal.', kind: 'error' }));
<FlatList refreshControl={<ThemedRefreshControl {...refresh} />}
  ListEmptyComponent={<EmptyState title="No open cases" body="New cases appear here when the office assigns them." actionLabel="Refresh" onAction={refresh.onRefresh} />} />
```

`useRefresh(fn, onError?)` ignores a second pull while one is running. `EmptyState({ title, body?, actionLabel?,
onAction?, secondaryLabel?, onSecondary?, icon? })`: optional icon in a circle, title, one line, centred, fades in.

## 11. Screen transitions (`app/_layout.tsx`, `src/ui/transitions.ts`)

Stack default `slide_from_right` (260 ms) for pushes (case, outbox); `fade` for the case list, sign-in, share and the
camera; everything `none` when reduce motion is on. `contentStyle` uses `colors.bg` (no white flash). A screen can
override with `<Stack.Screen options={{ animation: anim.modal }} />` using `useStackAnimation()` →
`{ push, modal, reduced }`.

## Where to apply (agents H and I)

**H: case list, sign-in, outbox, share screen**
- `app/sign-in.tsx`: `KeyboardAwareScreen` instead of the bare `KeyboardAvoidingView`; `useFieldChain` (mobile/email →
  password, `lastKey: 'go'` submits); `Btn busy` while signing in; `Banner kind="error"` for the sign-in error.
- `app/index.tsx`: `ThemedRefreshControl` + `useRefresh`; `SkeletonList` on first load; `EmptyState` for no cases;
  case cards as `PressableScale` (`scaleTo={1}` if full-width); `EnterItem`/`useNewKeys` for newly assigned cases;
  snackbar on refresh failure; dates via `formatDmy`.
- `app/outbox.tsx`: the two-step `Alert.alert` remove flow → `useConfirm({ tone: 'danger' })`; "Send now" → snackbar
  outcome; `EmptyState` for an empty outbox.
- `app/share.tsx`: remove-shared confirm → `useConfirm`; "Some files were not added" → snackbar `warning` (or keep the
  Alert when the list is long); sent → snackbar `success` + `haptic.success`.
- `src/ui/DrainScreen.tsx`, `StatusStack.tsx`: `Banner kind`, `Btn busy`.

**I: thread, composer, viewer, checklist sheet, camera**
- `app/case/[id].tsx`: `KeyboardAwareScreen scroll={false} footer={<Composer/>}`; `useSnackbarOffset(composerHeight)`;
  `EnterItem` + `useNewKeys(keys, caseId)` for new messages; the `Alert.alert` confirms (remove comment, remove item,
  task done) → `useConfirm` (task done with missing required items: `tone: 'warning'`, optional `reason`);
  outcome Alerts (`outcome.title/text`) → snackbar; `ThemedRefreshControl` if the thread pulls to refresh.
- `src/ui/Composer.tsx`: Send as `PressableScale haptic="light"`; category chips `haptic="selection"`; the attach menu
  already animates via `Sheet` (consider `BottomSheet title`); "Some files were not added" → snackbar `warning`.
- `src/ui/components.tsx` `ChecklistSheet`: add-item input with `useFieldChain({ count: 1, lastKey: 'done', onSubmit: add })`;
  remove → `useConfirm`; added → snackbar `success`.
- Viewer / FileInfo: comment box `lastKey: 'send'`; times via `formatDmyTime`; `Skeleton` while the image loads.
- `app/camera.tsx`: shutter `PressableScale haptic="light"`; burst done → `haptic.success`; permission and
  low-storage notes as `Banner`.
