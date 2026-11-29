// "Checklist N left | Messages • n" (docs/16): two equal halves, 48 dp, labels never clipped.
import { Text, View } from 'react-native';
import { colors, radius, size, space, typo } from '../../theme';
import type { CaseTab } from '../../ui-logic/caseScreen';
import { PressableScale } from '../motion';

function Half({ label, on, onPress, unread }: { label: string; on: boolean; onPress: () => void; unread?: number }) {
  const a11y = unread && unread > 0 ? `${label}, ${unread} new` : label;
  return (
    <PressableScale
      onPress={onPress} scaleTo={1} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={a11y}
      style={{
        flex: 1, minHeight: size.segmented - 8, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center',
        flexDirection: 'row', gap: space.sm, paddingHorizontal: space.sm,
        backgroundColor: on ? colors.card : 'transparent', borderWidth: on ? 1 : 0, borderColor: colors.border,
      }}
    >
      <Text style={[typo.bodyStrong, { color: on ? colors.text : colors.text2 }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>
        {label}
      </Text>
      {unread && unread > 0 ? (
        <View style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: colors.action, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={[typo.chip, { color: colors.onAction }]}>{unread > 99 ? '99+' : unread}</Text>
        </View>
      ) : null}
    </PressableScale>
  );
}

export function CaseTabs({ tab, onChange, checklistLabel, unread }: {
  tab: CaseTab; onChange: (t: CaseTab) => void; checklistLabel: string; unread: number;
}) {
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: 'row', marginHorizontal: space.gutter, marginTop: space.md, padding: 4, gap: 4, minHeight: size.segmented,
        borderRadius: radius.button, backgroundColor: colors.track,
      }}
    >
      <Half label={checklistLabel} on={tab === 'checklist'} onPress={() => onChange('checklist')} />
      <Half label="Messages" on={tab === 'messages'} onPress={() => onChange('messages')} unread={unread} />
    </View>
  );
}
