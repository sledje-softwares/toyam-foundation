// Task card at the top of the case screen (docs/16): task title + due chip, progress bar with "3 of 7 · 2 required left",
// and a collapsed "Details" with the facts the operator may read (rule 4; src/ui-logic/caseScreen.ts taskFacts).
// The checklist belongs to a task: with several open tasks on the case the card offers "Task 1 of 2" ‹ › (never a
// merged list). On the Messages tab the card is one line (title · progress) that expands on tap, so the thread has room.
import { useState } from 'react';
import { Text, View } from 'react-native';
import { colors, size, space, tones, typo } from '../../theme';
import type { DueChip, Fact } from '../../ui-logic/caseScreen';
import type { Tone } from '../../ui-logic/offline';
import type { ProgressSummaryView } from '../../ui-logic/progressSummary';
import { Icon, type IconName } from '../Icon';
import { Card, Chip, Facts, ProgressSummary } from '../kit';
import { PressableScale } from '../motion';

export interface TaskSwitcher {
  /** "Task 1 of 2" */
  label: string;
  /** null at the first / last task */
  onPrev: (() => void) | null;
  onNext: (() => void) | null;
  /** a task on that side still has items left: a dot on the arrow (caseScreen switchDots) */
  prevDot?: boolean;
  nextDot?: boolean;
}

const progressColor = (p: ProgressSummaryView) =>
  p.tone === 'needs' ? tones.needs.fg : p.tone === 'done' ? tones.done.fg : colors.text2;

function Step({ icon, label, onPress, dot = false }: { icon: IconName; label: string; onPress: (() => void) | null; dot?: boolean }) {
  return (
    <PressableScale
      onPress={onPress ?? undefined} disabled={!onPress} haptic="selection" accessibilityLabel={dot ? `${label}, has items left` : label}
      style={{ width: size.touch, height: size.touch, borderRadius: size.touch / 2, alignItems: 'center', justifyContent: 'center' }}
    >
      <View>
        <Icon name={icon} size={size.iconSmall} color={onPress ? colors.action : colors.text3} />
        {dot ? (
          <View
            testID="task-step-dot"
            style={{
              position: 'absolute', top: -3, right: -5, width: 9, height: 9, borderRadius: 4.5,
              backgroundColor: tones.needs.fg, borderWidth: 1.5, borderColor: colors.card,
            }}
          />
        ) : null}
      </View>
    </PressableScale>
  );
}

export function TaskCard({ title, due, done, progress, facts, freshness, switcher, collapsible = false }: {
  title: string | null;
  due: DueChip | null;
  /** the task is finished (no open task on the case) */
  done: boolean;
  progress: ProgressSummaryView;
  facts: Fact[];
  /** "Updated 2 h ago": shown only when stale (amber), so it never repeats on a fresh screen */
  freshness: { text: string; tone: Tone };
  /** several open tasks on the case: switch between them */
  switcher?: TaskSwitcher | null;
  /** Messages tab: one line (title · progress) until tapped */
  collapsible?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const name = title ?? 'Field work';
  const status = done ? 'Done' : progress.empty ? due?.text ?? null : progress.text;

  if (collapsible && !expanded) {
    return (
      <Card
        padded={false} onPress={() => setExpanded(true)} haptic="light"
        accessibilityLabel={[name, switcher?.label, done ? 'Done' : progress.empty ? due?.text : progress.accessibilityLabel].filter(Boolean).join('. ')}
        accessibilityHint="Shows the task"
        style={{ marginHorizontal: space.gutter, marginTop: space.md }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: size.touch, paddingHorizontal: space.cardPad }}>
          <Text style={[typo.bodyStrong, { flexShrink: 1 }]} numberOfLines={1}>{name}</Text>
          {status ? (
            <Text
              style={[typo.secondary, { flexShrink: 0, fontWeight: '600', fontVariant: ['tabular-nums'], color: done ? tones.done.fg : progressColor(progress) }]}
              numberOfLines={1}
            >
              {`· ${status}`}
            </Text>
          ) : null}
          <View style={{ flex: 1 }} />
          <Icon name="chevron-down" size={size.iconSmall} color={colors.text3} />
        </View>
      </Card>
    );
  }

  return (
    <Card style={{ marginHorizontal: space.gutter, marginTop: space.md }}>
      {switcher ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: -space.md, marginBottom: -space.xs, marginHorizontal: -space.md }}>
          <Step icon="back" label="Previous task" onPress={switcher.onPrev} dot={!!switcher.prevDot && !!switcher.onPrev} />
          <Text style={[typo.label, { flex: 1, textAlign: 'center' }]} accessibilityLiveRegion="polite">{switcher.label}</Text>
          <Step icon="chevron-right" label="Next task" onPress={switcher.onNext} dot={!!switcher.nextDot && !!switcher.onNext} />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
        <Text style={[typo.cardTitle, { flex: 1 }]} accessibilityRole="header">{name}</Text>
        {done ? <Chip label="Done" tone="done" icon="check" /> : due ? <Chip label={due.text} tone={due.tone} /> : null}
        {collapsible ? (
          <PressableScale
            onPress={() => setExpanded(false)} scaleTo={1} accessibilityLabel="Hide the task" haptic="light"
            style={{ width: size.touch, height: size.touch, marginTop: -space.md, marginRight: -space.md, alignItems: 'center', justifyContent: 'center' }}
          >
            <Icon name="chevron-up" size={size.iconSmall} color={colors.text3} />
          </PressableScale>
        ) : null}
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
