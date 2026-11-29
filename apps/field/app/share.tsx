// "Share → Toyam Field" (5.6): choose the case (open cases only, newest first) for the shared files. The files
// then go into that case's composer draft exactly like gallery picks (capture_source 'share', D18: no mark,
// no block): compression, SHA-256, size caps, then on Send the outbox with copies and device OCR. Caption and
// category chip are set in the composer. Thin screen; logic in src/share/intent.ts.
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Image, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { drafts } from '../src/capture/draft';
import type { PreparedFile } from '../src/capture/item';
import { CaptureError, preparePicked } from '../src/capture/prepare';
import { fetchCaseList } from '../src/cache/fetch';
import type { CaseRow } from '../src/lib/cases';
import { clearInbox, clearInboxNotes, removeInboxFile } from '../src/share/inbox';
import { NO_OPEN_CASE, shareCaseChoices, shareHeading, toPicked } from '../src/share/intent';
import { colors, s } from '../src/theme';
import { useOffline } from '../src/ui/OutboxProvider';
import { useShareInbox } from '../src/ui/ShareIntake';
import { fetchTaskInfo } from '../src/lib/caseTasks';
import { caseCardView, taskByCase, type TaskInfo } from '../src/ui-logic/caseCards';
import { SHARE_OFFLINE_NOTE, shareChooseHint, shareSummary } from '../src/ui-logic/shareChoice';
import { Banner, Btn, PressableScale, SkeletonList, haptic, useConfirm, useSnackbar } from '../src/ui/ux';

export default function Share() {
  const router = useRouter();
  const confirm = useConfirm();
  const snackbar = useSnackbar();
  const inbox = useShareInbox();
  const { cache, guardCapture, snapshot, now } = useOffline();
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [cases, setCases] = useState<CaseRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const cached = await cache?.getList().catch(() => null);
      if (live && cached) setCases(cached.data);
      const fresh = await fetchCaseList();
      if (live && fresh) setCases(fresh);
      else if (live && !cached) setCases((c) => c ?? []);
      const info = await fetchTaskInfo();
      if (live && info) setTasks(info);
    })();
    return () => { live = false; };
  }, [cache]);

  const files = inbox?.files ?? [];
  const notes = inbox?.rejected ?? [];
  const choices = shareCaseChoices(cases ?? []);

  function leave() {
    void clearInboxNotes();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  async function removeAll() {
    if (!(await confirm({ title: 'Remove the shared files?', body: 'They have not been sent and will be deleted from this phone.', confirmLabel: 'Remove', cancelLabel: 'Keep', tone: 'danger' }))) return;
    await clearInbox();
    leave();
  }

  async function choose(c: CaseRow) {
    if (busy || !guardCapture()) return;
    setBusy(c.case_id);
    const ok: PreparedFile[] = [];
    const errors = new Set<string>();
    for (const f of files) {
      try {
        ok.push(await preparePicked(toPicked(f), 'share'));
      } catch (e) {
        errors.add(e instanceof CaptureError ? e.message : 'A file could not be added. Share it again, or add it from the gallery.');
      }
      await removeInboxFile(f.local_path); // now in the outbox sandbox (or refused): the inbox copy goes
    }
    drafts.addFiles(c.case_id, ok);
    await clearInbox();
    setBusy(null);
    if (errors.size > 0) snackbar.show({ message: `Some files were not added. ${[...errors].join(' ')}`, kind: 'warning' });
    else if (ok.length > 0) haptic.success();
    router.replace({ pathname: '/case/[id]', params: { id: c.case_id } });
  }

  return (
    <SafeAreaView style={s.screen} edges={['bottom']}>
      {!snapshot.online ? <Banner text={SHARE_OFFLINE_NOTE} /> : null}
      <View style={{ padding: 16, gap: 6 }}>
        <Text style={s.title} accessibilityRole="header">{inbox ? shareHeading(inbox) : 'Nothing to send'}</Text>
        {files.length > 0 ? <Text style={s.text}>{shareSummary(files)}</Text> : null}
        {files.length > 0 ? <Text style={s.muted}>{shareChooseHint(files.length)}</Text> : null}
      </View>
      {files.length > 0 ? (
        <ScrollView horizontal style={{ flexGrow: 0, marginBottom: 4 }} contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }} showsHorizontalScrollIndicator={false}>
          {files.slice(0, 12).map((f) => (
            <View key={f.local_path} style={{ width: 72, height: 72, borderRadius: 10, backgroundColor: colors.border, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }} accessibilityLabel={f.name ?? (f.mime.startsWith('image/') ? 'Photo' : 'File')}>
              {f.mime.startsWith('image/') ? (
                <Image source={{ uri: f.local_path }} style={{ width: 72, height: 72 }} resizeMode="cover" />
              ) : (
                <Text style={{ fontSize: 13, fontWeight: '700', color: colors.muted }}>{f.mime === 'application/pdf' ? 'PDF' : f.mime.split('/')[0]?.toUpperCase()}</Text>
              )}
            </View>
          ))}
          {files.length > 12 ? <View style={{ width: 72, height: 72, alignItems: 'center', justifyContent: 'center' }}><Text style={s.muted}>+{files.length - 12}</Text></View> : null}
        </ScrollView>
      ) : null}
      {notes.length > 0 ? (
        <View style={{ marginHorizontal: 16, marginTop: 8, padding: 12, borderRadius: 10, backgroundColor: '#fff3d6' }}>
          <Text style={[s.text, { fontWeight: '600' }]}>Not added</Text>
          {notes.slice(0, 5).map((n, i) => <Text key={i} style={s.muted}>{n.name}: {n.message}</Text>)}
          {notes.length > 5 ? <Text style={s.muted}>and {notes.length - 5} more</Text> : null}
        </View>
      ) : null}
      {files.length === 0 ? (
        <View style={{ padding: 16 }}><Btn label="OK" onPress={leave} /></View>
      ) : cases === null ? (
        <SkeletonList count={3} />
      ) : choices.length === 0 ? (
        <View style={{ padding: 16, gap: 12 }}>
          <Text style={[s.text, { fontWeight: '700' }]}>{NO_OPEN_CASE.title}</Text>
          <Text style={s.text}>{NO_OPEN_CASE.body}</Text>
          <Btn label={NO_OPEN_CASE.remove} onPress={() => void removeAll()} />
          <Btn label={NO_OPEN_CASE.keep} onPress={leave} secondary />
        </View>
      ) : (
        <FlatList
          data={choices}
          keyExtractor={(r) => r.case_id}
          ListHeaderComponent={<Text style={[s.label, { marginHorizontal: 16 }]}>Open cases ({choices.length})</Text>}
          ListFooterComponent={
            <View style={{ padding: 16, gap: 8 }}>
              <Text style={s.muted}>Completed cases cannot take files. Ask the office for a new request.</Text>
              <Btn label="Remove the files" onPress={() => void removeAll()} secondary />
            </View>
          }
          renderItem={({ item }) => {
            const v = caseCardView(item, taskByCase(tasks)[item.case_id], 0, now, false);
            return (
              <PressableScale
                style={[s.card, { minHeight: 80, justifyContent: 'center' }, busy && busy !== item.case_id ? { opacity: 0.5 } : null]}
                onPress={() => void choose(item)} disabled={!!busy} accessibilityRole="button"
                accessibilityLabel={`Add files to ${v.a11y}`}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={[s.text, { fontWeight: '700', flex: 1 }]} numberOfLines={1}>{v.heading}</Text>
                  {busy === item.case_id ? <ActivityIndicator color={colors.primary} /> : <Text style={{ fontSize: 22, color: colors.muted }}>›</Text>}
                </View>
                <Text style={s.muted}>{v.sub}</Text>
                {v.taskTitle ? <Text style={s.text} numberOfLines={1}>{v.taskTitle}</Text> : null}
                {v.dueText ? <Text style={{ fontSize: 15, fontWeight: '700', color: v.overdue ? colors.error : colors.muted }}>{v.dueText}</Text> : null}
              </PressableScale>
            );
          }}
        />
      )}
    </SafeAreaView>
  );
}
