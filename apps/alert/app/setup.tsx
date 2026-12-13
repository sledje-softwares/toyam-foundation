// First-run setup (design brief in README): one step per screen, only the steps this phone still needs —
// notifications (13+), full-screen alerts (14+), battery "Unrestricted". Then Home. Each step can be skipped; Home
// keeps showing what is missing.
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../src/auth';
import { markSetupDone } from '../src/setup/done';
import { nextStep, setupSteps, type StepKey } from '../src/setup/status';
import { useAlarm } from '../src/ui/AlarmProvider';
import { Button, Loading } from '../src/ui/kit';
import { colors, space, typo } from '../src/ui/theme';

export default function Setup() {
  const { profile } = useAuth();
  const { native, setup, fix, refreshSetup } = useAlarm();
  const insets = useSafeAreaInsets();
  const [skipped, setSkipped] = useState<Set<StepKey>>(new Set());
  const [busy, setBusy] = useState(false);

  const next = native && setup ? nextStep(setupSteps(setup), skipped) : null;
  const finished = !native || (!!setup && next === null);

  useEffect(() => {
    if (!native) return;
    void refreshSetup();
  }, [native, refreshSetup]);

  useEffect(() => {
    if (!finished || !profile) return;
    void markSetupDone(profile.userId).then(() => router.replace('/'));
  }, [finished, profile]);

  if (!next) return <Loading />;
  const { step, index, count } = next;

  async function act() {
    setBusy(true);
    try {
      // notifications allowed but the "SOS alarms" channel turned down: open that channel instead
      await fix(step.key === 'notifications' && setup?.notifications ? 'channel' : step.key);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.screen, paddingTop: insets.top, paddingBottom: insets.bottom }}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, padding: space.gutter, gap: space.md, justifyContent: 'center' }}>
        <Text style={typo.label}>{`Step ${index + 1} of ${count}`}</Text>
        <Text style={typo.screenTitle} accessibilityRole="header">{step.title}</Text>
        <Text style={typo.body}>{step.body}</Text>
      </ScrollView>
      <View style={{ padding: space.gutter, gap: space.sm }}>
        <Button label={step.action} big busy={busy} onPress={() => void act()} />
        <Button
          label="Not now" variant="quiet" style={{ alignSelf: 'center' }}
          onPress={() => setSkipped((s) => new Set(s).add(step.key))}
        />
      </View>
    </View>
  );
}
