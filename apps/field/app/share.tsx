// "Share → Toyam Field" (5.6): choose the case (open cases only, newest first) for the shared files. The files
// then go into that case's composer draft exactly like gallery picks (capture_source 'share', D18: no mark,
// no block): compression, SHA-256, size caps, then on Send the outbox with copies and device OCR. Caption and
// category chip are set in the composer. Thin screen; logic in src/share/intent.ts.
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { FlatList, Image, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { drafts } from '../src/capture/draft';
import type { PreparedFile } from '../src/capture/item';
import { CaptureError, preparePicked } from '../src/capture/prepare';
import { fetchCaseList } from '../src/cache/fetch';
import type { CaseRow } from '../src/lib/cases';
import { clearInbox, clearInboxNotes, removeInboxFile } from '../src/share/inbox';
import { NO_OPEN_CASE, shareCaseChoices, toPicked } from '../src/share/intent';
import { Chip, ink } from '../src/screens/parts';
import { colors } from '../src/theme';
import { useOffline } from '../src/ui/OutboxProvider';
import { useShareInbox } from '../src/ui/ShareIntake';
import { fetchTaskInfo } from '../src/lib/caseTasks';
import { taskByCase, type TaskInfo } from '../src/ui-logic/caseCards';
import { caseCard, sortCases, type CardExtras } from '../src/ui-logic/caseList';
import { fetchCardExtras } from '../src/lib/caseCardData';
import { SHARE_OFFLINE_NOTE, shareSummary, shareTitle } from '../src/ui-logic/shareChoice';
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
  const [extras, setExtras] = useState<Record<string, CardExtras>>({});
  const [picked, setPicked] = useState<string | null>(null);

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
      const x = await fetchCardExtras(info ? new Set(info.map((r) => r.task_id).filter((id): id is string => !!id)) : null);
      if (live && x) setExtras(x);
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

  const taskMap = taskByCase(tasks);
  const ordered = sortCases(choices, taskMap, now, false);
  const sel = ordered.find((c) => c.case_id === (picked ?? (ordered.length === 1 ? ordered[0]!.case_id : null))) ?? null;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: ink.screen }} edges={['bottom']}>
      {!snapshot.online ? <Banner text={SHARE_OFFLINE_NOTE} /> : null}
      <View style={{ padding: 16, gap: 4 }}>
        <Text style={{ fontSize: 22, lineHeight: 28, fontWeight: '700', color: ink.primary }} accessibilityRole="header">{files.length > 0 ? shareTitle(files.length) : 'Nothing to send'}</Text>
        {files.length > 0 ? <Text style={{ fontSize: 15, lineHeight: 20, color: ink.secondary }}>{shareSummary(files)}</Text> : null}
      </View>
      {files.length > 0 ? (
        <ScrollView horizontal style={{ flexGrow: 0, marginBottom: 8 }} contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }} showsHorizontalScrollIndicator={false}>
          {files.slice(0, 12).map((f) => (
            <View key={f.local_path} style={{ width: 72, height: 72, borderRadius: 10, backgroundColor: '#E4E7EC', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }} accessibilityLabel={f.name ?? (f.mime.startsWith('image/') ? 'Photo' : 'File')}>
              {f.mime.startsWith('image/') ? (
                <Image source={{ uri: f.local_path }} style={{ width: 72, height: 72 }} resizeMode="cover" />
              ) : (
                <Text style={{ fontSize: 13, fontWeight: '700', color: ink.tertiary }}>{f.mime === 'application/pdf' ? 'PDF' : f.mime.split('/')[0]?.toUpperCase()}</Text>
              )}
            </View>
          ))}
          {files.length > 12 ? <View style={{ width: 72, height: 72, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 16, color: ink.secondary }}>+{files.length - 12}</Text></View> : null}
        </ScrollView>
      ) : null}
      {notes.length > 0 ? (
        <View style={{ marginHorizontal: 16, marginBottom: 8, padding: 12, borderRadius: 12, backgroundColor: '#FEF0C7' }}>
          <Text style={{ fontSize: 16, fontWeight: '600', color: '#93370D' }}>Not added</Text>
          {notes.slice(0, 5).map((n, i) => <Text key={i} style={{ fontSize: 15, color: '#93370D' }}>{n.name}: {n.message}</Text>)}
          {notes.length > 5 ? <Text style={{ fontSize: 15, color: '#93370D' }}>and {notes.length - 5} more</Text> : null}
        </View>
      ) : null}
      {files.length === 0 ? (
        <View style={{ padding: 16, flexDirection: 'row' }}><Btn label="OK" onPress={leave} /></View>
      ) : cases === null ? (
        <SkeletonList count={3} />
      ) : choices.length === 0 ? (
        <View style={{ padding: 16, gap: 12 }}>
          <Text style={{ fontSize: 18, fontWeight: '600', color: ink.primary }}>{NO_OPEN_CASE.title}</Text>
          <Text style={{ fontSize: 16, lineHeight: 22, color: ink.secondary }}>{NO_OPEN_CASE.body}</Text>
          <View style={{ flexDirection: 'row' }}><Btn label={NO_OPEN_CASE.remove} onPress={() => void removeAll()} /></View>
          <View style={{ flexDirection: 'row' }}><Btn label={NO_OPEN_CASE.keep} onPress={leave} secondary /></View>
        </View>
      ) : (
        <>
          <FlatList
            data={ordered}
            keyExtractor={(r) => r.case_id}
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}
            renderItem={({ item }) => {
              const v = caseCard(item, taskMap[item.case_id], extras[item.case_id], now, false);
              const on = sel?.case_id === item.case_id;
              return (
                <PressableScale
                  scaleTo={1} disabled={!!busy} onPress={() => setPicked(item.case_id)}
                  accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${v.a11y}`}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 80, padding: 16, borderRadius: 14, backgroundColor: '#fff', borderWidth: on ? 2 : 1, borderColor: on ? ink.action : ink.border }}
                >
                  <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: on ? ink.action : '#98A2B3', alignItems: 'center', justifyContent: 'center' }}>
                    {on ? <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: ink.action }} /> : null}
                  </View>
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Text style={{ flex: 1, fontSize: 18, lineHeight: 24, fontWeight: '600', color: ink.primary }} numberOfLines={1}>{v.title}</Text>
                      {v.chip ? <Chip text={v.chip.text} tone={v.chip.tone} /> : null}
                    </View>
                    {v.facts ? <Text style={{ fontSize: 15, lineHeight: 20, color: ink.secondary }} numberOfLines={1}>{v.facts}</Text> : null}
                    {v.taskTitle ? <Text style={{ fontSize: 16, lineHeight: 22, color: ink.primary }} numberOfLines={1}>{v.taskTitle}</Text> : null}
                  </View>
                </PressableScale>
              );
            }}
          />
          <View style={{ padding: 16, gap: 4, backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: ink.border }}>
            <View style={{ flexDirection: 'row' }}>
              <Btn label="Continue" disabled={!sel} busy={!!busy} onPress={() => { if (sel) void choose(sel); }} />
            </View>
            <PressableScale scaleTo={1} onPress={() => void removeAll()} accessibilityRole="button" style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ fontSize: 16, fontWeight: '600', color: colors.error }}>Remove the files</Text>
            </PressableScale>
          </View>
        </>
      )}
    </SafeAreaView>
  );
}
