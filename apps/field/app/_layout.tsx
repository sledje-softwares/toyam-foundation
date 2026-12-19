import { Redirect, Stack, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { AuthProvider, useAuth } from '../src/auth';
import { colors } from '../src/theme';
import { AppHeader } from '../src/ui/AppHeader';
import { ConfirmProvider } from '../src/ui/Confirm';
import { DeleteRefusals } from '../src/ui/DeleteRefusals';
import { DrainScreen } from '../src/ui/DrainScreen';
import { DutyProvider } from '../src/ui/DutyProvider';
import { SosProvider } from '../src/ui/SosProvider';
import { OutboxProvider, useOffline } from '../src/ui/OutboxProvider';
import { ShareIntake } from '../src/ui/ShareIntake';
import { SnackbarProvider } from '../src/ui/Snackbar';
import { useStackAnimation } from '../src/ui/transitions';

function Gate() {
  const { session, loading } = useAuth();
  const segments = useSegments();
  const { drain } = useOffline();
  const anim = useStackAnimation();
  // access removed: full-screen page, nothing else reachable (spec 10)
  if (drain) return <DrainScreen />;
  if (loading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', backgroundColor: colors.screen }}>
        <ActivityIndicator size="large" color={colors.action} />
      </View>
    );
  }
  const onSignIn = segments[0] === 'sign-in';
  if (!session && !onSignIn) return <Redirect href="/sign-in" />;
  if (session && onSignIn) return <Redirect href="/" />;
  return (
    <Stack
      screenOptions={{
        // white bar, hairline border, back chevron, title 18 semibold (docs/16)
        header: (props) => <AppHeader {...props} />,
        headerStyle: { backgroundColor: colors.card }, headerTintColor: colors.text, headerShadowVisible: false,
        contentStyle: { backgroundColor: colors.screen }, // no white flash between screens
        animation: anim.push, animationDuration: anim.reduced ? 0 : 260,
      }}
    >
      <Stack.Screen name="sign-in" options={{ headerShown: false, animation: anim.modal }} />
      <Stack.Screen name="index" options={{ title: 'My cases', animation: anim.modal }} />
      <Stack.Screen name="case/[id]" options={{ title: 'Case' }} />
      <Stack.Screen name="outbox" options={{ title: 'Outbox' }} />
      <Stack.Screen name="deleted/[id]" options={{ title: 'Deleted by me' }} />
      <Stack.Screen name="share" options={{ title: 'Send to a case', animation: anim.modal }} />
      <Stack.Screen name="camera" options={{ headerShown: false, animation: anim.modal }} />
      <Stack.Screen name="record-shortcut" options={{ title: 'Which case is this for?', animation: anim.modal }} />
      <Stack.Screen name="crop" options={{ title: 'Crop recording' }} />
      <Stack.Screen name="duty-start" options={{ title: 'Start duty', animation: anim.modal }} />
      <Stack.Screen name="duty-alert" options={{ headerShown: false }} />
      <Stack.Screen name="sos" options={{ headerShown: false, animation: anim.modal }} />
      {/* D85 joining documents (docs/22) */}
      <Stack.Screen name="joining/cards" options={{ title: 'Aadhaar and PAN' }} />
      <Stack.Screen name="joining/agreement" options={{ title: 'Joining agreement' }} />
      <Stack.Screen name="joining/documents" options={{ title: 'My documents' }} />
      {/* D93 payments from the office (docs/27 "Field app") */}
      <Stack.Screen name="payments" options={{ title: 'Payments' }} />
      <Stack.Screen name="payment/[id]" options={{ title: 'Payment' }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <AuthProvider>
      <StatusBar style="dark" />
      {/* snackbars and confirm sheets work on every screen, including the drain page */}
      <SnackbarProvider>
        <ConfirmProvider>
          <OutboxProvider>
            {/* D89 duty: status, Start / End duty, the location alert (above every screen) */}
            <DutyProvider>
              {/* D90 SOS: the phone's SOS, Send SOS, the off-duty JS path */}
              <SosProvider>
                <Gate />
                <ShareIntake />
                <DeleteRefusals />
              </SosProvider>
            </DutyProvider>
          </OutboxProvider>
        </ConfirmProvider>
      </SnackbarProvider>
    </AuthProvider>
  );
}
