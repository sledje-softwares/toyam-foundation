import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, FlatList, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fetchCaseList, fetchOpenTasks } from '../src/cache/fetch';
import { fetchCardExtras, fetchOwnName } from '../src/lib/caseCardData';
import { splitCases, type CaseRow, type CaseTab } from '../src/lib/cases';
import { fetchTaskInfo } from '../src/lib/caseTasks';
import { relativeTime } from '../src/lib/time';
import { applyLocalReads } from '../src/thread/model';
import { Avatar, Card, Chip, ink, ProgressBar, Segmented, tones } from '../src/screens/parts';
import { s } from '../src/theme';
import { emptyListView, taskByCase, type TaskInfo } from '../src/ui-logic/caseCards';
import { caseCard, greeting, initials, overdueCount, pendingFileCount, sortCases, statusLine, summaryLine, type CardExtras } from '../src/ui-logic/caseList';
import { caseListMenuItems, type CaseListMenuKey } from '../src/ui-logic/caseListMenu';
import { signOutWarning } from '../src/ui-logic/outboxRows';
import { Banner, Sheet } from '../src/ui/components';
import { useShareInbox } from '../src/ui/ShareIntake';
import { inboxBanner } from '../src/share/intent';
import { useOffline } from '../src/ui/OutboxProvider';
import { EmptyState, PressableScale, SkeletonList, ThemedRefreshControl, useConfirm, useRefresh, useSnackbar } from '../src/ui/ux';

export default function Cases() {
  const router = useRouter();
  const confirm = useConfirm();
  const snackbar = useSnackbar();
  const { snapshot, requestSignOut, rememberNames, cache, applyOpenTasks, now, prompt, dismissPrompt, outbox, storage } = useOffline();
  const shareLabel = inboxBanner(useShareInbox());
  const [rows, setRows] = useState<CaseRow[]>([]);
  const [tab, setTab] = useState<CaseTab>('open');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [extras, setExtras] = useState<Record<string, CardExtras>>({});
  const [ownName, setOwnName] = useState<string | null>(null);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  // gap 9: threads read on this phone (also offline) show no badge for what was already on screen
  const [reads, setReads] = useState<Record<string, string>>({});
  const menuItems = caseListMenuItems(snapshot.items);
  const [fade] = useState(() => new Animated.Value(1));

  const pendingFiles = pendingFileCount(snapshot.items);

  // Menu: Outbox, Sign out. With files still on the phone the warning comes first (D43), then the unchanged check.
  const onMenu = async (key: CaseListMenuKey) => {
    setMenuOpen(false);
    if (key === 'outbox') { router.push('/outbox'); return; }
    if (pendingFiles > 0) {
      const w = signOutWarning(pendingFiles);
      if (await confirm({ title: w.title, body: w.body, confirmLabel: 'Open Outbox', cancelLabel: 'Stay signed in', tone: 'warning' })) router.push('/outbox');
    } else void requestSignOut();
  };

  const names = useCallback((list: CaseRow[]) => rememberNames(Object.fromEntries(list.map((r) => [r.case_id, { case_ref: r.case_ref, title: r.title }]))), [rememberNames]);

  // cache first: the stored list shows at once (and offline), then the refresh replaces it
  const shown = useRef(false);
  useEffect(() => {
    if (!cache || shown.current) return;
    shown.current = true;
    void cache.getList().then((c) => {
      if (!c) return;
      setRows((cur) => (cur.length > 0 ? cur : c.data));
      setSyncedAt((cur) => cur ?? c.synced_at);
      setLoaded(true);
      names(c.data);
    });
    void cache.getExtras().then((x) => { if (x) setExtras((cur) => (Object.keys(cur).length > 0 ? cur : x.data)); });
    void cache.getOwnName().then((n) => { if (n) setOwnName((cur) => cur ?? n.data); });
  }, [cache, names]);

  const load = useCallback(async () => {
    if (cache) void cache.getReads().then(setReads, () => {});
    const list = await fetchCaseList();
    if (!list) setError((e) => e ?? 'Could not load your cases. Pull down to try again.');
    else {
      setError(null);
      setRows(list);
      setSyncedAt(new Date().toISOString());
      names(list);
      void cache?.putList(list);
      const [open, info, name] = await Promise.all([fetchOpenTasks(), fetchTaskInfo(), fetchOwnName()]);
      if (info) setTasks(info);
      if (open) void applyOpenTasks(open);
      if (name) { setOwnName(name); void cache?.putOwnName(name); }
      const x = await fetchCardExtras(info ? new Set(info.map((t) => t.task_id).filter((id): id is string => !!id)) : null);
      if (x) { setExtras(x); void cache?.putExtras(x); }
    }
    setLoaded(true);
    return !!list;
  }, [names, cache, applyOpenTasks]);

  const refresh = useRefresh(async () => {
    const ok = await load();
    if (!ok) snackbar.show({ message: 'Could not refresh. Check the signal.', kind: 'error', action: { label: 'Retry', onPress: () => void load() } });
  });
  const refreshing = refresh.refreshing;

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const split = splitCases(applyLocalReads(rows, reads));
  const taskMap = useMemo(() => taskByCase(tasks), [tasks]);
  const list = useMemo(() => sortCases(split[tab], taskMap, now, tab === 'completed'), [split, tab, taskMap, now]);
  const overdue = overdueCount(split.open, taskMap, now);

  function switchTab(t: CaseTab) {
    if (t === tab) return;
    Animated.timing(fade, { toValue: 0, duration: 90, useNativeDriver: true }).start(() => {
      setTab(t);
      Animated.timing(fade, { toValue: 1, duration: 160, useNativeDriver: true }).start();
    });
    AccessibilityInfo.announceForAccessibility(t === 'open' ? 'Open cases' : 'Completed cases');
  }

  const empty = emptyListView(tab, split[tab === 'open' ? 'completed' : 'open'].length);
  const showSkeleton = !loaded && rows.length === 0;
  const status = statusLine(snapshot.online, pendingFiles, syncedAt ? relativeTime(syncedAt, now) : null);
  const statusTone = tones[status.tone];

  const header = (
    <View style={{ gap: 12, paddingHorizontal: 16, paddingBottom: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 22, lineHeight: 28, fontWeight: '700', color: ink.primary }} accessibilityRole="header">{greeting(now, ownName)}</Text>
          <Text style={{ fontSize: 15, lineHeight: 20, color: ink.secondary }}>{summaryLine(split.open.length, overdue)}</Text>
        </View>
        <Avatar text={initials(ownName)} label="Menu" onPress={() => setMenuOpen(true)} />
      </View>
      <PressableScale
        onPress={status.tappable ? () => router.push('/outbox') : undefined} disabled={!status.tappable} scaleTo={1}
        accessibilityRole={status.tappable ? 'button' : 'text'} accessibilityLabel={status.text}
        style={{ minHeight: 48, borderRadius: 12, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: statusTone.bg }}
      >
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: statusTone.fg }} />
        <Text style={{ flex: 1, fontSize: 16, fontWeight: '600', color: statusTone.fg }}>{status.text}</Text>
        {status.tappable ? <Text style={{ fontSize: 20, color: statusTone.fg }}>›</Text> : null}
      </PressableScale>
      <Segmented
        value={tab} onChange={switchTab}
        options={[{ key: 'open', label: `Open ${split.open.length}` }, { key: 'completed', label: `Completed ${split.completed.length}` }]}
      />
      {error && rows.length === 0 ? <Text style={[s.error, { marginTop: 0 }]} accessibilityRole="alert">{error}</Text> : null}
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: ink.screen }} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ height: 8 }} />
      {prompt ? (
        <Banner
          title={prompt.title} text={prompt.body} action={prompt.button}
          onAction={() => { void outbox?.sendNow(); dismissPrompt(); }} onClose={dismissPrompt}
        />
      ) : null}
      {storage.banner ? <Banner text={storage.banner} /> : null}
      {shareLabel ? (
        <Pressable onPress={() => router.push('/share')} accessibilityRole="button" style={{ minHeight: 48, justifyContent: 'center', marginHorizontal: 16, marginBottom: 12, paddingHorizontal: 14, borderRadius: 12, backgroundColor: tones.blue.bg }}>
          <Text style={{ fontSize: 16, fontWeight: '600', color: tones.blue.fg }}>{shareLabel}</Text>
        </Pressable>
      ) : null}
      <Animated.View style={{ flex: 1, opacity: fade }}>
        {showSkeleton ? (
          <>{header}<SkeletonList count={4} /></>
        ) : (
          <FlatList
            data={list}
            keyExtractor={(r) => r.case_id}
            contentContainerStyle={{ paddingBottom: 24 }}
            ItemSeparatorComponent={() => <View style={{ height: 12 }} />}
            ListHeaderComponent={header}
            refreshControl={<ThemedRefreshControl {...refresh} />}
            ListEmptyComponent={
              <EmptyState title={refreshing ? 'Checking for cases…' : empty.title} body={refreshing ? undefined : empty.body} actionLabel={refreshing ? undefined : empty.action ?? undefined} onAction={() => switchTab(tab === 'open' ? 'completed' : 'open')} />
            }
            renderItem={({ item }) => {
              const v = caseCard(item, taskMap[item.case_id], extras[item.case_id], now, tab === 'completed');
              return (
                <View style={{ paddingHorizontal: 16 }}>
                  <PressableScale
                    scaleTo={1} accessibilityRole="button" accessibilityLabel={v.a11y}
                    onPress={() => router.push({ pathname: '/case/[id]', params: { id: item.case_id } })}
                    style={{ borderRadius: 14 }}
                  >
                    <Card>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={{ flex: 1, fontSize: 18, lineHeight: 24, fontWeight: '600', color: ink.primary }} numberOfLines={1}>{v.title}</Text>
                        {v.chip ? <Chip text={v.chip.text} tone={v.chip.tone} /> : null}
                      </View>
                      {v.facts ? <Text style={{ fontSize: 15, lineHeight: 20, color: ink.secondary, marginTop: 2 }} numberOfLines={1}>{v.facts}</Text> : null}
                      {v.taskTitle ? <Text style={{ fontSize: 16, lineHeight: 22, color: ink.primary, marginTop: 8 }} numberOfLines={1}>{v.taskTitle}</Text> : null}
                      {v.progress ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 }}>
                          <ProgressBar fraction={v.progress.fraction} tone={v.progress.requiredLeft > 0 ? 'amber' : 'blue'} />
                          <Text style={{ fontSize: 15, fontWeight: '600', color: v.progress.requiredLeft > 0 ? tones.amber.fg : ink.secondary }}>{v.progress.text}</Text>
                        </View>
                      ) : null}
                      {v.newMessage ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }}>
                          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: ink.action }} />
                          <Text style={{ fontSize: 15, fontWeight: '600', color: ink.action }}>New message</Text>
                        </View>
                      ) : null}
                    </Card>
                  </PressableScale>
                </View>
              );
            }}
          />
        )}
      </Animated.View>
      <Sheet visible={menuOpen} onClose={() => setMenuOpen(false)}>
        {menuItems.map((m, i) => (
          <Pressable
            key={m.key} onPress={() => void onMenu(m.key)} accessibilityRole="button"
            style={{ minHeight: 56, justifyContent: 'center', ...(i > 0 ? { borderTopWidth: 1, borderTopColor: ink.border } : {}) }}
          >
            <Text style={[s.text, { fontWeight: '600', color: m.key === 'sign_out' ? '#B42318' : ink.primary }]}>{m.label}</Text>
          </Pressable>
        ))}
      </Sheet>
    </SafeAreaView>
  );
}
