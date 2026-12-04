// One line above the thread on the Messages tab while any open task still has checklist items left
// (caseScreen itemsLeftNotice): "3 items left · 2 required ›". Tap → the Checklist tab on that task. It stays until every
// item is ticked; it cannot be dismissed (the checklist is the work).
import { Text, type StyleProp, type ViewStyle } from 'react-native';
import { radius, size, space, tones, typo } from '../../theme';
import type { ItemsLeftNotice } from '../../ui-logic/caseScreen';
import { Icon } from '../Icon';
import { PressableScale } from '../motion';

export function ItemsLeftLine({ notice, onPress, style }: { notice: ItemsLeftNotice; onPress: () => void; style?: StyleProp<ViewStyle> }) {
  const t = tones[notice.tone];
  return (
    <PressableScale
      onPress={onPress} scaleTo={1} haptic="light" accessibilityRole="button"
      accessibilityLabel={`Checklist: ${notice.text}`} accessibilityHint="Opens the checklist" accessibilityLiveRegion="polite"
      style={[{
        flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: size.touch, paddingHorizontal: space.md,
        borderRadius: radius.button, borderWidth: 1, backgroundColor: t.bg, borderColor: t.border,
      }, style]}
    >
      <Icon name={notice.tone === 'needs' ? 'alert' : 'document'} size={size.iconSmall} color={t.fg} />
      <Text style={[typo.secondary, { flex: 1, color: t.fg, fontWeight: '600', fontVariant: ['tabular-nums'] }]} numberOfLines={1}>
        {notice.text}
      </Text>
      <Text style={[typo.secondary, { color: t.fg, fontWeight: '600' }]}>Checklist</Text>
      <Icon name="chevron-right" size={size.iconSmall} color={t.fg} />
    </PressableScale>
  );
}
