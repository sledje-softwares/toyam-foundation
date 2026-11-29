import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../src/auth';
import { parseLoginId } from '../src/lib/login';
import { colors, s } from '../src/theme';
import { Btn, KeyboardAwareScreen, useFieldChain } from '../src/ui/ux';

type Errors = { login?: string; password?: string; form?: string };

/** Brand orange: used on this screen only (docs/16). */
const BRAND = '#E36C0A';
const FILL = '#F2F4F7';

function FieldError({ text }: { text: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 6 }} accessibilityRole="alert" accessible>
      <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: colors.error, alignItems: 'center', justifyContent: 'center', marginTop: 2 }}>
        <Text style={{ color: '#fff', fontSize: 12, fontWeight: '800', lineHeight: 14 }}>!</Text>
      </View>
      <Text style={{ flex: 1, fontSize: 15, lineHeight: 20, color: colors.error }}>{text}</Text>
    </View>
  );
}

export default function SignIn() {
  const { signIn } = useAuth();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [focus, setFocus] = useState<'login' | 'password' | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const chain = useFieldChain({ count: 2, onSubmit: () => void submit(), lastKey: 'go' });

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

  const input = (name: 'login' | 'password', err?: string) => ({
    minHeight: 56, borderRadius: 12, paddingHorizontal: 14, fontSize: 18, color: colors.text, backgroundColor: FILL,
    borderWidth: 2, borderColor: err ? colors.error : focus === name ? colors.primary : FILL,
  });

  return (
    <SafeAreaView style={s.screen}>
      <KeyboardAwareScreen contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 16, gap: 24 }}>
        <View style={{ alignItems: 'center' }}>
          <Text style={{ fontSize: 40, lineHeight: 46, fontWeight: '800', color: BRAND, letterSpacing: 2 }} accessibilityRole="header">TOYAM</Text>
          <Text style={{ fontSize: 13, lineHeight: 16, fontWeight: '600', color: colors.muted, letterSpacing: 1.6, marginTop: 2 }}>INVESTIGATION AND VALUATION</Text>
        </View>
        <View style={{ backgroundColor: colors.card, borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 16 }}>
          <Text style={{ fontSize: 18, lineHeight: 24, fontWeight: '600', color: colors.text }}>Field app</Text>
          <Text style={[s.label, { marginTop: 16 }]}>Email or mobile number</Text>
          <TextInput
            {...chain.props(0)} style={input('login', errors.login)} value={login}
            onChangeText={(v) => { setLogin(v); if (errors.login) setErrors((x) => ({ ...x, login: undefined })); }}
            onFocus={() => setFocus('login')} onBlur={() => setFocus(null)}
            keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="username" textContentType="username"
            placeholder="name@toyam…" placeholderTextColor={colors.muted}
            accessibilityLabel="Email or mobile number" editable={!busy}
          />
          {errors.login ? <FieldError text={errors.login} /> : null}
          <Text style={s.label}>Password</Text>
          <View>
            <TextInput
              {...chain.props(1)} style={[input('password', errors.password), { paddingRight: 72 }]} value={password}
              onChangeText={(v) => { setPassword(v); if (errors.password) setErrors((x) => ({ ...x, password: undefined })); }}
              onFocus={() => setFocus('password')} onBlur={() => setFocus(null)}
              secureTextEntry={!show} autoCapitalize="none" autoCorrect={false} autoComplete="current-password" textContentType="password"
              accessibilityLabel="Password" editable={!busy}
            />
            <Pressable
              onPress={() => setShow((v) => !v)} accessibilityRole="button" accessibilityLabel={show ? 'Hide password' : 'Show password'}
              style={{ position: 'absolute', right: 0, top: 0, bottom: 0, minWidth: 64, alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={{ fontSize: 16, fontWeight: '700', color: colors.primary }}>{show ? 'Hide' : 'Show'}</Text>
            </Pressable>
          </View>
          {errors.password ? <FieldError text={errors.password} /> : null}
          {errors.form ? <FieldError text={errors.form} /> : null}
          <View style={{ flexDirection: 'row', marginTop: 24 }}>
            <Btn label={busy ? 'Signing in…' : 'Sign in'} onPress={() => void submit()} busy={busy} accessibilityLabel={busy ? 'Signing in' : 'Sign in'} />
          </View>
        </View>
        <Text style={{ fontSize: 15, lineHeight: 20, color: colors.muted, textAlign: 'center' }}>Forgot your password? Ask the office.</Text>
      </KeyboardAwareScreen>
    </SafeAreaView>
  );
}
