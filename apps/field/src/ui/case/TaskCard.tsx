// Task card at the top of the case screen (docs/16): task title + due chip, progress bar with "3 of 7 · 2 required left",
// and a collapsed "Details" with the facts the operator may read (rule 4; src/ui-logic/caseScreen.ts taskFacts).
import { useState } from 'react';
import { Text, View } from 'react-native';
import { colors, radius, size, space, tones, typo } from '../../theme';
import type { DueChip, Fact, ProgressLine } from '../../ui-logic/caseScreen';
import type { Tone } from '../../ui-logic/offline';
import { Icon } from '../Icon';
import { PressableScale } from '../motion';
import { ProgressTrack, StatusChip } from './bits';

export function TaskCard({ title, due, done, progress, facts, freshness }: {
  title: string | null;
  due: DueChip | null;
  /** the task is finished (no open task on the case) */
  done: boolean;
  progress: ProgressLine;
  facts: Fact[];
  /** "Updated 2 h ago": shown only when stale (amber), so it never repeats on a fresh screen */
  freshness: { text: string; tone: Tone };
}) {
  const [open, setOpen] = useState(false);
  const tone = progress.tone === 'warning' ? tones.needs : progress.tone === 'success' ? tones.done : tones.info;
  return (
    <View
      style={{
        marginHorizontal: space.gutter, marginTop: space.md, padding: space.cardPad, borderRadius: radius.card,
        backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
        <Text style={[typo.cardTitle, { flex: 1 }]} accessibilityRole="header">{title ?? 'Field work'}</Text>
        {done ? <StatusChip text="Done" tone="success" /> : due ? <StatusChip text={due.text} tone={due.tone} /> : null}
      </View>
      {progress.total > 0 ? (
        <View accessible accessibilityLabel={progress.text} style={{ marginTop: space.md }}>
          <ProgressTrack fraction={progress.fraction} color={progress.tone === 'success' ? tones.done.fg : progress.tone === 'warning' ? tones.needs.border : colors.action} />
          <Text style={[typo.num, { marginTop: space.sm, color: progress.tone === 'info' ? colors.text2 : tone.fg }]}>{progress.text}</Text>
        </View>
      ) : null}
      {freshness.tone === 'amber' ? <Text style={[typo.meta, { marginTop: space.xs, color: tones.needs.fg }]}>{freshness.text}</Text> : null}
      {facts.length > 0 ? (
        <>
          <PressableScale
            onPress={() => setOpen((v) => !v)} scaleTo={1} accessibilityRole="button" accessibilityState={{ expanded: open }}
            accessibilityLabel={open ? 'Hide details' : 'Show details'}
            style={{ minHeight: size.touch, flexDirection: 'row', alignItems: 'center', gap: space.xs, alignSelf: 'flex-start', marginTop: space.xs, marginBottom: -space.md }}
          >
            <Text style={[typo.bodyStrong, { color: colors.action }]}>Details</Text>
            <Icon name={open ? 'chevron-up' : 'chevron-down'} size={size.iconSmall} color={colors.action} />
          </PressableScale>
          {open ? (
            <View style={{ marginTop: space.lg, gap: space.md }}>
              {facts.map((f) => (
                <View key={f.label}>
                  <Text style={typo.label}>{f.label}</Text>
                  <Text style={[typo.body, { marginTop: 2 }]} selectable>{f.value}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
