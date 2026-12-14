// D85 card at the top of the case list (docs/22 "Screens → Field app"): "Complete your joining documents" with the
// next step. It never blocks cases (warn, don't block). Text from src/joining/view.ts joiningCard (tested).
//   plain   white card; a primary button when the FE has something to do, else the whole card opens the screen
//   needs   amber card (the office asked for a photo / the signed copy again), primary "Send again"
import { Text, View } from 'react-native';
import type { JoiningCardView } from '../../joining/view';
import { colors, radius, space, tones, typo } from '../../theme';
import { Icon } from '../Icon';
import { Button } from '../kit';
import { PressableScale } from '../motion';

export function JoiningCard({ view, onOpen }: { view: JoiningCardView; onOpen: () => void }) {
  const needs = view.tone === 'needs';
  const box = {
    borderRadius: radius.card, borderWidth: 1, padding: space.cardPad, gap: space.md,
    backgroundColor: needs ? tones.needs.bg : colors.card, borderColor: needs ? tones.needs.border : colors.border,
  } as const;
  const text = (
    <View style={{ flexDirection: 'row', gap: space.sm }}>
      <View style={{ paddingTop: 2 }}>
        <Icon name={needs ? 'alert' : 'document'} size={20} color={needs ? tones.needs.fg : colors.action} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[typo.cardTitle, needs ? { color: tones.needs.fg } : null]}>{view.title}</Text>
        <Text style={[typo.secondary, needs ? { color: colors.text } : null]}>{view.body}</Text>
      </View>
      {view.action ? null : <View style={{ alignSelf: 'center' }}><Icon name="chevron-right" size={20} color={colors.text3} /></View>}
    </View>
  );
  if (!view.action) {
    return (
      <PressableScale onPress={onOpen} scaleTo={1} accessibilityRole="button" accessibilityLabel={view.a11y} style={box}>
        {text}
      </PressableScale>
    );
  }
  return (
    <View style={box}>
      <View accessible accessibilityLabel={view.a11y} accessibilityRole={needs ? 'alert' : undefined}>{text}</View>
      <Button label={view.action} onPress={onOpen} />
    </View>
  );
}
