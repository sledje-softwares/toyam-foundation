import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, FlatList, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fetchCaseList, fetchOpenTasks } from '../src/cache/fetch';
import { fetchCardExtras, fetchOwnName } from '../src/lib/caseCardData';
import { splitCases, type CaseRow, type CaseTab } from '../src/lib/cases';
import { fetchTaskInfo } from '../src/lib/caseTasks';
import { applyLocalReads } from '../src/thread/model';
import { s } from '../src/theme';
import { emptyListView, taskByCase, type TaskInfo } from '../src/ui-logic/caseCards';
import { caseCard, greeting, overdueCount, pendingFileCount, sortCases, summaryLine, type CardExtras } from '../src/ui-logic/caseList';
import { caseListMenuItems, type CaseListMenuKey } from '../src/ui-logic/caseListMenu';
import { awaitingChips, awaitingCount } from '../src/ui-logic/payments';
import { usePayments } from '../src/payments/usePayments';
import { signOutWarning } from '../src/ui-logic/outboxRows';
import { Banner, Sheet } from '../src/ui/components';
import { DutyCard } from '../src/ui/DutyCard';
import { useJoining } from '../src/joining/useJoining';
import { joiningCard } from '../src/joining/view';
import { JoiningCard } from '../src/ui/joining/JoiningCard';
import { SosBanner, SosHeaderButton } from '../src/ui/SosBanner';
import { useShareInbox } from '../src/ui/ShareIntake';
import { inboxBanner } from '../src/share/intent';
import { useOffline } from '../src/ui/OutboxProvider';
import { statusLine, syncCard } from '../src/ui-logic/statusLine';
import { Avatar, Card, Chip, EmptyState, Icon, PressableScale, ProgressBar, Segmented, SkeletonList, StatusLine, ThemedRefreshControl, ink, tones, useConfirm, useRefresh, useSnackbar } from '../src/ui/ux';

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
  // gap 9: threads read on this phone (also offline) show no badge for what was already on screen
  const [reads, setReads] = useState<Record<string, string>>({});
  // D85 joining documents: a card while the agreement is not signed (never blocks cases); My documents once it is
  const joining = useJoining(false);
  const joiningView = joining.view;
  const joiningNext = joiningView ? joiningCard(joiningView) : null;
  // D93: payments from the office (online only; loaded on focus and when the app comes back to the foreground)
  const pay = usePayments();
  const payChips = useMemo(() => awaitingChips(pay.payments), [pay.payments]);
  const menuItems = caseListMenuItems(snapshot.items, { documents: !!joiningView?.signed, paymentsToCheck: awaitingCount(pay.payments) });
  const [fade] = useState(() => new Animated.Value(1));

  const pendingFiles = pendingFileCount(snapshot.items);

  // Menu: Outbox, Sign out. With files still on the phone the warning comes first (D43), then the unchanged check.
  const onMenu = async (key: CaseListMenuKey) => {
    setMenuOpen(false);
    if (key === 'outbox') { router.push('/outbox'); return; }
    if (key === 'documents') { router.push('/joining/documents'); return; }
    if (key === 'payments') { router.push('/payments'); return; }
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
    void joining.reload();
    void pay.reload();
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

  // "Has everything reached the office?": said quietly in the summary line when it has and the phone is online; a card
  // only when the operator is needed (waiting, not sent, no signal)
  const sync = syncCard(statusLine(snapshot), snapshot.online);
  const summary = summaryLine(split.open.length, overdue);

  const empty = emptyListView(tab, split[tab === 'open' ? 'completed' : 'open'].length);
  const showSkeleton = !loaded && rows.length === 0;

  const header = (
    <View style={{ gap: 12, paddingHorizontal: 16, paddingBottom: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 22, lineHeight: 28, fontWeight: '700', color: ink.primary }} accessibilityRole="header">{greeting(now, ownName)}</Text>
          {sync ? (
            <Text style={{ fontSize: 15, lineHeight: 20, color: ink.secondary }}>{summary}</Text>
          ) : (
            <View accessible accessibilityLabel={`${summary}, everything sent`} style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
              <Text style={{ fontSize: 15, lineHeight: 20, color: ink.secondary }}>{`${summary} · `}</Text>
              <Icon name="check" size={16} color={tones.done.fg} />
              <Text style={{ fontSize: 15, lineHeight: 20, color: ink.secondary }}> everything sent</Text>
            </View>
          )}
        </View>
        {/* D90: SOS (click 1), thumb-reachable top right next to the menu */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <SosHeaderButton />
          <Avatar name={ownName} accessibilityLabel="Menu" onPress={() => setMenuOpen(true)} />
        </View>
      </View>
      {/* D89: is my location being shared, is anything wrong (the only duty control) */}
      {/* D90: red banner while an SOS is open */}
      <SosBanner />
      {joiningNext ? <JoiningCard view={joiningNext} onOpen={() => router.push(joiningNext.route)} /> : null}
      <DutyCard now={now} />
      {sync ? <StatusLine status={sync} onPress={sync.allSent ? undefined : () => router.push('/outbox')} /> : null}
      <Segmented
        value={tab} onChange={switchTab}
        options={[{ key: 'open', label: 'Open', count: split.open.length }, { key: 'completed', label: 'Completed', count: split.completed.length }]}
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
              const payChip = payChips[item.case_id];
              return (
                <View style={{ paddingHorizontal: 16 }}>
                  <Card
                    accessibilityLabel={payChip ? `${v.a11y}. ${payChip.text.replace(' — ', ' to ')}` : v.a11y}
                    onPress={() => router.push({ pathname: '/case/[id]', params: { id: item.case_id } })}
                  >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={{ flex: 1, fontSize: 18, lineHeight: 24, fontWeight: '600', color: ink.primary }} numberOfLines={1}>{v.title}</Text>
                        {v.chip ? <Chip label={v.chip.text} tone={v.chip.tone} /> : null}
                      </View>
                      {v.facts ? <Text style={{ fontSize: 15, lineHeight: 20, color: ink.secondary, marginTop: 2 }} numberOfLines={1}>{v.facts}</Text> : null}
                      {v.taskTitle ? <Text style={{ fontSize: 16, lineHeight: 22, color: ink.primary, marginTop: 8 }} numberOfLines={1}>{v.taskTitle}</Text> : null}
                      {v.progress ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 }}>
                          <ProgressBar fraction={v.progress.fraction} tone={v.progress.requiredLeft > 0 ? 'needs' : 'info'} />
                          <Text style={{ fontSize: 15, fontWeight: '600', color: v.progress.requiredLeft > 0 ? tones.amber.fg : ink.secondary }}>{v.progress.text}</Text>
                        </View>
                      ) : null}
                      {v.newMessage ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }}>
                          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: ink.action }} />
                          <Text style={{ fontSize: 15, fontWeight: '600', color: ink.action }}>New message</Text>
                        </View>
                      ) : null}
                      {payChip ? (
                        <PressableScale
                          onPress={() => router.push(payChip.paymentId ? { pathname: '/payment/[id]', params: { id: payChip.paymentId } } : '/payments')}
                          scaleTo={1} haptic="light" accessibilityLabel={payChip.a11y} hitSlop={{ top: 4, bottom: 4 }}
                          style={{
                            flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, minHeight: 40, marginTop: 10,
                            paddingHorizontal: 12, borderRadius: 8, backgroundColor: tones.needs.bg, borderWidth: 1, borderColor: tones.needs.border,
                          }}
                        >
                          <Text style={{ fontSize: 15, fontWeight: '600', color: tones.needs.fg, fontVariant: ['tabular-nums'] }} numberOfLines={1}>{payChip.text}</Text>
                          <Icon name="chevron-right" size={16} color={tones.needs.fg} />
                        </PressableScale>
                      ) : null}
                  </Card>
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
