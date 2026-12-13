// D90 SOS entry points on the case list (docs/26-sos.md "In-app"):
//   SosHeaderButton  red outlined "SOS", 44 dp, top right next to the menu (click 1 → app/sos.tsx, click 2 there)
//   SosBanner        red bar while an SOS is open: its status in one line; tap → the SOS screen
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { sosIsOpen, sosView } from '../sos/status';
import { colors, radius, space, tones } from '../theme';
import { Icon } from './Icon';
import { useSos } from './SosProvider';

export function SosHeaderButton() {
  const router = useRouter();
  return (
    <Pressable
      onPress={() => router.push('/sos')}
      accessibilityRole="button"
      accessibilityLabel="SOS"
      accessibilityHint="Opens the emergency alert to the office"
      hitSlop={4}
      android_ripple={{ color: 'rgba(180,35,24,0.16)', borderless: false }}
      style={{
        minHeight: 44, minWidth: 64, paddingHorizontal: space.md, borderRadius: radius.button, borderWidth: 2,
        borderColor: tones.late.fg, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center',
      }}
    >
      <Text style={{ fontSize: 16, lineHeight: 20, fontWeight: '800', letterSpacing: 1, color: tones.late.fg }}>SOS</Text>
    </Pressable>
  );
}

export function SosBanner() {
  const router = useRouter();
  const { sos, online } = useSos();
  const [now, setNow] = useState(() => Date.now());
  const open = sosIsOpen(sos);
  useEffect(() => {
    if (!open) return;
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, [open]);
  if (!sos || !open) return null;
  const v = sosView(sos, now, online);
  return (
    <Pressable
      onPress={() => router.push('/sos')}
      accessibilityRole="button"
      accessibilityLabel={v.a11y}
      style={{
        flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 56, paddingHorizontal: space.md, paddingVertical: space.sm,
        borderRadius: radius.card, backgroundColor: tones.late.fg,
      }}
    >
      <Icon name="alert" size={22} color={colors.onAction} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 16, lineHeight: 22, fontWeight: '700', color: colors.onAction }} numberOfLines={2}>{v.title}</Text>
        <Text style={{ fontSize: 14, lineHeight: 20, color: colors.onAction }} numberOfLines={1}>{`${v.body} · ${v.time}`}</Text>
      </View>
    </Pressable>
  );
}
