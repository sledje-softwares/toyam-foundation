// Case screen bottom bar, Checklist tab (docs/16): "Take photos" (camera, no category) and "Mark task done". Exactly one
// is the strong button: Take photos while required items are left, Mark task done once nothing required is left.
import { ActivityIndicator, Text, View } from 'react-native';
import { colors, radius, size, space, typo } from '../../theme';
import { Icon, type IconName } from '../Icon';
import { PressableScale } from '../motion';

function BarButton({ label, icon, primary, onPress, disabled, busy, hint }: {
  label: string; icon: IconName; primary: boolean; onPress: () => void; disabled?: boolean; busy?: boolean; hint?: string;
}) {
  const fg = primary ? colors.onAction : colors.action;
  return (
    <PressableScale
      onPress={busy ? undefined : onPress} disabled={disabled} haptic="light" accessibilityRole="button" accessibilityLabel={label}
      accessibilityHint={hint} accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      ripple={primary ? colors.rippleOnPrimary : true}
      style={{
        flex: 1, minHeight: primary ? size.primary : size.secondary, borderRadius: radius.button, paddingHorizontal: space.md,
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
        backgroundColor: primary ? colors.action : colors.card, borderWidth: primary ? 0 : 1.5, borderColor: colors.action,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Icon name={icon} size={size.iconSmall} color={fg} />}
      <Text style={[typo.button, { color: fg }]} numberOfLines={1}>{label}</Text>
    </PressableScale>
  );
}

export function CaseBottomBar({ canCapture, note, onTakePhotos, showDone, donePrimary, completing, online, onDone }: {
  /** an open task to capture for (else `note` says why not) */
  canCapture: boolean;
  note: string | null;
  onTakePhotos: () => void;
  showDone: boolean;
  /** nothing required left: Mark task done is the strong button */
  donePrimary: boolean;
  completing: boolean;
  online: boolean;
  onDone: () => void;
}) {
  if (!canCapture && !showDone) {
    return note ? (
      <View style={{ borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.card, padding: space.lg }}>
        <Text style={typo.secondary}>{note}</Text>
      </View>
    ) : null;
  }
  return (
    <View
      style={{
        flexDirection: 'row', gap: space.md, alignItems: 'center', paddingHorizontal: space.gutter, paddingVertical: space.md,
        borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.card,
      }}
    >
      {canCapture ? (
        <BarButton label="Take photos" icon="camera" primary={!donePrimary || !showDone} onPress={onTakePhotos} hint="Opens the camera" />
      ) : null}
      {showDone ? (
        <BarButton
          label={completing ? 'Marking done…' : 'Mark task done'} icon="check" primary={donePrimary || !canCapture} onPress={onDone}
          busy={completing} hint={online ? 'Asks first' : 'Needs a connection'}
        />
      ) : null}
    </View>
  );
}
