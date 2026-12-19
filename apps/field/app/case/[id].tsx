import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, BackHandler, Linking, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { useAuth } from '../../src/auth';
import type { CaseHeader, Msg, ThreadFiles } from '../../src/cache/caseCache';
import {
  addChecklistItem, completeTask, removeChecklistItem, fetchCaseList, fetchCaseTasks, fetchChecklist, fetchHeader, fetchMessages,
  fetchTaskUploadCount, fetchThreadFiles, markThreadRead, fetchSharedFiles, fetchFileLink,
} from '../../src/cache/fetch';
import { trimMessages } from '../../src/cache/logic';
import { drafts } from '../../src/capture/draft';
import { attachState } from '../../src/capture/context';
import { NO_TASK_TEXT } from '../../src/capture/item';
import { useCaptureContext } from '../../src/capture/useCaptureContext';
import {
  confirmedIds, deliveryItems, mergeThreadWithHidden, newlyStored, readMark, sharedThreadFiles, stableOrder, trackDelivery, type ServerFile,
  type ThreadFile, type ThreadRow,
} from '../../src/thread/model';
import { useDeletes } from '../../src/deletes/useDeletes';
import {
  deleteConfirm, deletedList, deletedRowLabel, deletedSnack, newlyDoneDeletes, phoneDeletedIds, serverDeletedIds,
} from '../../src/ui-logic/fileDelete';
import { Icon } from '../../src/ui/Icon';
import { caseInfoMenuLabel, caseInfoView, LINK_FAILED, LINK_OFFLINE, openWith, sharedFileInfo } from '../../src/ui-logic/caseInfo';
import { CaseInfoSheet } from '../../src/ui/case/CaseInfoSheet';
import { usePayments } from '../../src/payments/usePayments';
import { casePayment } from '../../src/ui-logic/payments';
import { colors, space, typo } from '../../src/theme';
import {
  anyChecking, defaultTab, doneIsPrimary, dueChip, groupChecklist, isOpenTask, itemsLeftNotice, rowsForTask, stepTask, switchDots,
  tabMemory, taskFacts, taskSwitch, unreadCount, type CaseTab, type TaskDetails, type TaskLeft,
} from '../../src/ui-logic/caseScreen';
import { checklistView, clockSheetView, freshnessView, type ChecklistRow } from '../../src/ui-logic/offline';
import { progressSummaryFromRows } from '../../src/ui-logic/progressSummary';
import { statusLine, syncCard } from '../../src/ui-logic/statusLine';
import { OFFLINE_TEXT, OFFLINE_TITLE, taskDoneConfirm, taskDoneGate, uploadCountFor, taskDoneMenuItems, taskDoneOutcome } from '../../src/ui-logic/taskDone';
import {
  ADD_OFFLINE_TEXT, REMOVE_CONFIRM, REMOVE_OFFLINE_TEXT, addAttempt, addItemOutcome, canRemoveItem,
  isAddedByYou, itemTextProblem, removeItemOutcome, type AddAttempt,
} from '../../src/ui-logic/checklistEdit';
import { newUuid } from '../../src/outbox/runtime';
import { threadOutboxLabel } from '../../src/ui-logic/threadMenu';
import { fileInfoView, newlySentComments, NOT_SENT_COMMENT_TEXT } from '../../src/ui-logic/fileInfo';
import { useComments } from '../../src/comments/useComments';
import { serverCommentIds } from '../../src/thread/info';
import { FileInfoSheet, type CommentActions } from '../../src/ui/thread/FileInfo';
import { ClockSheet } from '../../src/ui/components';
import { CaseBottomBar } from '../../src/ui/case/CaseBottomBar';
import { ChecklistTab, type ChecklistEditing } from '../../src/ui/case/ChecklistTab';
import { ItemsLeftLine } from '../../src/ui/case/ItemsLeftLine';
import { TaskCard } from '../../src/ui/case/TaskCard';
import { ThreadList } from '../../src/ui/thread/ThreadList';
import {
  Banner, BottomSheet, haptic, IconButton, KeyboardAwareScreen, PressableScale, Segmented, StatusLine, useConfirm, useKeyboard, useRefresh, useSnackbar,
  useSnackbarOffset,
} from '../../src/ui/ux';
import { HeaderTitle } from '../../src/ui/AppHeader';
import { Composer } from '../../src/ui/Composer';
import { useOffline } from '../../src/ui/OutboxProvider';
import { Viewer } from '../../src/ui/thread/Viewer';
import { PdfSelectionContext, type PdfSelectionState } from '../../src/ui/thread/PdfSelection';
import { PdfRows, PdfSelectionBar, PdfSheet } from '../../src/ui/thread/PdfUi';
import { usePdfRequests, useCasePdfJobs } from '../../src/pdfs/usePdfRequests';
import { finishedRequestIds, pdfRows } from '../../src/pdfs/rows';
import { commonChecklistItem, isSelectable, toggle as togglePage } from '../../src/pdfs/selection';
import { buildRecordings, finalRecordingIds, groupRecordingRows, type RecordingView } from '../../src/recording/group';
import { useCrops, useRetained } from '../../src/recording/hooks';
import { canCrop, deleteRecordingConfirm, deleteRecordingIds } from '../../src/ui-logic/recording';
import type { RecordingActions } from '../../src/ui/thread/ThreadList';

type Header = Pick<CaseHeader, 'case_ref' | 'title' | 'insurer_name' | 'claim_no'> & Partial<CaseHeader>;

/** While the case is open and online: messages, files and ticks are refreshed this often. */
const POLL_MS = 45_000;
/** After one of this case's items is stored (✓): fetch the server copy this soon (gap 6). */
const AFTER_DELIVERY_MS = 1_200;
/** While files reached the office but their item has no tick yet ("sent · checking"): re-read the checklist this often. */
const CHECKING_POLL_MS = 8_000;

// Case screen (docs/16 "Case screen"): "What do I still have to capture?". Header, task card, then two tabs:
// Checklist (REQUIRED / OPTIONAL / DONE with Shoot per item, D41 ticks) and Messages (thread + composer).
// The checklist belongs to a task: the card, checklist and progress show one task (the current one = latest open task
// the operator holds; "Task 1 of 2" switches when they hold several), never a merged list (caseScreen taskSwitch).
// On the Checklist tab the card scrolls away with the list and the tabs stay pinned; on Messages the card is one line.
// Thread = server messages (case_messages under RLS p_msg_field_r: this operator's cases, visibility 'all')
// with their files (evidence under RLS) merged with this case's outbox items by client_message_id
// (src/thread/model.ts). The thread is marked read whenever the Messages tab is shown online (gap 9).
export default function CaseScreen() {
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
  const [footerH, setFooterH] = useState(0);
  useSnackbarOffset(footerH);
  const router = useRouter();
  const keyboard = useKeyboard();
  const {
    outbox, snapshot, now, syncedAt, markSynced, setActiveThread, cache, delivery, confirmDelivered, guardCapture, prompt, dismissPrompt,
  } = useOffline();
  const [clockId, setClockId] = useState<string | null>(null);
  // D81: insurer files the office shared with this operator, shown in the Case info sheet (header title / menu)
  const [shared, setShared] = useState<ServerFile[]>([]);
  const sharedRef = useRef<ServerFile[]>([]);
  useEffect(() => { sharedRef.current = shared; }, [shared]);
  const [infoOpen, setInfoOpen] = useState(false);
  // D93: own payment / agreed fee on this case, a row in Case info (online only)
  const pay = usePayments({ caseId: id, withFees: true });
  const payRow = useMemo(() => casePayment(id, pay.payments, pay.fees), [id, pay.payments, pay.fees]);
  const reloadPay = pay.reload;
  const [menuOpen, setMenuOpen] = useState(false);
  const [rows, setRows] = useState<ChecklistRow[]>([]);
  const [checkLoaded, setCheckLoaded] = useState(false);
  const [tasks, setTasks] = useState<TaskDetails[] | null>(null);
  // false until the tasks came from the cache or a fetch was tried (no checklist is shown before its task is known)
  const [tasksKnown, setTasksKnown] = useState(false);
  // the task the operator switched to ("Task 1 of 2"); null = the current task
  const [chosenTaskId, setChosenTaskId] = useState<string | null>(null);
  const sw = useMemo(() => taskSwitch(tasks, chosenTaskId), [tasks, chosenTaskId]);
  const prevTaskId = stepTask(sw, -1);
  const nextTaskId = stepTask(sw, 1);
  const switchLabel = sw.label;
  const task = sw.task;
  const taskOpen = isOpenTask(task);
  const [completing, setCompleting] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [editMessage, setEditMessage] = useState<string | null>(null);
  const attemptRef = useRef<AddAttempt | null>(null);
  const [contextKey, setContextKey] = useState(0);
  // viewer / file sheet remember the row and file; what they show follows the live thread (new comments, labels)
  const [viewer, setViewer] = useState<{ rowKey: string | null; images: ThreadFile[]; start: number; n: number } | null>(null);
  const [fileSheet, setFileSheet] = useState<{ rowKey: string; file: ThreadFile } | null>(null);
  const { width, height } = useWindowDimensions();
  const { queue: comments, snapshot: commentSnap } = useComments();
  const { queue: deletes, snapshot: deleteSnap } = useDeletes();
  const filesRef = useRef(files.files);
  useEffect(() => { filesRef.current = files.files; }, [files.files]);
  // D86: crop saves and cut jobs known so far (kept when their read fails)
  const recStatesRef = useRef(files.recordings ?? []);
  useEffect(() => { recStatesRef.current = files.recordings ?? []; }, [files.recordings]);
  const { queue: cropQueue, snapshot: cropSnap } = useCrops();
  const { store: retained, paths: retainedPaths } = useRetained();
  // photos go to the shown task when the operator switched between several open ones (else the context's latest open task)
  const captureTaskId = sw.count > 1 && taskOpen && task ? task.id : undefined;
  const { ctx } = useCaptureContext(id ?? '', captureTaskId, contextKey);
  const attach = attachState(ctx, NO_TASK_TEXT);

  // tab: the one chosen earlier this session, else decided once the checklist is known (caseScreen.defaultTab)
  const [tab, setTabState] = useState<CaseTab | null>(() => (id ? tabMemory.get(id) : null));
  const tabRef = useRef(tab);
  useEffect(() => { tabRef.current = tab; }, [tab]);
  // unread dot on Messages: newest message time shown on this phone (local reads), else the case list's count
  const [readAt, setReadAt] = useState<string | null>(null);
  const [listUnread, setListUnread] = useState(0);

  // the case is open: no "all sent" notification for it
  useEffect(() => {
    setActiveThread(id ?? null);
    return () => setActiveThread(null);
  }, [id, setActiveThread]);

  // cache first (works offline and after a restart), then refresh when online
  const loadChecklist = useCallback(async () => {
    if (!id) return;
    const fresh = await fetchChecklist(id);
    setCheckLoaded(true);
    if (!fresh) return;
    setRows(fresh);
    void cache?.putChecklist(id, fresh);
    markSynced(`checklist:${id}`);
  }, [id, cache, markSynced]);

  useEffect(() => {
    if (!id || !cache) return;
    void (async () => {
      const [h, m, c, f, t, reads, list] = await Promise.all([
        cache.getHeader(id), cache.getMessages(id), cache.getChecklist(id), cache.getFiles(id), cache.getTasks(id), cache.getReads(), cache.getList(),
      ]);
      if (h) setHeader((cur) => cur ?? h.data);
      if (m) setMsgs((cur) => (cur.length > 0 ? cur : m.data));
      if (c) {
        setRows((cur) => (cur.length > 0 ? cur : c.data));
        setCheckLoaded(true);
      }
      if (f) setFiles((cur) => (cur.files.length > 0 ? cur : f.data));
      if (t) {
        setTasks((cur) => cur ?? t.data);
        setTasksKnown(true);
      }
      setReadAt((cur) => cur ?? reads[id] ?? null);
      setListUnread(list?.data.find((r) => r.case_id === id)?.unread_count ?? 0);
      if (m && m.data.length > 0) setLoaded(true);
    })();
  }, [id, cache]);

  /** What is on screen in the Messages tab is read: on the server (online) and on this phone (offline too). */
  const markRead = useCallback((list: readonly Msg[], online: boolean) => {
    if (!id) return;
    const mark = readMark(list);
    if (online) void markThreadRead(id);
    if (!mark) return;
    setReadAt((cur) => (cur && Date.parse(cur) >= Date.parse(mark) ? cur : mark));
    void cache?.markRead(id, mark);
  }, [id, cache]);

  // messages + files + ticks; on the Messages tab the thread is marked read first so nothing fetched afterwards counts as unread
  const loading = useRef(false);
  const loadThread = useCallback(async () => {
    if (!id || loading.current) return;
    loading.current = true;
    try {
      if (tabRef.current === 'messages') await markThreadRead(id);
      const [fresh, f] = await Promise.all([fetchMessages(id), fetchThreadFiles(id, filesRef.current, recStatesRef.current)]);
      if (!fresh) {
        setError('Could not load the messages.');
        return;
      }
      setError(null);
      const kept = trimMessages(fresh);
      setMsgs(kept);
      void cache?.putMessages(id, kept);
      if (tabRef.current === 'messages') {
        const mark = readMark(kept);
        if (mark) {
          setReadAt(mark);
          void cache?.markRead(id, mark);
        }
      }
      if (f) {
        setFiles(f);
        void cache?.putFiles(id, f, kept);
      }
    } finally {
      loading.current = false;
      setLoaded(true);
    }
  }, [id, cache]);

  const loadShared = useCallback(async () => {
    if (!id) return;
    const s = await fetchSharedFiles(id, sharedRef.current);
    if (!s) return;
    setShared(s);
    void cache?.putShared(id, s);
  }, [id, cache]);
  useEffect(() => {
    if (!id || !cache) return;
    void cache.getShared(id).then((s) => { if (s) setShared((cur) => (cur.length > 0 ? cur : s.data)); });
  }, [id, cache]);

  const loadTasks = useCallback(async () => {
    if (!id) return null;
    const t = await fetchCaseTasks(id);
    if (t) {
      setTasks(t);
      void cache?.putTasks(id, t);
    }
    setTasksKnown(true);
    return t;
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
    await Promise.all([loadThread(), loadChecklist(), loadTasks(), loadShared()]);
  }, [id, cache, markSynced, loadChecklist, loadThread, loadTasks, loadShared]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch on mount
  useEffect(() => { void load(); }, [load]);

  // refresh while open and online (new office messages, ✓✓ after labelling, blue ✓✓, ticks) and when the app comes back
  const online = snapshot.online;
  useEffect(() => {
    if (!online) return;
    const t = setInterval(() => { void loadThread(); void loadChecklist(); }, POLL_MS);
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') { void loadThread(); void loadChecklist(); } });
    return () => { clearInterval(t); sub.remove(); };
  }, [online, loadThread, loadChecklist]);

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
      // the server copy and, for checklist items, the tick (D41: the category label is set when the file is stored)
      refetchTimer.current = setTimeout(() => { refetchTimer.current = null; void loadThread(); void loadChecklist(); }, AFTER_DELIVERY_MS);
    }
  }, [caseItems, storedSeen, loadThread, loadChecklist]);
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

  // D80: a delete of this case reached the server → fetch soon (checklist counts, "Deleted by me"); fetched ones leave the queue
  const doneSeen = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const done = newlyDoneDeletes(doneSeen.current, deleteSnap.deletes, id ?? '');
    if (!done) return;
    doneSeen.current = new Set(done);
    if (!refetchTimer.current) {
      refetchTimer.current = setTimeout(() => { refetchTimer.current = null; void loadThread(); void loadChecklist(); }, AFTER_DELIVERY_MS);
    }
  }, [deleteSnap.deletes, id, loadThread, loadChecklist]);
  useEffect(() => {
    const ids = serverDeletedIds(files.files);
    if (ids.size > 0) void deletes?.confirm(ids);
  }, [files.files, deletes]);
  const deletedHere = useMemo(() => phoneDeletedIds(deleteSnap.deletes, id ?? ''), [deleteSnap.deletes, id]);
  // D86: crop saves read back from the server leave the phone's queue; kept parts of finished recordings are released
  useEffect(() => {
    const states = files.recordings ?? [];
    const ids = new Set(states.map((r) => r.client_crop_id).filter((x): x is string => !!x));
    if (ids.size > 0) void cropQueue?.confirm(ids);
  }, [files.recordings, cropQueue]);
  const deletedCount = useMemo(() => deletedList(files.files, me, deleteSnap.deletes, id ?? '').length, [files.files, me, deleteSnap.deletes, id]);

  const send = { online, paused: snapshot.paused, next_retry_at: snapshot.next_retry_at };
  const merged = useMemo(
    () => mergeThreadWithHidden({
      server: msgs, files: files.files, outbox: deliveryItems(tracked, id), me, staffLastReadAt: files.staff_last_read_at, send, now,
      compressing: snapshot.compressing, // D74: "Compressing 45 %" on a video still on the phone
      deleted: deletedHere, // D80: deleted on this phone, maybe not on the server yet
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `send` is rebuilt from these snapshot fields
    [msgs, files, tracked, me, online, snapshot.paused, snapshot.next_retry_at, snapshot.compressing, now, deletedHere],
  );
  // D86: the parts of a recording show as one row (src/recording/group)
  const recordings = useMemo(() => buildRecordings({
    files: files.files, outbox: deliveryItems(tracked, id), states: files.recordings ?? [],
    saves: cropSnap.saves.filter((c) => c.case_id === id), retained: retainedPaths, deleted: deletedHere,
  }), [files, tracked, id, cropSnap.saves, retainedPaths, deletedHere]);
  const thread = useMemo(() => groupRecordingRows(merged.rows, recordings), [merged.rows, recordings]);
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
    const ids = [...confirmedIds(merged.rows), ...merged.hidden];
    if (ids.length > 0) confirmDelivered(ids);
  }, [merged, confirmDelivered]);

  // ---------------------------------------------------------------- checklist, task card, tabs
  // one task's items only (v_case_checklist has a row per item per task)
  const shownTaskId = task?.id ?? null;
  const taskRows = useMemo(() => rowsForTask(rows, shownTaskId), [rows, shownTaskId]);
  const check = checklistView(taskRows, caseItems, online, syncedAt[`checklist:${id}`] ?? null, now);
  const states = useMemo(() => new Map(check.rows.map((r) => [r.id, r.state] as const)), [check.rows]);
  const threadFiles = useMemo(() => thread.flatMap((r) => [...r.images, ...r.others]), [thread]);
  const threadImages = useMemo(() => thread.flatMap((r) => r.images), [thread]);
  const caseDelivery = useMemo(() => deliveryItems(tracked, id), [tracked, id]);
  const groups = useMemo(
    () => groupChecklist(taskRows, states, caseDelivery, threadFiles, online),
    [taskRows, states, caseDelivery, threadFiles, online],
  );
  const progress = progressSummaryFromRows(check.rows);
  // items not ticked yet on each open task: dots on the task arrows and the notice on the Messages tab
  const leftByTask = useMemo(() => {
    const m = new Map<string, TaskLeft>();
    if (!checkLoaded) return m;
    for (const t of sw.open) {
      const p = progressSummaryFromRows(checklistView(rowsForTask(rows, t.id), caseItems, online, null, now).rows);
      m.set(t.id, { left: p.left, requiredLeft: p.requiredLeft });
    }
    return m;
  }, [checkLoaded, sw.open, rows, caseItems, online, now]);
  const dots = switchDots(sw, leftByTask);
  const leftNotice = itemsLeftNotice(sw, leftByTask);
  const openTasks = useMemo(() => (tasks ? tasks.filter((t) => t.status === 'pending' || t.status === 'in_progress') : null), [tasks]);
  const openTaskSet = useMemo(() => new Set((openTasks ?? []).map((t) => t.id)), [openTasks]);
  useEffect(() => {
    if (!retained) return;
    const finals = finalRecordingIds(recordings, files.recordings ?? []);
    if (finals.size > 0) void retained.sweep(null, finals);
  }, [retained, recordings, files.recordings]);
  const recordingActions = useMemo<RecordingActions>(() => ({
    canCrop: (v: RecordingView) => canCrop(v, openTaskSet),
    onCrop: (v: RecordingView) => { router.push({ pathname: '/crop', params: { caseId: id ?? '', recordingId: v.id } }); },
    deletable: (v: RecordingView) => deleteRecordingIds(v) !== null,
    onDelete: (v: RecordingView) => {
      const ids = deleteRecordingIds(v);
      if (!ids || !id) return;
      const c = deleteRecordingConfirm(v);
      void confirm({ title: c.title, body: c.body, confirmLabel: c.confirm, cancelLabel: c.cancel, tone: 'danger' }).then(async (ok) => {
        if (!ok) return;
        if (!deletes) { snackbar.show({ message: 'Not ready yet. Try again in a moment.', kind: 'warning' }); return; }
        for (const evidenceId of ids) {
          const r = await deletes.add({ case_id: id, evidence_id: evidenceId });
          if (!r.ok) { snackbar.show({ message: r.error, kind: 'warning' }); return; }
        }
        snackbar.show({ message: online ? 'Recording deleted' : 'Recording deleted on this phone · the office is told when online', kind: 'success' });
      });
    },
  }), [openTaskSet, router, id, confirm, deletes, snackbar, online]);

  // ---------------------------------------------------------------- D83 PDF from sent photos
  const pdfTaskId = taskOpen && task ? task.id : null;
  const [pdfSel, setPdfSel] = useState<string[] | null>(null);
  const [pdfSheet, setPdfSheet] = useState(false);
  const { queue: pdfQueue, snapshot: pdfSnap } = usePdfRequests();
  const threadClientIds = useMemo(() => new Set(ordered.map((r) => r.clientMessageId).filter((x): x is string => !!x)), [ordered]);
  const pdfKey = pdfSnap.requests.map((r) => r.client_request_id + r.state).join() + ordered.length;
  const { jobs: pdfJobs, retry: retryPdf } = useCasePdfJobs(id ?? null, pdfKey, online);
  const pdfFiles = useMemo(() => {
    const m = new Map<string, ThreadFile>();
    for (const r of ordered) for (const f of r.images) if (f.evidenceId) m.set(f.evidenceId, f);
    return m;
  }, [ordered]);
  const pdfSelectable = useMemo(() => {
    const ok = new Set<string>();
    for (const r of ordered) for (const f of r.images) if (f.evidenceId && isSelectable(f, r, pdfTaskId)) ok.add(f.evidenceId);
    return ok;
  }, [ordered, pdfTaskId]);
  // a photo deleted (D80) or withdrawn while chosen leaves the selection
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- keeps the selection to pages that can still be used
    setPdfSel((cur) => (cur && cur.some((x) => !pdfSelectable.has(x)) ? cur.filter((x) => pdfSelectable.has(x)) : cur));
  }, [pdfSelectable]);
  const pdfSelection = useMemo<PdfSelectionState>(() => ({
    active: pdfSel !== null,
    selected: pdfSel ?? [],
    selectable: pdfSelectable,
    start: (eid) => { setPdfSel([eid]); },
    toggle: (eid) => { setPdfSel((cur) => togglePage(cur ?? [], eid)); },
  }), [pdfSel, pdfSelectable]);
  const pdfItemOf = useMemo(() => new Map([...pdfFiles].map(([k, f]) => [k, f.checklistItemId ?? null] as const)), [pdfFiles]);
  const pdfRowsView = useMemo(() => pdfRows(id ?? String(), pdfSnap.requests, pdfJobs, threadClientIds, online),
    [id, pdfSnap.requests, pdfJobs, threadClientIds, online]);
  // the phone's copies of requests the server finished with are no longer needed
  useEffect(() => {
    if (pdfQueue) void pdfQueue.confirm(finishedRequestIds(pdfJobs, threadClientIds));
  }, [pdfQueue, pdfJobs, threadClientIds]);
  // selection ends with the task / tab; Android back leaves it
  const [pdfSelTask, setPdfSelTask] = useState(pdfTaskId);
  if (pdfSelTask !== pdfTaskId) {
    setPdfSelTask(pdfTaskId);
    setPdfSel(null);
  }
  useEffect(() => {
    if (pdfSel === null) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setPdfSel(null); return true; });
    return () => sub.remove();
  }, [pdfSel]);
  const submitPdf = useCallback(async (title: string, itemId: string | null): Promise<string | null> => {
    if (!pdfQueue || !id || !pdfTaskId || !pdfSel) return 'Not ready yet. Try again in a moment.';
    const r = await pdfQueue.add({ case_id: id, task_id: pdfTaskId, evidence_ids: pdfSel, title, checklist_item_id: itemId });
    if (!r.ok) return r.error;
    setPdfSheet(false);
    setPdfSel(null);
    snackbar.show({ message: online ? 'Making the PDF' : 'PDF saved on this phone; it will be made when you are online', kind: 'success' });
    return null;
  }, [pdfQueue, id, pdfTaskId, pdfSel, online, snackbar]);

  const facts = taskFacts(task, header?.insurer_name ?? null);
  const due = taskOpen ? dueChip(task?.due_at, now) : null;

  // "sent · checking": re-read the checklist soon so the tick follows
  const checking = online && anyChecking(groups);
  useEffect(() => {
    if (!checking) return;
    const t = setInterval(() => { void loadChecklist(); }, CHECKING_POLL_MS);
    return () => clearInterval(t);
  }, [checking, loadChecklist]);

  // the default tab is decided once, when the checklist is first known (a later tick does not switch tabs)
  useEffect(() => {
    if (tab !== null || !checkLoaded || !tasksKnown) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time default
    setTabState(defaultTab(progress.requiredLeft, null));
  }, [tab, checkLoaded, tasksKnown, progress.requiredLeft]);
  const shown: CaseTab = tab ?? 'checklist';
  const unread = unreadCount(msgs, me, readAt, listUnread);

  function chooseTab(next: CaseTab) {
    if (!id) return;
    tabMemory.set(id, next);
    setTabState(next);
  }
  // shown on the Messages tab = read (gap 9): on opening the tab and when newer messages arrive while it is shown
  const latest = readMark(msgs);
  const msgsRef = useRef(msgs);
  useEffect(() => { msgsRef.current = msgs; }, [msgs]);
  useEffect(() => {
    if (shown !== 'messages' || !latest) return;
    markRead(msgsRef.current, online);
  }, [shown, latest, online, markRead]);

  const waiting = caseItems.filter((i) => ['queued', 'uploading', 'held'].includes(i.state));
  const clockItem = waiting.find((i) => i.client_message_id === clockId) ?? null;
  const clockReason = thread.find((r) => r.clientMessageId === clockId)?.status ?? null;
  const doneItems = taskDoneMenuItems(openTasks, online);
  // D82: "Mark task done" waits for the first file of mine on the server (re-read when the outbox changes or the thread does)
  const [uploadedFor, setUploadedFor] = useState<{ taskId: string; n: number } | null>(null);
  const waitingCount = waiting.reduce((n, w) => n + w.files.length, 0);
  const doneGateTaskId = taskOpen && task ? task.id : null;
  useEffect(() => {
    if (!doneGateTaskId || !online) return;
    let live = true;
    void fetchTaskUploadCount(doneGateTaskId).then((n) => { if (live && n !== null) setUploadedFor({ taskId: doneGateTaskId, n }); });
    return () => { live = false; };
  }, [doneGateTaskId, online, waitingCount, msgs.length]);
  const gate = taskDoneGate(uploadCountFor(uploadedFor, doneGateTaskId), waitingCount);
  // a bubble is at most 84 % of the screen; minus its padding and border
  const gridWidth = Math.floor(width * 0.84) - 22;

  const openImage = useCallback((row: ThreadRow, index: number) => setViewer((v) => ({ rowKey: row.key, images: row.images, start: index, n: (v?.n ?? 0) + 1 })), []);
  const openFile = useCallback((row: ThreadRow, file: ThreadFile) => setFileSheet({ rowKey: row.key, file }), []);
  const openThumbs = useCallback((images: ThreadFile[], index: number) => setViewer((v) => ({ rowKey: null, images, start: index, n: (v?.n ?? 0) + 1 })), []);
  const liveRow = (key: string) => thread.find((r) => r.key === key);
  const viewerImages = viewer ? (viewer.rowKey ? liveRow(viewer.rowKey)?.images : null) ?? viewer.images : [];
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
    // D80: confirm, queue (works offline), close the viewer / sheet, say where it is
    onDelete: (f) => {
      if (!f.evidenceId || !id) return;
      const evidenceId = f.evidenceId;
      const c = deleteConfirm(f);
      void confirm({ title: c.title, body: c.body, confirmLabel: c.confirm, cancelLabel: c.cancel, tone: 'danger' }).then(async (ok) => {
        if (!ok) return;
        if (!deletes) { snackbar.show({ message: 'Not ready yet. Try again in a moment.', kind: 'warning' }); return; }
        const r = await deletes.add({ case_id: id, evidence_id: evidenceId });
        if (!r.ok) { snackbar.show({ message: r.error, kind: 'warning' }); return; }
        setViewer(null);
        setFileSheet(null);
        snackbar.show({ message: deletedSnack(f, online), kind: 'success' });
      });
    },
  }), [comments, deletes, id, confirm, online, snackbar]);
  const sharedFiles = useMemo(() => sharedThreadFiles(shared), [shared]);
  const sharedIds = useMemo(() => new Set(shared.map((f) => f.id)), [shared]);
  const infoView = useMemo(() => caseInfoView(header, tasks, sharedFiles), [header, tasks, sharedFiles]);
  const viewerInfo = useCallback((f: ThreadFile) => (f.evidenceId && sharedIds.has(f.evidenceId) ? sharedFileInfo(infoFor(f)) : infoFor(f)), [sharedIds, infoFor]);
  const openCaseInfo = useCallback(() => {
    setMenuOpen(false);
    setInfoOpen(true);
    if (snapshot.online) { void loadShared(); void reloadPay(); }
  }, [snapshot.online, loadShared, reloadPay]);
  /** D81: a shared image opens in the viewer; a PDF (or an image too large for the app) through a short link. */
  async function openShared(f: ThreadFile) {
    if (openWith(f) === 'viewer') {
      setInfoOpen(false);
      openThumbs([f], 0);
      return;
    }
    if (!snapshot.online || !f.evidenceId) {
      snackbar.show({ message: LINK_OFFLINE, kind: 'info' });
      return;
    }
    const url = await fetchFileLink(f.evidenceId);
    if (!url) {
      snackbar.show({ message: LINK_FAILED, kind: 'error' });
      return;
    }
    Linking.openURL(url).catch(() => snackbar.show({ message: LINK_FAILED, kind: 'error' }));
  }
  const openPending = useCallback((cid: string) => setClockId(cid), []);
  const retry = useCallback(() => { void outbox?.sendNow(id); }, [outbox, id]);
  const refresh = useRefresh(async () => {
    if (!snapshot.online) {
      snackbar.show({ message: 'Offline · showing what is saved on this phone', kind: 'info' });
      return;
    }
    await load();
  });

  // ---------------------------------------------------------------- capture
  /**
   * Camera for one checklist item (its category becomes the draft's category, so Done queues the photos with it) or,
   * without an item, with no category. The draft's caption is used as before (src/capture/draft).
   */
  function openCamera(item: { text: string; categoryCode: string | null } | null) {
    if (!id || attach.kind !== 'ready' || !guardCapture()) return;
    drafts.update(id, { categoryCode: item?.categoryCode ?? null });
    router.push({ pathname: '/camera', params: { caseId: id, taskId: attach.taskId, ...(item ? { item: item.text } : {}) } });
  }

  // ---------------------------------------------------------------- mark task done
  // online only (never queued), confirmed first; afterwards the thread, the composer's task and the cached case list
  // are refreshed so the case shows under Completed when nothing is left open.
  async function finishTask(taskId: string) {
    setCompleting(true);
    const error = await completeTask(taskId);
    const fresh = await loadTasks();
    setCompleting(false);
    const left = fresh?.filter((t) => t.status === 'pending' || t.status === 'in_progress');
    const outcome = taskDoneOutcome(error, left?.length ?? 0);
    if (outcome.kind === 'done') {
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

  function askTaskDone(taskId: string) {
    setMenuOpen(false);
    if (completing) return;
    if (!online) {
      Alert.alert(OFFLINE_TITLE, OFFLINE_TEXT);
      return;
    }
    const t = openTasks?.find((x) => x.id === taskId);
    if (!t) return;
    const waitingFiles = waiting.reduce((n, w) => n + w.files.length, 0);
    const itsRows = rowsForTask(rows, taskId);
    const c = taskDoneConfirm(t, { waitingFiles, checklist: itsRows });
    // required items missing or files still on the phone: amber confirm (warning haptic); never a block
    const requiredLeft = itsRows.some((r) => r.is_mandatory === true && r.status === 'pending' && r.evidence_count === 0);
    const careful = requiredLeft || waitingFiles > 0;
    void confirm({ title: c.title, body: c.body, confirmLabel: c.confirm, cancelLabel: c.cancel, tone: careful ? 'warning' : 'default' })
      .then((ok) => { if (ok) void finishTask(taskId); });
  }

  /** Bottom bar "Mark task done": the task on the card (the ⋮ menu lists every open task). */
  function markDone() {
    if (gate.disabled) { Alert.alert('Not yet', gate.hint ?? ''); return; }
    if (task && taskOpen) askTaskDone(task.id);
  }

  // ---------------------------------------------------------------- D57 operator-added checklist items
  // Online only, never queued. The client item id is kept for retries of the same text, so a lost answer cannot add
  // the item twice.
  // items are added to the task on the card
  const addTarget = taskOpen ? task : null;
  const openTaskIds = useMemo(() => new Set((openTasks ?? []).map((t) => t.id)), [openTasks]);
  async function addItem(text: string): Promise<boolean> {
    setEditMessage(null);
    if (!online) { setEditMessage(ADD_OFFLINE_TEXT); return false; }
    const problem = itemTextProblem(text);
    if (problem) { setEditMessage(problem); return false; }
    if (!addTarget || editBusy) return false;
    attemptRef.current = addAttempt(attemptRef.current, text, newUuid);
    setEditBusy(true);
    const outcome = addItemOutcome(await addChecklistItem(addTarget.id, attemptRef.current.text, attemptRef.current.id));
    if (outcome.kind === 'ok') {
      attemptRef.current = null;
      await loadChecklist();
    } else {
      setEditMessage(outcome.text);
    }
    setEditBusy(false);
    return outcome.kind === 'ok';
  }
  async function askRemove(itemId: string, text: string): Promise<boolean> {
    if (editBusy) return false;
    setEditMessage(null);
    if (!online) { setEditMessage(REMOVE_OFFLINE_TEXT); return false; }
    const ok = await confirm({
      title: REMOVE_CONFIRM.title, body: `"${text}"\n\n${REMOVE_CONFIRM.body}`,
      confirmLabel: REMOVE_CONFIRM.confirm, cancelLabel: REMOVE_CONFIRM.cancel, tone: 'danger',
    });
    if (!ok) return false;
    setEditBusy(true);
    const outcome = removeItemOutcome(await removeChecklistItem(itemId));
    if (outcome.kind === 'ok') await loadChecklist();
    setEditBusy(false);
    if (outcome.kind === 'error') { haptic.error(); setEditMessage(`${outcome.title}. ${outcome.text}`); return false; }
    return true;
  }
  const rowById = new Map(taskRows.map((r) => [r.checklist_item_id, r]));
  const editing: ChecklistEditing = {
    canAdd: addTarget !== null, busy: editBusy, message: editMessage, onAdd: addItem, onRemove: askRemove, clearMessage: () => setEditMessage(null),
    rowInfo: (rid) => {
      const r = rowById.get(rid);
      return { addedByYou: r ? isAddedByYou(r, me) : false, removable: r ? canRemoveItem(r, me, openTaskIds) : false };
    },
  };

  // ---------------------------------------------------------------- layout
  const footer = !id ? null : shown === 'messages' && pdfSel !== null ? (
    <PdfSelectionBar count={pdfSel.length} onCancel={() => setPdfSel(null)} onCreate={() => setPdfSheet(true)} />
  ) : shown === 'messages' ? (
    <Composer caseId={id} taskId={captureTaskId} refreshKey={contextKey} />
  ) : (
    <CaseBottomBar
      canCapture={attach.kind === 'ready'} note={attach.kind === 'ready' ? null : attach.text}
      onTakePhotos={() => openCamera(null)}
      showDone={taskOpen} donePrimary={doneIsPrimary(progress)} completing={completing} online={online}
      doneDisabled={gate.disabled} doneHint={gate.hint} onDone={markDone}
    />
  );
  // while typing a message the task card steps aside so the thread keeps room
  const showCard = !(shown === 'messages' && keyboard.visible);
  const sync = syncCard(statusLine(snapshot), online);
  const switcher = switchLabel ? {
    label: switchLabel,
    onPrev: prevTaskId ? () => setChosenTaskId(prevTaskId) : null,
    onNext: nextTaskId ? () => setChosenTaskId(nextTaskId) : null,
    prevDot: dots.prev,
    nextDot: dots.next,
  } : null;
  const taskCard = (
    <TaskCard
      title={task?.title ?? header?.title ?? null} due={due} done={!!task && !taskOpen}
      progress={progress} facts={facts} freshness={freshnessView(syncedAt[id ?? ''], now)} intention={task?.intention ?? null}
      switcher={switcher} collapsible={shown === 'messages'}
    />
  );
  // counts are said once, in the task card ("0 of 7 · 5 required left"); the tab label is just "Checklist"
  const tabs = (
    <Segmented
      value={shown} onChange={chooseTab}
      options={[
        { key: 'checklist', label: 'Checklist' },
        { key: 'messages', label: 'Messages', count: unread > 0 ? unread : null, dot: unread > 0 },
      ]}
    />
  );

  const menuRow = { minHeight: 56, justifyContent: 'center' as const, paddingHorizontal: 4 };
  return (
    <KeyboardAwareScreen
      scroll={false}
      footer={footer ? <View onLayout={(e) => setFooterH(Math.round(e.nativeEvent.layout.height))}>{footer}</View> : null}
    >
      <Stack.Screen options={{
        title: header?.case_ref ?? 'Case',
        // D81: the title opens Case info (what is this case, what did the insurer send)
        headerTitle: () => (
          <Pressable onPress={openCaseInfo} accessibilityRole="button" accessibilityHint="Opens case info" hitSlop={8} style={{ flexShrink: 1 }}>
            <HeaderTitle
              title={header?.case_ref ?? 'Case'}
              subtitle={[header?.claim_no ? `Claim ${header.claim_no}` : null, 'Case info ›'].filter(Boolean).join(' · ')}
            />
          </Pressable>
        ),
        headerRight: () => (
          <IconButton name="more" accessibilityLabel="Case menu" accessibilityHint="Mark task done, outbox" onPress={() => setMenuOpen(true)} />
        ),
      }} />
      {/* one line, only while something is still on the phone or there is no signal (tap → Outbox); the 6 h prompt as before (docs/11 spec 7) */}
      {sync ? (
        <StatusLine
          status={sync} onPress={sync.allSent ? undefined : () => router.push('/outbox')}
          style={{ marginHorizontal: space.gutter, marginTop: space.md }}
        />
      ) : null}
      {prompt ? (
        <Banner
          title={prompt.title} text={prompt.body} action={prompt.button}
          onAction={() => { void outbox?.sendNow(); dismissPrompt(); }} onClose={dismissPrompt}
        />
      ) : null}
      {error && shown === 'messages' ? <Text style={[typo.secondary, { color: colors.error, marginHorizontal: 16, marginTop: 8 }]} accessibilityLiveRegion="polite">{error}</Text> : null}
      {shown === 'messages' ? (
        <>
          {showCard ? taskCard : null}
          <View style={{ paddingHorizontal: space.gutter, paddingTop: space.md }}>{tabs}</View>
          {leftNotice && showCard ? (
            <ItemsLeftLine
              notice={leftNotice}
              onPress={() => { setChosenTaskId(leftNotice.taskId); chooseTab('checklist'); }}
              style={{ marginHorizontal: space.gutter, marginTop: space.sm }}
            />
          ) : null}
          <PdfSelectionContext.Provider value={pdfSelection}>
            <ThreadList
              caseId={id ?? ''} rows={ordered} now={now} width={gridWidth} online={online} lastOwnKey={lastOwnKey}
              loading={!loaded} refreshing={refresh.refreshing} onRefresh={refresh.onRefresh}
              onOpenImage={openImage} onOpenFile={openFile} onPending={openPending} onRetry={retry} recording={recordingActions}
              footer={deletedCount > 0 && id ? (
                // D80: quiet row, only when something was deleted; opens the list
                <PressableScale
                  onPress={() => router.push({ pathname: '/deleted/[id]', params: { id } })} scaleTo={1}
                  accessibilityRole="button" accessibilityHint="Files you deleted from this case"
                  style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs, marginTop: space.sm }}
                >
                  <Text style={typo.meta}>{deletedRowLabel(deletedCount)}</Text>
                  <Icon name="chevron-right" size={16} color={colors.text3} />
                </PressableScale>
              ) : null}
            />
          </PdfSelectionContext.Provider>
          <PdfRows
            rows={pdfRowsView} online={online}
            onRetry={(jid) => { void retryPdf(jid).then((ok) => { if (!ok) snackbar.show({ message: 'Could not ask again. Check the connection.', kind: 'error' }); }); }}
            onRemove={(cid) => { void pdfQueue?.remove(cid); }}
          />
        </>
      ) : (
        <ChecklistTab
          header={taskCard} tabs={tabs}
          groups={groups} rows={taskRows} loading={!checkLoaded || !tasksKnown} online={online} canCapture={attach.kind === 'ready'}
          freshness={check.freshness} images={threadImages} editing={editing}
          refreshing={refresh.refreshing} onRefresh={refresh.onRefresh}
          onShoot={(r) => openCamera(r)} onOpenImages={openThumbs}
        />
      )}
      <ClockSheet
        view={clockItem ? clockSheetView(clockItem, now, clockReason) : null}
        onSend={() => { void outbox?.sendNow(id); setClockId(null); }}
        onOutbox={() => { setClockId(null); router.push('/outbox'); }}
        onClose={() => setClockId(null)}
      />
      <BottomSheet visible={menuOpen} onClose={() => setMenuOpen(false)} title={header?.case_ref ?? 'Case'}>
        <PressableScale onPress={openCaseInfo} scaleTo={1} accessibilityRole="button" style={[menuRow, { borderBottomWidth: 1, borderBottomColor: colors.border }]}>
          <Text style={typo.bodyStrong}>{caseInfoMenuLabel(shared.length)}</Text>
        </PressableScale>
        {doneItems.map((d, i) => (
          <PressableScale
            key={d.taskId} onPress={() => askTaskDone(d.taskId)} disabled={completing} scaleTo={1}
            accessibilityRole="button" accessibilityState={{ disabled: completing, busy: completing }}
            accessibilityHint={online ? 'Asks first' : 'Needs a connection'}
            style={[menuRow, i > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}
          >
            <Text style={[typo.bodyStrong, completing && { color: colors.text3 }]}>{completing ? 'Marking done…' : d.label}</Text>
            {!online && !completing ? <Text style={typo.meta}>Needs a connection</Text> : null}
          </PressableScale>
        ))}
        {pdfSelectable.size > 0 ? (
          <PressableScale
            onPress={() => { setMenuOpen(false); chooseTab('messages'); setPdfSel([]); }} scaleTo={1}
            accessibilityRole="button" accessibilityHint="Choose sent photos to put into one PDF"
            style={[menuRow, doneItems.length > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}
          >
            <Text style={typo.bodyStrong}>Make a PDF from photos</Text>
          </PressableScale>
        ) : null}
        <PressableScale
          onPress={() => { setMenuOpen(false); router.push('/outbox'); }} scaleTo={1}
          accessibilityRole="button" style={[menuRow, doneItems.length > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}
        >
          <Text style={typo.bodyStrong}>{threadOutboxLabel(snapshot.items)}</Text>
        </PressableScale>
      </BottomSheet>
      <CaseInfoSheet
        visible={infoOpen} title={header?.case_ref ?? 'Case'} view={infoView} online={online} width={width - 2 * space.gutter}
        onClose={() => setInfoOpen(false)}
        onOpenImage={(imgs, i) => { setInfoOpen(false); openThumbs(imgs, i); }}
        onOpenFile={(f) => { void openShared(f); }}
        payment={payRow}
        onOpenPayment={(pid) => { setInfoOpen(false); router.push({ pathname: '/payment/[id]', params: { id: pid } }); }}
      />
      <PdfSheet
        visible={pdfSheet && pdfSel !== null} selected={pdfSel ?? []} files={pdfFiles} online={online}
        items={taskRows.map((r) => ({ id: r.checklist_item_id, description: r.description }))}
        preselectedItem={commonChecklistItem(pdfItemOf, pdfSel ?? [])}
        onChangeOrder={(ids) => { setPdfSel(ids); if (ids.length === 0) setPdfSheet(false); }}
        onClose={() => setPdfSheet(false)} onSubmit={submitPdf}
      />
      {viewer ? (
        <Viewer key={viewer.n} images={viewerImages} start={viewer.start} online={online} onClose={() => setViewer(null)} info={viewerInfo} actions={commentActions} />
      ) : null}
      {fileSheet ? (
        <FileInfoSheet key={fileSheet.file.key} file={sheetFile} view={sheetFile ? infoFor(sheetFile) : null} actions={commentActions}
          onClose={() => setFileSheet(null)} maxHeight={Math.round(height * 0.45)} online={online} />
      ) : null}
    </KeyboardAwareScreen>
  );
}
