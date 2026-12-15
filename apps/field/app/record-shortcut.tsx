// D91: opened by Video / Audio on the "On duty" notification only when the recording cannot start by itself: a
// permission is missing (the camera screen asks), or it is not clear for which case. One question: which case is this
// recording for? A tap answers it and recording starts on the camera screen.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { FlatList, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fetchCaseList } from '../src/cache/fetch';
import { cachedOpenTaskId } from '../src/capture/useCaptureContext';
import { fetchTaskInfo } from '../src/lib/caseTasks';
import type { CaseRow } from '../src/lib/cases';
import { setShortcutTarget, shortcutTarget } from '../src/recorder/shortcutRuntime';
import type { ShortcutTarget } from '../src/recorder/shortcut';
import { shareCaseChoices } from '../src/share/intent';
import { colors, space } from '../src/theme';
import { taskByCase, type TaskInfo } from '../src/ui-logic/caseCards';
import { EmptyState } from '../src/ui/EmptyState';
import { Card, ListRow } from '../src/ui/kit';
import { useOffline } from '../src/ui/OutboxProvider';
import { SkeletonList, useSnackbar } from '../src/ui/ux';

export default function RecordShortcut() {
  const params = useLocalSearchParams<{ mode?: string }>();
  const mode = params.mode === 'audio' ? 'audio' : 'video';
  const router = useRouter();
  const snackbar = useSnackbar();
  const { cache } = useOffline();
  const [known] = useState(shortcutTarget);
  const [cases, setCases] = useState<CaseRow[] | null>(null);
  const [tasks, setTasks] = useState<TaskInfo[]>([]);

  function record(t: ShortcutTarget) {
    router.replace({ pathname: '/camera', params: { caseId: t.caseId, taskId: t.taskId, mode, start: '1' } });
  }

  useEffect(() => {
    if (known) {
      record(known);
      return;
    }
    let live = true;
    void (async () => {
      const cached = await cache?.getList().catch(() => null);
      if (live && cached) setCases(cached.data);
      const [fresh, info] = await Promise.all([fetchCaseList(), fetchTaskInfo()]);
      if (!live) return;
      if (info) setTasks(info);
      if (fresh) setCases(fresh);
      else if (!cached) setCases((c) => c ?? []);
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open; `record` only navigates
  }, [known, cache]);

  async function choose(c: CaseRow) {
    const taskId = taskByCase(tasks)[c.case_id]?.task_id ?? (await cachedOpenTaskId(c.case_id));
    if (!taskId) {
      snackbar.show({ message: 'Connect to the internet once to record for this case.', kind: 'error' });
      return;
    }
    const t = { caseId: c.case_id, taskId, label: c.title ?? c.case_ref };
    await setShortcutTarget(t); // the next tap on the notification records for this case at once
    record(t);
  }

  if (known) return <View style={{ flex: 1, backgroundColor: '#000' }} />;
  const choices = cases ? shareCaseChoices(cases) : null;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.screen }} edges={['bottom']}>
      {choices === null ? <SkeletonList count={3} /> : choices.length === 0 ? (
        <EmptyState
          icon="alert" title="No open case" body="You can record once the office has given you a task."
          actionLabel="My cases" actionVariant="primary" onAction={() => router.replace('/')}
        />
      ) : (
        <FlatList
          data={choices} keyExtractor={(c) => c.case_id} contentContainerStyle={{ padding: space.md, gap: space.sm }}
          renderItem={({ item: c }) => (
            <Card padded={false}>
              <ListRow first chevron title={c.title ?? c.case_ref} subtitle={c.title ? c.case_ref : undefined} onPress={() => void choose(c)} />
            </Card>
          )}
        />
      )}
    </SafeAreaView>
  );
}
