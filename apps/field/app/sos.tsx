// D90 SOS screen (docs/26-sos.md "In-app"; brief in modules/toyam-trail/README.md "SOS (D90)"). Person: an FE in
// trouble, outdoors, one hand, maybe shaking, maybe weak signal. One question per state:
//   before  "Send SOS to the office?" — one sentence, a big red Send SOS in the thumb zone, a quiet Cancel. (Click 2:
//           the header SOS button was click 1.)
//   after   "Did it reach the office, has anyone answered?" — the status in the same place (sent / sent by SMS / not
//           sent yet / acknowledged by … + note) and the time; one quiet Close.
// Also opened from the red banner on the case list and from the "SOS" notification (toyamfield://sos).
import { Stack, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { smsBackupLine } from '../src/sos/numbers';
import { smsBackupHint, sosIsOpen, sosView, SOS_CONFIRM } from '../src/sos/status';
import { useSos } from '../src/ui/SosProvider';
import { Button, Icon, colors, space, tones } from '../src/ui/ux';

export default function SosScreen() {
  const router = useRouter();
  const { sos, online, smsBackup, smsNumberCount, busy, send } = useSos();
  // an SOS sent from this screen stays shown after the acknowledgement; an old acknowledged one does not block a new SOS
  const [sentHere, setSentHere] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const back = () => { if (router.canGoBack()) router.back(); else router.replace('/'); };
  const showStatus = !!sos && (sosIsOpen(sos) || sentHere);
  const view = showStatus && sos ? sosView(sos, now, online) : null;
  const done = view?.tone === 'done';
  const tone = done ? tones.done : tones.late;
  // where the SMS goes, only as a count ("SMS backup on (2 numbers)"), or why it is off
  const hint = !showStatus ? (smsBackupLine(smsBackup, smsNumberCount) ?? smsBackupHint(smsBackup)) : null;

  const onSend = async () => {
    await send();
    setSentHere(true);
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: tone.bg }} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScrollView contentContainerStyle={{ flexGrow: 1, padding: space.gutter, paddingTop: space.xl * 2, gap: space.lg }}>
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: colors.card, borderWidth: 2, borderColor: tone.fg, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={done ? 'check' : 'alert'} size={40} color={tone.fg} />
        </View>
        {view ? (
          <View accessible accessibilityLiveRegion="polite" accessibilityLabel={view.a11y} style={{ gap: space.sm }}>
            <Text style={{ fontSize: 28, lineHeight: 34, fontWeight: '700', color: tone.fg }} accessibilityRole="header">{view.title}</Text>
            <Text style={{ fontSize: 18, lineHeight: 26, color: colors.text }}>{view.body}</Text>
            <Text style={{ fontSize: 16, lineHeight: 22, color: colors.text2, fontVariant: ['tabular-nums'] }}>{view.time}</Text>
          </View>
        ) : (
          <View style={{ gap: space.sm }}>
            <Text style={{ fontSize: 28, lineHeight: 34, fontWeight: '700', color: tone.fg }} accessibilityRole="header">{SOS_CONFIRM.title}</Text>
            <Text style={{ fontSize: 18, lineHeight: 26, color: colors.text }}>{SOS_CONFIRM.body}</Text>
            {hint ? <Text style={{ fontSize: 15, lineHeight: 20, color: colors.text2 }}>{hint}</Text> : null}
          </View>
        )}
      </ScrollView>
      <View style={{ paddingHorizontal: space.gutter, paddingBottom: space.md, gap: space.sm }}>
        {view ? (
          <Button label="Close" variant="secondary" tone={done ? undefined : 'danger'} onPress={back} />
        ) : (
          <>
            <Button
              label={SOS_CONFIRM.send} tone="danger" busy={busy} haptic="warning" onPress={() => void onSend()}
              accessibilityHint="All office phones will ring"
              style={{ minHeight: 72, borderRadius: 16 }}
            />
            <Button label={SOS_CONFIRM.cancel} variant="quiet" onPress={back} style={{ alignSelf: 'center' }} />
          </>
        )}
      </View>
    </SafeAreaView>
  );
}
