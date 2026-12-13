// Sign in (design brief in README): "Get this phone ready to ring." Email + password of the hosted staff account; field
// operators are refused with a clear message (src/lib/roles.ts).
import { useRef, useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, Text, TextInput, View, type TextInputInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../src/auth';
import { Button, Card } from '../src/ui/kit';
import { colors, radius, space, tones, typo } from '../src/ui/theme';

export default function SignIn() {
  const { signIn } = useAuth();
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<TextInputInstance>(null);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setError(await signIn(email, password));
    } catch {
      setError('Could not reach the server. Check your internet and try again.');
    } finally {
      setBusy(false);
    }
  }

  const input = {
    minHeight: 56, borderRadius: radius.button, paddingHorizontal: 14, fontSize: 18, color: colors.text,
    backgroundColor: colors.field, borderWidth: 1, borderColor: colors.border,
  } as const;

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: colors.screen }}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          flexGrow: 1, justifyContent: 'center', padding: space.gutter, gap: space.xxl,
          paddingTop: insets.top + space.lg, paddingBottom: insets.bottom + space.lg,
        }}
      >
        <View style={{ gap: space.xs }}>
          <Text style={{ fontSize: 32, lineHeight: 38, fontWeight: '800', color: colors.sos }} accessibilityRole="header">
            Toyam Alert
          </Text>
          <Text style={typo.secondary}>Rings this phone when a field operator sends an SOS.</Text>
        </View>
        <Card style={{ gap: space.sm }}>
          <Text style={[typo.bodyStrong, { marginTop: space.xs }]}>Work email</Text>
          <TextInput
            style={input} value={email} onChangeText={setEmail} editable={!busy}
            keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email"
            textContentType="username" returnKeyType="next" onSubmitEditing={() => passwordRef.current?.focus()}
            placeholder="name@toyaminvestigation.in" placeholderTextColor={colors.text3} accessibilityLabel="Work email"
          />
          <Text style={[typo.bodyStrong, { marginTop: space.md }]}>Password</Text>
          <View>
            <TextInput
              ref={passwordRef} style={[input, { paddingRight: 72 }]} value={password} onChangeText={setPassword}
              editable={!busy} secureTextEntry={!show} autoCapitalize="none" autoCorrect={false}
              autoComplete="current-password" textContentType="password" returnKeyType="go"
              onSubmitEditing={() => void submit()} accessibilityLabel="Password"
            />
            <Pressable
              onPress={() => setShow((v) => !v)} accessibilityRole="button" accessibilityLabel={show ? 'Hide password' : 'Show password'}
              style={{ position: 'absolute', right: 0, top: 0, bottom: 0, minWidth: 64, alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={[typo.button, { color: colors.action }]}>{show ? 'Hide' : 'Show'}</Text>
            </Pressable>
          </View>
          {error ? (
            <Text style={[typo.secondary, { color: tones.late.fg, marginTop: space.sm }]} accessibilityRole="alert">{error}</Text>
          ) : null}
          <Button label={busy ? 'Signing in…' : 'Sign in'} busy={busy} onPress={() => void submit()} style={{ marginTop: space.lg }} />
        </Card>
        <Text style={[typo.secondary, { textAlign: 'center' }]}>For office staff, orchestrators and admins.</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
