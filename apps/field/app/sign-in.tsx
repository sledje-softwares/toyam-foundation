import { useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../src/auth';
import { parseLoginId } from '../src/lib/login';
import { colors, s } from '../src/theme';

type Errors = { login?: string; password?: string; form?: string };

export default function SignIn() {
  const { signIn } = useAuth();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);

  async function submit() {
    if (busy) return;
    const e: Errors = {};
    if (!login.trim()) e.login = 'Enter your email or mobile number.';
    else if (!parseLoginId(login)) e.login = 'That does not look like an email or a 10-digit mobile number.';
    if (!password) e.password = 'Enter your password.';
    setErrors(e);
    if (e.login || e.password) return;
    setBusy(true);
    try {
      const msg = await signIn(login, password);
      if (msg) setErrors({ form: msg });
    } catch {
      setErrors({ form: 'Could not reach the server. Check your internet and try again.' });
    } finally {
      setBusy(false);
    }
  }

  const field = (err?: string) => [s.input, err ? { borderColor: colors.error, borderWidth: 2 } : null];

  return (
    <SafeAreaView style={s.screen}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={[s.pad, { flexGrow: 1, justifyContent: 'center' }]} keyboardShouldPersistTaps="handled">
          <Text style={s.title} accessibilityRole="header">Sign in</Text>
          <Text style={[s.muted, { marginTop: 6 }]}>Use the email (or mobile number) and the password from the office.</Text>
          <Text style={s.label}>Email or mobile number</Text>
          <TextInput
            style={field(errors.login)} value={login} onChangeText={(v) => { setLogin(v); if (errors.login) setErrors((x) => ({ ...x, login: undefined })); }}
            keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="username" textContentType="username"
            placeholder="name@example.com" returnKeyType="next" blurOnSubmit={false} onSubmitEditing={() => passwordRef.current?.focus()}
            accessibilityLabel="Email or mobile number" editable={!busy}
          />
          {errors.login ? <Text style={s.error} accessibilityRole="alert">{errors.login}</Text> : null}
          <Text style={s.label}>Password</Text>
          <View>
            <TextInput
              ref={passwordRef} style={[field(errors.password), { paddingRight: 64 }]} value={password}
              onChangeText={(v) => { setPassword(v); if (errors.password) setErrors((x) => ({ ...x, password: undefined })); }}
              secureTextEntry={!show} autoCapitalize="none" autoCorrect={false} autoComplete="current-password" textContentType="password"
              returnKeyType="go" onSubmitEditing={() => void submit()} accessibilityLabel="Password" editable={!busy}
            />
            <Pressable
              onPress={() => setShow((v) => !v)} accessibilityRole="button" accessibilityLabel={show ? 'Hide password' : 'Show password'}
              style={{ position: 'absolute', right: 0, top: 0, bottom: 0, minWidth: 56, alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={{ fontSize: 16, fontWeight: '700', color: colors.primary }}>{show ? 'Hide' : 'Show'}</Text>
            </Pressable>
          </View>
          {errors.password ? <Text style={s.error} accessibilityRole="alert">{errors.password}</Text> : null}
          {errors.form ? <Text style={s.error} accessibilityRole="alert">{errors.form}</Text> : null}
          <Pressable
            style={[s.button, busy && { opacity: 0.7 }]} onPress={() => void submit()} disabled={busy}
            accessibilityRole="button" accessibilityState={{ busy, disabled: busy }} accessibilityLabel={busy ? 'Signing in' : 'Sign in'}
          >
            {busy ? (
              <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                <ActivityIndicator color={colors.onPrimary} />
                <Text style={s.buttonText}>Signing in…</Text>
              </View>
            ) : <Text style={s.buttonText}>Sign in</Text>}
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
