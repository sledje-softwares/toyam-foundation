// D89 duty card at the top of the case list: the only duty control. Answers at a glance "is my location being shared,
// is anything wrong" (docs/25 "Duty card"). Text and tone come from src/trail/status.ts dutyCardView (tested).
//   off      white card, "Off duty · Your location is not shared.", primary Start duty (the morning action)
//   ok       white card, green check, "On duty since 09:12 / Location sent 10:40", small secondary End duty
//   warn     amber card (no fix, permission needed), primary action, quiet End duty
//   alert    red card (location off, permission removed), primary action, quiet End duty
import { Text, View } from 'react-native';
import { smsBackupLine } from '../sos/numbers';
import { dutyCardView } from '../trail/status';
import { colors, radius, space, tones, typo } from '../theme';
import { useDuty } from './DutyProvider';
import { Icon } from './Icon';
import { Button } from './kit';
import { useSos } from './SosProvider';

export function DutyCard({ now }: { now: Date }) {
  const duty = useDuty();
  const { smsBackup, smsNumberCount } = useSos();
  if (!duty.available) return null;
  // D90 decision 11: on duty, say whether the SOS also goes by SMS (as a count, never the numbers)
  const smsLine = duty.status.onDuty ? smsBackupLine(smsBackup, smsNumberCount) : null;
  const v = dutyCardView(duty.status, now.getTime(), duty.blocked);
  const tone = v.tone === 'alert' ? tones.late : v.tone === 'warn' ? tones.needs : null;

  const box = {
    borderRadius: radius.card, borderWidth: 1, padding: space.cardPad, gap: space.md,
    backgroundColor: tone ? tone.bg : colors.card, borderColor: tone ? tone.border : colors.border,
  } as const;

  if (v.tone === 'ok') {
    return (
      <View style={[box, { flexDirection: 'row', alignItems: 'center' }]}>
        <View accessible accessibilityLabel={v.a11y} style={{ flex: 1, flexDirection: 'row', gap: space.sm }}>
          <View style={{ paddingTop: 2 }}><Icon name="check" size={20} color={tones.done.fg} /></View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={typo.bodyStrong} numberOfLines={1}>{v.title}</Text>
            {v.body ? <Text style={typo.secondary} numberOfLines={2}>{v.body}</Text> : null}
            {smsLine ? <Text style={typo.secondary} numberOfLines={1}>{smsLine}</Text> : null}
          </View>
        </View>
        <Button label={v.primary.label} variant="secondary" small busy={duty.busy} onPress={() => void duty.act(v.primary.action)} />
      </View>
    );
  }

  return (
    <View style={box}>
      <View accessible accessibilityLabel={v.a11y} accessibilityRole={tone ? 'alert' : undefined} style={{ flexDirection: 'row', gap: space.sm }}>
        {tone ? <View style={{ paddingTop: 2 }}><Icon name="alert" size={20} color={tone.fg} /></View> : null}
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[typo.cardTitle, tone ? { color: tone.fg } : null]}>{v.title}</Text>
          {v.body ? <Text style={[typo.secondary, tone ? { color: colors.text } : null]}>{v.body}</Text> : null}
        </View>
      </View>
      <Button label={v.primary.label} variant={v.primary.variant} busy={duty.busy} onPress={() => void duty.act(v.primary.action)} />
      {v.quietEnd ? (
        <Button label="End duty" variant="quiet" onPress={() => void duty.act('end')} style={{ alignSelf: 'center' }} />
      ) : null}
    </View>
  );
}
