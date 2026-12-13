import { Redirect, Stack, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, useAuth } from '../src/auth';
import { setupDoneFor } from '../src/setup/done';
import { KeyedAlarmProvider } from '../src/ui/AlarmProvider';
import { Button, Loading } from '../src/ui/kit';
import { colors, space, typo } from '../src/ui/theme';

function CheckingAccount() {
  const { signOutSession } = useAuth();
  return (
    <View style={{ flex: 1, justifyContent: 'center', padding: space.gutter, gap: space.lg, backgroundColor: colors.screen }}>
      <Text style={typo.cardTitle} accessibilityRole="header">Checking your account…</Text>
      <Text style={typo.secondary}>This needs the internet once after signing in.</Text>
      <Button label="Sign out" variant="quiet" onPress={() => void signOutSession()} />
    </View>
  );
}

function Gate() {
  const { session, profile, loading } = useAuth();
  const segments = useSegments();
  const here = segments[0] ?? '';
  const [doneFor, setDoneFor] = useState<string | null | undefined>(undefined);

  // re-read after every navigation (the setup screen writes it, then goes Home)
  useEffect(() => {
    void setupDoneFor().then(setDoneFor);
  }, [here]);

  if (loading || doneFor === undefined) return <Loading />;
  if (session && !profile) return <CheckingAccount />;

  let target: '/sign-in' | '/setup' | '/' | null = null;
  if (!session) target = here === 'sign-in' ? null : '/sign-in';
  else if (here === 'sign-in') target = doneFor === profile?.userId ? '/' : '/setup';
  // an SOS link (full-screen alert) always opens, even before setup is finished
  else if (doneFor !== profile?.userId && here !== 'setup' && here !== 'sos') target = '/setup';
  if (target) return <Redirect href={target} />;

  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.screen }, animation: 'fade' }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="sign-in" />
      <Stack.Screen name="setup" />
      <Stack.Screen name="sos/[id]" options={{ animation: 'slide_from_bottom' }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <KeyedAlarmProvider>
          <StatusBar style="dark" />
          <Gate />
        </KeyedAlarmProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
