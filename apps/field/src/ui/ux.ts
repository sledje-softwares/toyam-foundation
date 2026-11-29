// One import for the UX toolkit (docs: src/ui/README-ux.md).
//   import { useSnackbar, useConfirm, BottomSheet, PressableScale, haptic, formatDmy } from '../src/ui/ux';
export { colors, font, hairline, ink, motion, radius, s, size, space, tones, typo, type ColorTone, type StatusTone } from '../theme';
export { duration, motionDuration, type DurationToken } from '../ui-logic/motion';
export { formatDmy, formatDmyTime, formatTime24, parseDmy } from '../ui-logic/dates';
export {
  EnterItem, FadeIn, PressableScale, Skeleton, SkeletonList, SlideUp, easing, isReducedMotion, timing,
  useMotion, useNewKeys, useReducedMotion, type PressableScaleProps,
} from './motion';
export { HAPTICS_ENABLED, haptic, playHaptic, type HapticKind } from './haptics';
export { SnackbarProvider, useSnackbar, useSnackbarOffset, type SnackbarApi, type SnackInput, type SnackKind } from './Snackbar';
export { ConfirmProvider, useConfirm, type ConfirmFn, type ConfirmOptions, type ConfirmReason, type ConfirmTone } from './Confirm';
export { BottomSheet, type BottomSheetProps } from './BottomSheet';
export { Banner, Btn, Sheet, type BannerKind } from './components';
export {
  KeyboardAwareScreen, chainedInputProps, useFieldChain, useKeyboard,
  type ChainOptions, type ChainedInputProps, type KeyboardState, type LastReturnKey,
} from './keyboard';
export { ThemedRefreshControl, useRefresh } from './refresh';
export { EmptyState } from './EmptyState';
// design system (docs/16; README-ux.md "Design system")
export { ICON_NAMES, Icon, type IconName, type IconProps } from './Icon';
export {
  Avatar, BottomBar, Button, Card, Chip, FactRow, Facts, IconButton, ListRow, ProgressBar, ProgressSummary, SectionLabel,
  Segmented, StatusLine, type ButtonProps, type ButtonVariant, type ChipTone, type ProgressBarTone, type SegmentOption,
} from './kit';
export { AppHeader, HeaderTitle } from './AppHeader';
export { progressSummary, progressSummaryFromRows, type ProgressCounts, type ProgressSummaryView, type ProgressTone } from '../ui-logic/progressSummary';
export { statusLine, type StatusLineInput, type StatusLineView, type SyncIcon, type SyncKind } from '../ui-logic/statusLine';
export { firstName, initials } from '../ui-logic/initials';
export { useStackAnimation } from './transitions';
