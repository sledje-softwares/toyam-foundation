import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Text, useWindowDimensions, View } from 'react-native';
import { useAuth } from '../../src/auth';
import type { CaseHeader, Msg, ThreadFiles } from '../../src/cache/caseCache';
import {
  addChecklistItem, completeTask, removeChecklistItem, fetchCaseList, fetchCaseOpenTasks, fetchChecklist, fetchHeader, fetchMessages, fetchThreadFiles, markThreadRead,
} from '../../src/cache/fetch';
import { trimMessages } from '../../src/cache/logic';
import {
  confirmedIds, deliveryItems, mergeThread, newlyStored, readMark, stableOrder, trackDelivery, type ThreadFile, type ThreadRow,
} from '../../src/thread/model';
import { colors, s } from '../../src/theme';
import { checklistView, clockSheetView, freshnessView, type ChecklistRow } from '../../src/ui-logic/offline';
import { checklistProgress } from '../../src/ui-logic/checklistProgress';
import {
  OFFLINE_TEXT, OFFLINE_TITLE, taskDoneConfirm, taskDoneMenuItems, taskDoneOutcome, type OpenTaskRow,
} from '../../src/ui-logic/taskDone';
import {
  ADD_OFFLINE_TEXT, REMOVE_CONFIRM, REMOVE_OFFLINE_TEXT, addAttempt, addItemOutcome, addTargets, canRemoveItem,
  isAddedByYou, itemTextProblem, removeItemOutcome, type AddAttempt,
} from '../../src/ui-logic/checklistEdit';
import { newUuid } from '../../src/outbox/runtime';
import { checklistMenuLabel, threadOutboxLabel } from '../../src/ui-logic/threadMenu';
import { fileInfoView, newlySentComments, NOT_SENT_COMMENT_TEXT } from '../../src/ui-logic/fileInfo';
import { useComments } from '../../src/comments/useComments';
import { serverCommentIds } from '../../src/thread/info';
import { FileInfoSheet, type CommentActions } from '../../src/ui/thread/FileInfo';
import { ClockSheet, Fresh } from '../../src/ui/components';
import { ChecklistSheet, type ChecklistEditing } from '../../src/ui/thread/ChecklistSheet';
import { ThreadList } from '../../src/ui/thread/ThreadList';
import {
  BottomSheet, haptic, KeyboardAwareScreen, PressableScale, useConfirm, useRefresh, useSnackbar, useSnackbarOffset,
} from '../../src/ui/ux';
import { Composer } from '../../src/ui/Composer';
import { useOffline } from '../../src/ui/OutboxProvider';
import { StatusStack } from '../../src/ui/StatusStack';
import { Viewer } from '../../src/ui/thread/Viewer';

type Header = Pick<CaseHeader, 'case_ref' | 'title' | 'insurer_name'>;

/** While the thread is open and online: messages, files and ticks are refreshed this often. */
const POLL_MS = 45_000;
/** After one of this case's items is stored (✓): fetch the server copy this soon (gap 6). */
const AFTER_DELIVERY_MS = 1_200;

// Thread = server messages (case_messages under RLS p_msg_field_r: this operator's cases, visibility 'all')
// with their files (evidence under RLS) merged with this case's outbox items by client_message_id
// (src/thread/model.ts). The thread is marked read whenever it is shown online (gap 9).
export default function Thread() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session } = useAuth();
  const me = session?.user.id ?? null;
  const [header, setHeader] = useState<Header | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [files, setFiles] = useState<ThreadFiles>({ files: [], staff_last_read_at: null });
  const [error, setError] = useState<string | null>(null);
  // false until the cache or the first fetch answered (skeleton instead of "No messages yet")
  const [loaded, setLoaded] = useState(false);
  const snackbar = useSnackbar();
  const confirm = useConfirm();
  const [composerH, setComposerH] = useState(0);
  useSnackbarOffset(composerH);
  const router = useRouter();
  const { outbox, snapshot, now, syncedAt, markSynced, setActiveThread, cache, delivery, confirmDelivered } = useOffline();
  const [clockId, setClockId] = useState<string | null>(null);
  const [checkOpen, setCheckOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [rows, setRows] = useState<ChecklistRow[]>([]);
  const [openTasks, setOpenTasks] = useState<OpenTaskRow[] | null>(null);
  const [completing, setCompleting] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [editMessage, setEditMessage] = useState<string | null>(null);
  const attemptRef = useRef<AddAttempt | null>(null);
  const [contextKey, setContextKey] = useState(0);
  // viewer / file sheet remember the row and file; what they show follows the live thread (new comments, labels)
  const [viewer, setViewer] = useState<{ rowKey: string; images: ThreadFile[]; start: number; n: number } | null>(null);
  const [fileSheet, setFileSheet] = useState<{ rowKey: string; file: ThreadFile } | null>(null);
  const { width, height } = useWindowDimensions();
  const { queue: comments, snapshot: commentSnap } = useComments();
  const filesRef = useRef(files.files);
  useEffect(() => { filesRef.current = files.files; }, [files.files]);

  // the thread is open: no "all sent" notification for it
  useEffect(() => {
    setActiveThread(id ?? null);
    return () => setActiveThread(null);
  }, [id, setActiveThread]);

  // cache first (works offline and after a restart), then refresh when online
  const loadChecklist = useCallback(async () => {
    if (!id) return;
    const fresh = await fetchChecklist(id);
    if (!fresh) return;
    setRows(fresh);
    void cache?.putChecklist(id, fresh);
    markSynced(`checklist:${id}`);
  }, [id, cache, markSynced]);

  useEffect(() => {
    if (!id || !cache) return;
    void (async () => {
      const [h, m, c, f] = await Promise.all([cache.getHeader(id), cache.getMessages(id), cache.getChecklist(id), cache.getFiles(id)]);
      if (h) setHeader((cur) => cur ?? h.data);
      if (m) {
        setMsgs((cur) => (cur.length > 0 ? cur : m.data));
        // offline too: what is on screen is read (the cached case list drops its badge)
        const mark = readMark(m.data);
        if (mark) void cache.markRead(id, mark);
      }
      if (c) setRows((cur) => (cur.length > 0 ? cur : c.data));
      if (f) setFiles((cur) => (cur.files.length > 0 ? cur : f.data));
      if (m && m.data.length > 0) setLoaded(true);
    })();
  }, [id, cache]);

  // messages + files + ticks; marks the thread read first so nothing fetched afterwards counts as unread
  const loading = useRef(false);
  const loadThread = useCallback(async () => {
    if (!id || loading.current) return;
    loading.current = true;
    try {
      await markThreadRead(id);
      const [fresh, f] = await Promise.all([fetchMessages(id), fetchThreadFiles(id, filesRef.current)]);
      if (!fresh) {
        setError('Could not load the messages.');
        return;
      }
      setError(null);
      const kept = trimMessages(fresh);
      setMsgs(kept);
      void cache?.putMessages(id, kept);
      const mark = readMark(kept);
      if (mark) void cache?.markRead(id, mark);
      if (f) {
        setFiles(f);
        void cache?.putFiles(id, f, kept);
      }
    } finally {
      loading.current = false;
      setLoaded(true);
    }
  }, [id, cache]);

  const load = useCallback(async () => {
    if (!id) return;
    const list = await fetchCaseList();
    const row = list?.find((r) => r.case_id === id);
    if (row) {
      const base = { case_ref: row.case_ref, title: row.title, insurer_name: row.insurer_name };
      const h = await fetchHeader(id, base);
      setHeader(h ?? base);
      if (h) { void cache?.putHeader(id, h); markSynced(id); }
    }
    await loadThread();
    void loadChecklist();
    const open = await fetchCaseOpenTasks(id);
    if (open) setOpenTasks(open);
  }, [id, cache, markSynced, loadChecklist, loadThread]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch on mount
  useEffect(() => { void load(); }, [load]);

  // refresh while open and online (new office messages, ✓✓ after labelling, blue ✓✓) and when the app comes back
  const online = snapshot.online;
  useEffect(() => {
    if (!online) return;
    const t = setInterval(() => { void loadThread(); }, POLL_MS);
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') void loadThread(); });
    return () => { clearInterval(t); sub.remove(); };
  }, [online, loadThread]);

  // gap 6: a sent item never leaves the screen. The provider keeps stored items the outbox has dropped (also
  // across leaving this screen and restarts) until a fetch here confirms them; tracking the live snapshot
  // again in render closes the one-render gap before the provider's effect runs.
  const caseItems = useMemo(() => snapshot.items.filter((i) => i.case_id === id), [snapshot.items, id]);
  const tracked = useMemo(() => trackDelivery(delivery, snapshot.items, new Set()), [delivery, snapshot.items]);
  const [storedSeen, setStoredSeen] = useState<{ stored: ReadonlySet<string> }>({ stored: new Set() });
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!newlyStored(storedSeen, caseItems)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- remembers which items were already stored
    setStoredSeen({ stored: new Set(caseItems.filter((i) => i.message_id !== null).map((i) => i.client_message_id)) });
    if (!refetchTimer.current) {
      refetchTimer.current = setTimeout(() => { refetchTimer.current = null; void loadThread(); }, AFTER_DELIVERY_MS);
    }
  }, [caseItems, storedSeen, loadThread]);
  useEffect(() => () => { if (refetchTimer.current) clearTimeout(refetchTimer.current); }, []);

  // D54: a comment of this case was sent → fetch soon so it shows from the server; fetched ones leave the queue
  const sentSeen = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const sent = newlySentComments(sentSeen.current, commentSnap.comments, id ?? '');
    if (!sent) return;
    sentSeen.current = new Set(sent);
    if (!refetchTimer.current) {
      refetchTimer.current = setTimeout(() => { refetchTimer.current = null; void loadThread(); }, AFTER_DELIVERY_MS);
    }
  }, [commentSnap.comments, id, loadThread]);
  useEffect(() => {
    const ids = serverCommentIds(files.files);
    if (ids.size > 0) void comments?.confirm(ids);
  }, [files.files, comments]);

  const send = { online, paused: snapshot.paused, next_retry_at: snapshot.next_retry_at };
  const thread = useMemo(
    () => mergeThread({ server: msgs, files: files.files, outbox: deliveryItems(tracked, id), me, staffLastReadAt: files.staff_last_read_at, send, now }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `send` is rebuilt from these snapshot fields
    [msgs, files, tracked, me, online, snapshot.paused, snapshot.next_retry_at, now],
  );
  // rows already on screen keep their order through the outbox → server hand-over (no jumps)
  const [order, setOrder] = useState<string[]>([]);
  const ordered = useMemo(() => {
    const byKey = new Map(thread.map((r) => [r.key, r] as const));
    return stableOrder(order, thread).map((k) => byKey.get(k)).filter((r): r is ThreadRow => !!r);
  }, [order, thread]);
  useEffect(() => {
    const keys = ordered.map((r) => r.key);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- remembers the display order
    if (keys.length !== order.length || keys.some((k, i) => k !== order[i])) setOrder(keys);
  }, [ordered, order]);
  // the state text ("Sent", "Processed", …) shows on items still on the phone and on the newest own message
  const lastOwnKey = useMemo(() => [...ordered].reverse().find((r) => r.mine && r.kind !== 'system')?.key ?? null, [ordered]);

  // server copies fetched with all their files: the provider stops keeping those items
  useEffect(() => {
    const ids = confirmedIds(thread);
    if (ids.length > 0) confirmDelivered(ids);
  }, [thread, confirmDelivered]);

  const waiting = caseItems.filter((i) => ['queued', 'uploading', 'held'].includes(i.state));
  const clockItem = waiting.find((i) => i.client_message_id === clockId) ?? null;
  const clockReason = thread.find((r) => r.clientMessageId === clockId)?.status ?? null;
  const check = checklistView(rows, caseItems, snapshot.online, syncedAt[`checklist:${id}`] ?? null, now);
  const doneItems = taskDoneMenuItems(openTasks, snapshot.online);
  // a bubble is at most 84 % of the screen; minus its padding and border
  const gridWidth = Math.floor(width * 0.84) - 22;

  const openImage = useCallback((row: ThreadRow, index: number) => setViewer((v) => ({ rowKey: row.key, images: row.images, start: index, n: (v?.n ?? 0) + 1 })), []);
  const openFile = useCallback((row: ThreadRow, file: ThreadFile) => setFileSheet({ rowKey: row.key, file }), []);
  const liveRow = (key: string) => thread.find((r) => r.key === key);
  const viewerImages = viewer ? liveRow(viewer.rowKey)?.images ?? viewer.images : [];
  const sheetFile = fileSheet ? liveRow(fileSheet.rowKey)?.others.find((f) => f.key === fileSheet.file.key) ?? fileSheet.file : null;
  const infoFor = useCallback((f: ThreadFile) => fileInfoView(f, commentSnap, me, now), [commentSnap, me, now]);
  const commentActions = useMemo<CommentActions>(() => ({
    onSend: async (f, body) => {
      if (!f.evidenceId || !id) return NOT_SENT_COMMENT_TEXT;
      if (!comments) return 'Comments are not ready yet. Try again in a moment.';
      const r = await comments.add({ case_id: id, evidence_id: f.evidenceId, body });
      return r.ok ? null : r.error;
    },
    onRetry: () => { void comments?.sendNow(id); },
    onRemove: (cid) => {
      void confirm({
        title: 'Remove this comment?', body: 'It was not sent and will be deleted from this phone.',
        confirmLabel: 'Remove', cancelLabel: 'Keep', tone: 'danger',
      }).then((ok) => { if (ok) void comments?.remove(cid); });
    },
    // offline the comment waits on the phone: say so once (online its line shows "Sending…")
    savedNote: () => (online ? null : 'Comment saved · will send when online'),
  }), [comments, id, confirm, online]);
  const openPending = useCallback((cid: string) => setClockId(cid), []);
  const retry = useCallback(() => { void outbox?.sendNow(id); }, [outbox, id]);
  const refresh = useRefresh(async () => {
    if (!snapshot.online) {
      snackbar.show({ message: 'Offline · showing what is saved on this phone', kind: 'info' });
      return;
    }
    await load();
  });

  // "Mark task done": online only (never queued), confirmed first; afterwards the thread, the composer's task and the
  // cached case list are refreshed so the case shows under Completed when nothing is left open.
  async function finishTask(taskId: string) {
    setCompleting(true);
    const error = await completeTask(taskId);
    const left = await fetchCaseOpenTasks(id ?? '');
    setCompleting(false);
    const outcome = taskDoneOutcome(error, left?.length ?? 0);
    if (outcome.kind === 'done') {
      if (left) setOpenTasks(left);
      setContextKey((k) => k + 1);
      // the success haptic comes with the snackbar
      snackbar.show({ message: `${outcome.title}. ${outcome.text}`, kind: 'success' });
      void load();
      const list = await fetchCaseList();
      if (list) void cache?.putList(list);
      return;
    }
    // refusals and lost connections need reading: a dialog, with the error haptic
    haptic.error();
    Alert.alert(outcome.title, outcome.text);
  }

  // Operator-added checklist items (D57): online only, never queued. The client item id is kept for retries of the
  // same text, so a lost answer cannot add the item twice.
  const addTarget = addTargets(openTasks)[0] ?? null;
  const openTaskIds = useMemo(() => new Set((openTasks ?? []).map((t) => t.id)), [openTasks]);
  async function afterEdit() {
    await loadChecklist();
    const fresh = await fetchChecklist(id ?? '');
    if (fresh) void cache?.putChecklist(id ?? '', fresh);
  }
  async function addItem(text: string): Promise<boolean> {
    setEditMessage(null);
    if (!snapshot.online) { setEditMessage(ADD_OFFLINE_TEXT); return false; }
    const problem = itemTextProblem(text);
    if (problem) { setEditMessage(problem); return false; }
    if (!addTarget || editBusy) return false;
    attemptRef.current = addAttempt(attemptRef.current, text, newUuid);
    setEditBusy(true);
    const outcome = addItemOutcome(await addChecklistItem(addTarget.id, attemptRef.current.text, attemptRef.current.id));
    if (outcome.kind === 'ok') {
      attemptRef.current = null;
      await afterEdit();
    } else {
      setEditMessage(outcome.text);
    }
    setEditBusy(false);
    return outcome.kind === 'ok';
  }
  async function askRemove(itemId: string, text: string): Promise<boolean> {
    if (editBusy) return false;
    setEditMessage(null);
    if (!snapshot.online) { setEditMessage(REMOVE_OFFLINE_TEXT); return false; }
    const ok = await confirm({
      title: REMOVE_CONFIRM.title, body: `"${text}"\n\n${REMOVE_CONFIRM.body}`,
      confirmLabel: REMOVE_CONFIRM.confirm, cancelLabel: REMOVE_CONFIRM.cancel, tone: 'danger',
    });
    if (!ok) return false;
    setEditBusy(true);
    const outcome = removeItemOutcome(await removeChecklistItem(itemId));
    if (outcome.kind === 'ok') await afterEdit();
    setEditBusy(false);
    if (outcome.kind === 'error') { haptic.error(); setEditMessage(`${outcome.title}. ${outcome.text}`); return false; }
    return true;
  }
  const rowById = new Map(rows.map((r) => [r.checklist_item_id, r]));
  const editing: ChecklistEditing = {
    canAdd: addTarget !== null, busy: editBusy, message: editMessage, onAdd: addItem, onRemove: askRemove, clearMessage: () => setEditMessage(null),
    rowInfo: (rid) => {
      const r = rowById.get(rid);
      return { addedByYou: r ? isAddedByYou(r, me) : false, removable: r ? canRemoveItem(r, me, openTaskIds) : false };
    },
  };

  function askTaskDone(taskId: string) {
    setMenuOpen(false);
    if (completing) return;
    if (!snapshot.online) {
      Alert.alert(OFFLINE_TITLE, OFFLINE_TEXT);
      return;
    }
    const t = openTasks?.find((x) => x.id === taskId);
    if (!t) return;
    const waitingFiles = waiting.reduce((n, w) => n + w.files.length, 0);
    const c = taskDoneConfirm(t, { waitingFiles, checklist: rows });
    // required items missing or files still on the phone: amber confirm (warning haptic); never a block
    const careful = checklistProgress(check.rows).requiredMissing > 0 || waitingFiles > 0;
    void confirm({ title: c.title, body: c.body, confirmLabel: c.confirm, cancelLabel: c.cancel, tone: careful ? 'warning' : 'default' })
      .then((ok) => { if (ok) void finishTask(taskId); });
  }

  const menuRow = { minHeight: 56, justifyContent: 'center' as const, paddingHorizontal: 4 };
  return (
    <KeyboardAwareScreen
      scroll={false}
      footer={id ? (
        <View onLayout={(e) => setComposerH(Math.round(e.nativeEvent.layout.height))}>
          <Composer caseId={id} refreshKey={contextKey} />
        </View>
      ) : null}
    >
      <StatusStack />
      <Stack.Screen options={{
        title: header?.case_ref ?? 'Case',
        headerRight: () => (
          <PressableScale
            onPress={() => setMenuOpen(true)} haptic="light" accessibilityRole="button" accessibilityLabel="Case menu"
            accessibilityHint="Checklist, mark task done, outbox"
            style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ fontSize: 28, color: colors.text }}>⋮</Text>
          </PressableScale>
        ),
      }} />
      <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
        <Text style={s.title} accessibilityRole="header">{header?.title ?? header?.case_ref ?? ''}</Text>
        {header ? <Text style={s.muted}>{header.insurer_name}</Text> : null}
        <Fresh {...freshnessView(syncedAt[id ?? ''], now)} />
      </View>
      {error ? <Text style={[s.error, { marginHorizontal: 16, marginTop: 0 }]} accessibilityLiveRegion="polite">{error}</Text> : null}
      <ThreadList
        caseId={id ?? ''} rows={ordered} now={now} width={gridWidth} online={online} lastOwnKey={lastOwnKey}
        loading={!loaded} refreshing={refresh.refreshing} onRefresh={refresh.onRefresh}
        onOpenImage={openImage} onOpenFile={openFile} onPending={openPending} onRetry={retry}
      />
      <ClockSheet
        view={clockItem ? clockSheetView(clockItem, now, clockReason) : null}
        onSend={() => { void outbox?.sendNow(id); setClockId(null); }}
        onOutbox={() => { setClockId(null); router.push('/outbox'); }}
        onClose={() => setClockId(null)}
      />
      <BottomSheet visible={menuOpen} onClose={() => setMenuOpen(false)} title={header?.case_ref ?? 'Case'}>
        <PressableScale
          onPress={() => { setMenuOpen(false); setCheckOpen(true); void loadChecklist(); }}
          scaleTo={1} accessibilityRole="button" style={menuRow}
        >
          <Text style={[s.text, { fontWeight: '600' }]}>{checklistMenuLabel(rows)}</Text>
        </PressableScale>
        {doneItems.map((d) => (
          <PressableScale
            key={d.taskId} onPress={() => askTaskDone(d.taskId)} disabled={completing} scaleTo={1}
            accessibilityRole="button" accessibilityState={{ disabled: completing, busy: completing }}
            accessibilityHint={online ? 'Asks first' : 'Needs a connection'}
            style={[menuRow, { borderTopWidth: 1, borderTopColor: colors.border }]}
          >
            <Text style={[s.text, { fontWeight: '600', color: completing ? colors.muted : colors.text }]}>
              {completing ? 'Marking done…' : d.label}
            </Text>
            {!online && !completing ? <Text style={[s.muted, { fontSize: 14 }]}>Needs a connection</Text> : null}
          </PressableScale>
        ))}
        <PressableScale
          onPress={() => { setMenuOpen(false); router.push('/outbox'); }} scaleTo={1}
          accessibilityRole="button" style={[menuRow, { borderTopWidth: 1, borderTopColor: colors.border }]}
        >
          <Text style={[s.text, { fontWeight: '600' }]}>{threadOutboxLabel(snapshot.items)}</Text>
        </PressableScale>
      </BottomSheet>
      <ChecklistSheet
        view={checkOpen ? check : null} online={online} editing={editing}
        onClose={() => { setCheckOpen(false); setEditMessage(null); }}
      />
      {viewer ? (
        <Viewer key={viewer.n} images={viewerImages} start={viewer.start} online={online} onClose={() => setViewer(null)} info={infoFor} actions={commentActions} />
      ) : null}
      {fileSheet ? (
        <FileInfoSheet key={fileSheet.file.key} file={sheetFile} view={sheetFile ? infoFor(sheetFile) : null} actions={commentActions}
          onClose={() => setFileSheet(null)} maxHeight={Math.round(height * 0.45)} />
      ) : null}
    </KeyboardAwareScreen>
  );
}
