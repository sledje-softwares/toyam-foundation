// D89 first-time explanation before Start duty (docs/25 "Start duty" step 1). Shown again when the text version
// changes (src/trail/startFlow.ts EXPLANATION_VERSION). One question: "what happens if I start duty?"; one action.
import { Stack, useRouter } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { EXPLANATION } from '../src/trail/startFlow';
import { useDuty } from '../src/ui/DutyProvider';
import { BottomBar, Button, Icon, colors, space, tones, typo } from '../src/ui/ux';

export default function DutyStart() {
  const router = useRouter();
  const duty = useDuty();
  const [busy, setBusy] = useState(false);

  const back = () => { if (router.canGoBack()) router.back(); else router.replace('/'); };

  const start = async () => {
    setBusy(true);
    try {
      await duty.startAfterExplanation();
    } finally {
      setBusy(false);
      back();
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.screen }}>
      <Stack.Screen options={{ title: EXPLANATION.title }} />
      <ScrollView contentContainerStyle={{ padding: space.gutter, gap: space.lg }}>
        <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: tones.blue.bg, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="clock" size={28} color={colors.action} />
        </View>
        <Text style={[typo.body, { fontSize: 17, lineHeight: 25 }]}>{EXPLANATION.body}</Text>
      </ScrollView>
      <BottomBar>
        <Button label={EXPLANATION.later} variant="quiet" onPress={back} style={{ alignSelf: 'center' }} />
        <Button label={EXPLANATION.start} busy={busy || duty.busy} onPress={() => void start()} />
      </BottomBar>
    </View>
  );
}
