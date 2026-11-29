import { Stack } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, s } from '../src/theme';
import { outboxView } from '../src/ui-logic/offline';
import { LATE_WINDOW_NOTE, outboxRows, removeFileConfirm, type OutboxRow } from '../src/ui-logic/outboxRows';
import { Btn } from '../src/ui/components';
import { useOffline } from '../src/ui/OutboxProvider';
import { StatusStack } from '../src/ui/StatusStack';
// TODO(field-foundation): swap for G's useSnackbar / useConfirm / EmptyState
import { confirmAsk, EmptyBox, PressableScale, useLocalSnackbar } from '../src/ui-local/foundation';

const tone: Record<OutboxRow['state'], { bg: string; fg: string }> = {
  queued: { bg: '#eef1f5', fg: colors.text },
  sending: { bg: '#e3eefc', fg: colors.primary },
  stuck: { bg: '#fff3d6', fg: '#4a3500' },
  held: { bg: '#fff3d6', fg: '#4a3500' },
  sent: { bg: '#e3f4e8', fg: '#1b7a3a' },
};

export default function Outbox() {
  const { outbox, snapshot, names, now } = useOffline();
  const [snack, show] = useLocalSnackbar();
  const [refreshing, setRefreshing] = useState(false);
  const v = outboxView(snapshot.items, names, now);
  const rows = outboxRows(snapshot.items, snapshot.online);
  const retryable = rows.filter((r) => r.canRetry).length;

  const sendAll = useCallback(async () => {
    if (!snapshot.online) { show('No internet. Files send by themselves when you are back online.'); return; }
    await outbox?.sendNow();
    show('Trying to send everything now');
  }, [outbox, snapshot.online, show]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try { await outbox?.sendNow(); } finally { setRefreshing(false); }
  }, [outbox]);

  function askRemove(messageId: string, fileId: string, label: string) {
    const c = removeFileConfirm(label);
    confirmAsk({ title: c.title, body: c.body, confirm: c.confirm, cancel: c.cancel, destructive: true }, () => {
      void outbox?.removeFile(messageId, fileId).then(() => show('Removed from this phone'));
    });
  }

  return (
    <SafeAreaView style={s.screen} edges={['bottom']}>
      <Stack.Screen options={{ title: v.title }} />
      <StatusStack />
      <ScrollView contentContainerStyle={{ paddingBottom: 96 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.primary]} />}>
        {v.empty ? (
          <EmptyBox title="Everything is sent ✓" body="Nothing is waiting on this phone. New photos you take appear here until the office has them." />
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12 }}>
            <Text style={[s.text, { fontWeight: '600', flex: 1 }]}>{v.summary}</Text>
            {retryable > 0 ? <Btn label="Retry all" onPress={() => void sendAll()} compact /> : null}
          </View>
        )}
        {v.cards.map((c) => {
          const caseRows = rows.filter((r) => r.caseId === c.caseId);
          const hasHeld = caseRows.some((r) => r.state === 'held');
          return (
            <View key={c.caseId} style={[s.card, { gap: 10 }]}>
              <Text style={[s.text, { fontWeight: '700' }]}>{c.title}</Text>
              {c.showProgress ? (
                <>
                  <Text style={s.text}>{c.progressText}</Text>
                  <View style={{ height: 10, backgroundColor: colors.border, borderRadius: 5, overflow: 'hidden' }} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(c.progress * 100) }}>
                    <View style={{ height: 10, width: `${Math.round(c.progress * 100)}%`, backgroundColor: colors.primary }} />
                  </View>
                </>
              ) : (
                <Text style={[s.text, { color: '#4a3500' }]}>{c.heldText}</Text>
              )}
              <Text style={s.muted}>{c.lastTry}</Text>
              {caseRows.map((r) => (
                <View key={r.messageId} style={{ borderRadius: 10, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
                  <View
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, backgroundColor: tone[r.state].bg, minHeight: 56 }}
                    accessible accessibilityLabel={`${r.title}, ${r.stateText}${r.detail ? `. ${r.detail}` : ''}`}
                  >
                    <Text style={{ fontSize: 22 }} importantForAccessibility="no">{r.icon}</Text>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 17, fontWeight: '700', color: tone[r.state].fg }}>{r.title} · {r.stateText}</Text>
                      {r.detail ? <Text style={{ fontSize: 15, color: tone[r.state].fg }}>{r.detail}</Text> : null}
                    </View>
                    {r.canRetry ? (
                      <PressableScale
                        onPress={() => { void outbox?.sendNow(r.caseId); show('Trying again'); }}
                        accessibilityRole="button" accessibilityLabel={`Retry ${r.title}`}
                        style={{ minHeight: 48, minWidth: 72, borderRadius: 10, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 }}
                      >
                        <Text style={{ color: colors.onPrimary, fontWeight: '700', fontSize: 16 }}>Retry</Text>
                      </PressableScale>
                    ) : null}
                  </View>
                  {r.files.map((f) => (
                    <View key={f.fileId} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingLeft: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
                      <Text style={[s.muted, { flex: 1 }]} numberOfLines={1}>{f.sent ? '✓ ' : ''}{f.label}</Text>
                      {!f.sent ? (
                        <Pressable
                          onPress={() => askRemove(r.messageId, f.fileId, f.label)} accessibilityRole="button" accessibilityLabel={`Remove ${f.label} from phone`}
                          style={{ minHeight: 48, minWidth: 80, alignItems: 'center', justifyContent: 'center' }}
                        >
                          <Text style={{ color: colors.error, fontSize: 16, fontWeight: '600' }}>Remove</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ))}
                </View>
              ))}
              {hasHeld ? <Text style={s.muted}>{LATE_WINDOW_NOTE}</Text> : null}
              {!snapshot.online ? <Text style={s.muted}>Offline: nothing is lost. Files send when you have signal.</Text> : null}
            </View>
          );
        })}
      </ScrollView>
      {snack}
    </SafeAreaView>
  );
}
