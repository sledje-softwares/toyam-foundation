// Small presentational pieces shared by the case list, Outbox and Share screens (docs/16 look).
// Interim: replace with the design-system components (Chip, ProgressBar, Segmented, Avatar) when they land.
import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { colors } from '../theme';
import type { Tone } from '../ui-logic/caseList';
import { PressableScale } from '../ui/ux';

export const tones: Record<Tone, { bg: string; fg: string }> = {
  blue: { bg: '#E8EEFC', fg: '#1D4ED8' },
  green: { bg: '#E7F6EC', fg: '#067647' },
  amber: { bg: '#FEF0C7', fg: '#93370D' },
  red: { bg: '#FDECEA', fg: '#B42318' },
  grey: { bg: '#F2F4F7', fg: '#344054' },
};

export const ink = { primary: '#101828', secondary: '#475467', tertiary: '#667085', screen: '#EEF1F4', border: '#D3D9E0', action: '#1D4ED8' };

export function Chip({ text, tone }: { text: string; tone: Tone }) {
  const t = tones[tone];
  return (
    <View style={{ height: 28, borderRadius: 8, paddingHorizontal: 10, backgroundColor: t.bg, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontSize: 14, fontWeight: '600', color: t.fg }} numberOfLines={1}>{text}</Text>
    </View>
  );
}

export function ProgressBar({ fraction, tone = 'blue' }: { fraction: number; tone?: Tone }) {
  const pct = Math.max(0, Math.min(1, fraction));
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: '#E4E7EC', overflow: 'hidden', flex: 1 }} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(pct * 100) }}>
      <View style={{ height: 8, width: `${Math.round(pct * 100)}%`, backgroundColor: tone === 'amber' ? '#B54708' : ink.action, borderRadius: 4 }} />
    </View>
  );
}

export function Segmented<K extends string>({ value, options, onChange }: {
  value: K; options: { key: K; label: string }[]; onChange: (k: K) => void;
}) {
  return (
    <View style={{ flexDirection: 'row', backgroundColor: '#E4E7EC', borderRadius: 12, padding: 3 }} accessibilityRole="tablist">
      {options.map((o) => {
        const on = o.key === value;
        return (
          <PressableScale
            key={o.key} onPress={() => onChange(o.key)} scaleTo={1} accessibilityRole="tab" accessibilityState={{ selected: on }}
            style={{ flex: 1, minHeight: 48, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? '#fff' : 'transparent', paddingHorizontal: 8 }}
          >
            <Text style={{ fontSize: 16, fontWeight: '600', color: on ? ink.primary : ink.secondary }} numberOfLines={1}>{o.label}</Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return <View style={{ backgroundColor: '#fff', borderRadius: 14, borderWidth: 1, borderColor: ink.border, padding: 16 }}>{children}</View>;
}

export function SectionLabel({ children }: { children: string }) {
  return <Text style={{ fontSize: 13, lineHeight: 16, fontWeight: '600', letterSpacing: 0.4, color: ink.tertiary, textTransform: 'uppercase' }} accessibilityRole="header">{children}</Text>;
}

export function Avatar({ text, onPress, label }: { text: string; onPress: () => void; label: string }) {
  return (
    <PressableScale onPress={onPress} accessibilityLabel={label} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: ink.action, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: '#fff', fontSize: 15, fontWeight: '700' }}>{text}</Text>
      </View>
    </PressableScale>
  );
}

export { colors };
