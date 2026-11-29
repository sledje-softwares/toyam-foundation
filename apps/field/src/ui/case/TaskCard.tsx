// Task card at the top of the case screen (docs/16): task title + due chip, progress bar with "3 of 7 · 2 required left",
// and a collapsed "Details" with the facts the operator may read (rule 4; src/ui-logic/caseScreen.ts taskFacts).
import { useState } from 'react';
import { Text, View } from 'react-native';
import { colors, size, space, tones, typo } from '../../theme';
import type { DueChip, Fact } from '../../ui-logic/caseScreen';
import type { Tone } from '../../ui-logic/offline';
import type { ProgressSummaryView } from '../../ui-logic/progressSummary';
import { Icon } from '../Icon';
import { Card, Chip, Facts, ProgressSummary } from '../kit';
import { PressableScale } from '../motion';

export function TaskCard({ title, due, done, progress, facts, freshness }: {
  title: string | null;
  due: DueChip | null;
  /** the task is finished (no open task on the case) */
  done: boolean;
  progress: ProgressSummaryView;
  facts: Fact[];
  /** "Updated 2 h ago": shown only when stale (amber), so it never repeats on a fresh screen */
  freshness: { text: string; tone: Tone };
}) {
  const [open, setOpen] = useState(false);
  return (
    <Card style={{ marginHorizontal: space.gutter, marginTop: space.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
        <Text style={[typo.cardTitle, { flex: 1 }]} accessibilityRole="header">{title ?? 'Field work'}</Text>
        {done ? <Chip label="Done" tone="done" icon="check" /> : due ? <Chip label={due.text} tone={due.tone} /> : null}
      </View>
      {progress.empty ? null : <ProgressSummary view={progress} style={{ marginTop: space.md }} />}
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
          {open ? <Facts items={facts} style={{ marginTop: space.lg }} /> : null}
        </>
      ) : null}
    </Card>
  );
}
