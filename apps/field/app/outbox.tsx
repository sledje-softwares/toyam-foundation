import { Stack } from 'expo-router';
import { useCallback, useState } from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Chip, ink, SectionLabel } from '../src/screens/parts';
import { removeFileConfirm } from '../src/ui-logic/outboxRows';
import { outboxSections, sectionsRetryable, type SectionKey, type SectionRow } from '../src/ui-logic/outboxSections';
import { useOffline } from '../src/ui/OutboxProvider';
import { Btn, EmptyState, PressableScale, ThemedRefreshControl, useConfirm, useRefresh, useSnackbar } from '../src/ui/ux';

function Thumb({ uri }: { uri: string | null }) {
  return (
    <View style={{ width: 48, height: 48, borderRadius: 8, backgroundColor: '#E4E7EC', overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
      {uri ? <Image source={{ uri }} style={{ width: 48, height: 48 }} resizeMode="cover" /> : <Text style={{ fontSize: 12, fontWeight: '700', color: ink.tertiary }}>NOTE</Text>}
    </View>
  );
}

export default function Outbox() {
  const { outbox, snapshot, names, now } = useOffline();
  const snackbar = useSnackbar();
  const confirm = useConfirm();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [sentOpen, setSentOpen] = useState(false);
  const show = useCallback((message: string, kind: 'info' | 'success' = 'info') => snackbar.show({ message, kind }), [snackbar]);
  const sections = outboxSections(snapshot.items, snapshot.online, (id) => names[id]?.case_ref ?? 'Case', now);
  const retryable = sectionsRetryable(sections);
  const failed = sections.find((x) => x.key === 'needs_you');

  const retryAll = useCallback(async () => {
    await outbox?.sendNow();
    show('Trying to send everything now');
  }, [outbox, show]);

  const refresh = useRefresh(async () => { await outbox?.sendNow(); });

  async function askRemove(messageId: string, fileId: string, label: string) {
    const c = removeFileConfirm(label);
    if (!(await confirm({ title: c.title, body: c.body, confirmLabel: c.confirm, cancelLabel: c.cancel, tone: 'danger' }))) return;
    await outbox?.removeFile(messageId, fileId);
    show('Removed from this phone', 'success');
  }

  const row = (r: SectionRow, key: SectionKey) => {
    const expanded = !!open[r.messageId] && r.files.length > 0;
    return (
      <View key={r.messageId} style={{ borderTopWidth: 1, borderTopColor: '#EAECF0' }}>
        <PressableScale
          scaleTo={1} disabled={r.files.length === 0}
          onPress={() => setOpen((o) => ({ ...o, [r.messageId]: !o[r.messageId] }))}
          accessibilityRole="button" accessibilityLabel={`${r.title}, ${r.caseRef}, ${r.chip.text}${r.detail ? `. ${r.detail}` : ''}`}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, minHeight: 72 }}
        >
          <Thumb uri={r.thumb} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 16, lineHeight: 22, fontWeight: '600', color: ink.primary }} numberOfLines={1}>{r.title} · {r.count}</Text>
            <Text style={{ fontSize: 15, lineHeight: 20, color: ink.secondary }} numberOfLines={1}>{r.caseRef}</Text>
          </View>
          <Chip text={r.chip.text} tone={r.chip.tone} />
        </PressableScale>
        {r.detail && key !== 'sent' ? (
          <Text style={{ fontSize: 15, lineHeight: 20, color: ink.secondary, paddingHorizontal: 12, paddingBottom: 12 }}>{r.detail}</Text>
        ) : null}
        {r.canRetry && key === 'needs_you' ? (
          <View style={{ paddingHorizontal: 12, paddingBottom: 12, flexDirection: 'row' }}>
            <Btn label="Retry" secondary onPress={() => { void outbox?.sendNow(r.caseId); show('Trying again'); }} accessibilityLabel={`Retry ${r.title}`} />
          </View>
        ) : null}
        {expanded ? r.files.map((f) => (
          <View key={f.fileId} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingLeft: 72, borderTopWidth: 1, borderTopColor: '#EAECF0' }}>
            <Text style={{ flex: 1, fontSize: 15, color: ink.secondary }} numberOfLines={1}>{f.sent ? '✓ ' : ''}{f.label}</Text>
            {!f.sent ? (
              <Pressable
                onPress={() => void askRemove(r.messageId, f.fileId, f.label)} accessibilityRole="button" accessibilityLabel={`Remove ${f.label} from phone`}
                style={{ minHeight: 48, minWidth: 80, alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ color: '#B42318', fontSize: 15, fontWeight: '600' }}>Remove</Text>
              </Pressable>
            ) : null}
          </View>
        )) : null}
      </View>
    );
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: ink.screen }} edges={['bottom']}>
      <Stack.Screen options={{ title: 'Outbox' }} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 24, paddingBottom: 48 }} refreshControl={<ThemedRefreshControl {...refresh} />}>
        {retryable > 0 && failed ? (
          <View style={{ flexDirection: 'row' }}><Btn label="Retry all" onPress={() => void retryAll()} /></View>
        ) : null}
        {sections.length === 0 ? (
          <EmptyState title="Everything is sent" body="New photos you take appear here until the office has them." />
        ) : null}
        {sections.map((sec) => {
          const collapsed = sec.collapsed && !sentOpen;
          return (
            <View key={sec.key} style={{ gap: 8 }}>
              <PressableScale
                scaleTo={1} disabled={!sec.collapsed} onPress={() => setSentOpen((v) => !v)}
                accessibilityRole={sec.collapsed ? 'button' : 'header'} accessibilityLabel={`${sec.title}, ${sec.rows.length}`}
                style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 32 }}
              >
                <SectionLabel>{`${sec.title} · ${sec.rows.length}`}</SectionLabel>
                {sec.collapsed ? <Text style={{ fontSize: 15, fontWeight: '600', color: ink.action }}>{collapsed ? 'Show' : 'Hide'}</Text> : null}
              </PressableScale>
              {collapsed ? null : (
                <View style={{ backgroundColor: '#fff', borderRadius: 14, borderWidth: 1, borderColor: ink.border, overflow: 'hidden' }}>
                  {sec.rows.map((r, i) => <View key={r.messageId} style={i === 0 ? { marginTop: -1 } : undefined}>{row(r, sec.key)}</View>)}
                </View>
              )}
            </View>
          );
        })}
      </ScrollView>
    </SafeAreaView>
  );
}
