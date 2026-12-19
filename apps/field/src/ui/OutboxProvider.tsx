// Wires the outbox to the app: device registration, background task, notifications, gentle prompt,
// storage check, guarded sign-out and drain mode (docs/11 "Offline experience" 6-10).
import { useRouter } from 'expo-router';
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import { Alert, AppState } from 'react-native';
import { useAuth } from '../auth';
import type { CaseCache } from '../cache/caseCache';
import { newTasksForHeld, type OpenTask } from '../cache/logic';
import { getCache } from '../cache/runtime';
import { secretStore } from '../lib/secretStore';
import { supabase } from '../lib/supabase';
import { registerOutboxBackgroundTask, unregisterOutboxBackgroundTask } from '../outbox/background';
import { ensureRegisteredDevice, forgetDevice, loadDevice } from '../outbox/device';
import { drainServer } from '../outbox/drainServer';
import type { Outbox, OutboxSnapshot } from '../outbox';
import { randomBytes } from '../outbox/runtime';
import { freeDiskBytes } from '../outbox/transport';
import { useOutbox } from '../outbox/useOutbox';
import { outboxTotals } from '../outbox';
import { drainView, promptView, signOutView, storageView, type CaseName, type DrainPhase } from '../ui-logic/offline';
import {
  askNotificationPermissionOnce, notifyLocal, onNotificationTap, setupNotifications, showSendingProgress,
} from './notifications';
import { allSentContent } from '../ui-logic/offline';
import { sendingNotificationText } from '../ui-logic/threadMenu';
import { clearCaptureContext } from '../capture/useCaptureContext';
import { clearInbox } from '../share/inbox';
import { clearFileStore } from '../thread/fileStore';
import { confirmDelivery, emptyDelivery, restoreDelivery, trackDelivery, type Delivery } from '../thread/model';
import { getCommentQueue } from '../comments/runtime';
import { getDeleteQueue } from '../deletes/runtime';
import { getPdfQueue } from '../pdfs/runtime';
import { getCropQueue, getRetained, getStills } from '../recording/runtime';
import { commentSignOutView } from '../ui-logic/fileInfo';
import { clearShortcut, drainShortcut, noteOpenTasksForShortcut, settleRecorder } from '../recorder/shortcutRuntime';
import { endDutyForSignOut } from '../trail/native';

interface DrainState {
  phase: DrainPhase;
  startTotal: number;
  closedSent: number | undefined;
}

interface Ctx {
  outbox: Outbox | null;
  snapshot: OutboxSnapshot;
  now: Date;
  storage: ReturnType<typeof storageView>;
  prompt: ReturnType<typeof promptView>;
  dismissPrompt: () => void;
  names: Record<string, CaseName | undefined>;
  rememberNames: (n: Record<string, CaseName>) => void;
  syncedAt: Record<string, string>;
  markSynced: (key: string) => void;
  setActiveThread: (caseId: string | null) => void;
  /** Read cache (null until opened). Survives restarts; cleared with the outbox on wipe. */
  cache: CaseCache | null;
  /** After a case refresh: re-sends held files once per new open task (retryHeld). */
  applyOpenTasks: (open: OpenTask[]) => Promise<void>;
  /** Camera guard: shows the low-storage dialog and returns false when capture should not start. */
  guardCapture: () => boolean;
  requestSignOut: () => Promise<void>;
  drain: DrainState | null;
  finishDrain: () => void;
  /**
   * Gap 6: stored items are kept here (and in the read cache, across restarts) after the outbox drops them,
   * until a thread fetch confirms their server message, so a sent bubble never disappears.
   */
  delivery: Delivery;
  confirmDelivered: (clientMessageIds: string[]) => void;
}

const C = createContext<Ctx | null>(null);

export function useOffline(): Ctx {
  const v = useContext(C);
  if (!v) throw new Error('useOffline outside OutboxProvider');
  return v;
}

const baseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

export function OutboxProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { session } = useAuth();
  const { outbox, snapshot } = useOutbox();
  const [now, setNow] = useState(() => new Date());
  const [freeBytes, setFreeBytes] = useState<number | null>(null);
  const [banner, setBanner] = useState<NonNullable<ReturnType<typeof promptView>> | null>(null);
  const [names, setNames] = useState<Record<string, CaseName | undefined>>({});
  const namesRef = useRef(names);
  useEffect(() => { namesRef.current = names; }, [names]);
  const [syncedAt, setSynced] = useState<Record<string, string>>({});
  const [drainState, setDrain] = useState<DrainState | null>(null);
  const [cache, setCache] = useState<CaseCache | null>(null);
  const cacheRef = useRef<CaseCache | null>(null);
  useEffect(() => { cacheRef.current = cache; }, [cache]);
  const activeThread = useRef<string | null>(null);
  const snapRef = useRef(snapshot);
  useEffect(() => { snapRef.current = snapshot; }, [snapshot]);

  // gap 6: remember stored items the outbox prunes until a thread has their server copy
  const [delivery, setDelivery] = useState<Delivery>(emptyDelivery);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the outbox snapshot
  useEffect(() => { setDelivery((d) => trackDelivery(d, snapshot.items, new Set(), new Date())); }, [snapshot.items]);
  const [restoredFrom, setRestoredFrom] = useState<CaseCache | null>(null);
  useEffect(() => {
    if (!cache) return;
    let live = true;
    void cache.getDelivered().then((saved) => {
      if (!live) return;
      setDelivery((d) => restoreDelivery(d, saved));
      setRestoredFrom(cache);
    }, () => { if (live) setRestoredFrom(cache); });
    return () => { live = false; };
  }, [cache]);
  // written only after the saved list was read, so a start-up snapshot never overwrites it
  useEffect(() => {
    if (!cache || restoredFrom !== cache) return;
    void cache.putDelivered([...delivery.delivered.values()]).catch(() => {});
  }, [cache, restoredFrom, delivery.delivered]);
  const confirmDelivered = useCallback((ids: string[]) => setDelivery((d) => confirmDelivery(d, ids)), []);

  // clock + free space, once a minute
  useEffect(() => {
    const tick = () => {
      setNow(new Date());
      freeDiskBytes().then((free) => {
        setFreeBytes(free);
        // D86: kept recording parts give way when space runs low, and leave 72 h after their task closed
        void getRetained().then((r) => r.sweep(free)).catch(() => {});
      }, () => {});
    };
    tick();
    const t = setInterval(tick, 60_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => { setupNotifications(); }, []);

  // open the read cache; freshness labels start from the stored synced_at
  useEffect(() => {
    let live = true;
    void getCache().then(async (c) => {
      const stored = await c.syncedAt();
      if (!live) return;
      setCache(c);
      setSynced((p) => ({ ...stored, ...p }));
    }, () => {});
    return () => { live = false; };
  }, []);

  // "Sending k of n files": one silent ongoing notification, removed when nothing is sending (all_sent shows its own)
  const sendingText = sendingNotificationText(snapshot.sending);
  useEffect(() => { void showSendingProgress(sendingText); }, [sendingText]);
  useEffect(() => onNotificationTap((id) => router.push({ pathname: '/case/[id]', params: { id } })), [router]);

  // after sign-in: register the device, start background sending, ask for notifications once
  const userId = session?.user.id ?? null;
  useEffect(() => {
    if (!userId || !outbox) return;
    let live = true;
    void (async () => {
      try {
        const d = await ensureRegisteredDevice(secretStore, supabase, randomBytes);
        if (live) outbox.setDeviceId(d.device_id);
      } catch {
        // registration is retried at the next sign-in; sending still works
      }
      try { await registerOutboxBackgroundTask(); } catch { /* not available on this device */ }
      await askNotificationPermissionOnce();
    })();
    return () => { live = false; };
  }, [userId, outbox]);

  // D91: parts recorded from the notification, in case the upload task did not get to them
  useEffect(() => {
    if (!outbox) return;
    void drainShortcut();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') void drainShortcut(); });
    return () => sub.remove();
  }, [outbox]);

  // outbox events: all_sent (6), auth_blocked / drain_closed / reactivated (10)
  useEffect(() => {
    if (!outbox) return;
    return outbox.onEvent((e) => {
      if (e.type === 'all_sent') {
        const visible = AppState.currentState === 'active' && activeThread.current !== null && activeThread.current === e.case_id;
        if (!visible) {
          const n = allSentContent(e.count);
          void notifyLocal(n.title, n.body, e.case_id);
        }
      } else if (e.type === 'auth_blocked') {
        void startDrain(outbox);
      } else if (e.type === 'drain_closed') {
        void closeDrain(outbox);
      } else if (e.type === 'reactivated') {
        setDrain(null);
        void supabase.auth.refreshSession().catch(() => {});
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- startDrain / closeDrain only use refs and setters
  }, [outbox]);

  // a drain that was running when the app restarted shows the page too
  const drain = useMemo<DrainState | null>(
    () => drainState ?? (snapshot.mode === 'drain' ? { phase: 'draining', startTotal: 0, closedSent: undefined } : null),
    [drainState, snapshot.mode],
  );

  async function drainClient() {
    const d = await loadDevice(secretStore);
    if (!d) return null;
    return drainServer({ baseUrl, anonKey, deviceId: d.device_id, secret: d.secret, fetch: (u, i) => fetch(u, i) });
  }

  async function startDrain(o: Outbox) {
    setDrain((p) => p ?? { phase: 'checking', startTotal: outboxTotals(snapRef.current.items).files, closedSent: undefined });
    try {
      const server = await drainClient();
      if (!server) return void (await closeDrain(o));
      const st = await server.status();
      if (st.state === 'active') { setDrain(null); return; }
      if (st.state === 'closed') return void (await closeDrain(o));
      await settleRecorder(); // D91: a running recording ends here and its parts are sent like the rest
      o.useServer(server, 'drain');
      setDrain((p) => ({ phase: 'draining', startTotal: p?.startTotal ?? 0, closedSent: undefined }));
      void o.sendNow();
    } catch {
      // keep the page up; it retries at the next outbox event
    }
  }

  async function closeDrain(o: Outbox) {
    if (closing.current) return;
    closing.current = true;
    const left = outboxTotals(snapRef.current.items).files; // everything still on the phone is discarded
    await endDutyForSignOut(); // D89: duty ends first; the service still sends recorded points with its own credential copy
    const sent = Math.max(0, drainStartRef.current - left);
    try { await (await drainClient())?.finish(left); } catch { /* wipe anyway */ }
    await settleRecorder();
    await clearShortcut();
    await o.wipe();
    await getCommentQueue().then((q) => q.wipe()).catch(() => {}); // file comments are not drained (D54)
    await getDeleteQueue().then((q) => q.wipe()).catch(() => {}); // nor file deletes (D80): the files stay in the case
    await getPdfQueue().then((q) => q.wipe()).catch(() => {}); // D83 PDF requests are not drained
    await getCropQueue().then((q) => q.wipe()).catch(() => {}); // D86 crop saves are not drained
    await getRetained().then((r) => r.wipe()).catch(() => {}); // D86 recording parts kept for cropping
    await cacheRef.current?.clear().catch(() => {});
    clearCaptureContext();
    await clearInbox().catch(() => {}); // files shared to the app but never sent
    await clearFileStore(); // thread thumbnails / viewer copies
    getStills()?.clear(); // video still frames (player picture, crop edges)
    setDelivery(emptyDelivery());
    await forgetDevice(secretStore);
    await unregisterOutboxBackgroundTask().catch(() => {});
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    setDrain({ phase: 'done', startTotal: sent + left, closedSent: sent });
  }

  const closing = useRef(false);
  const drainStartRef = useRef(0);
  useEffect(() => { if (drain) drainStartRef.current = Math.max(drainStartRef.current, drain.startTotal); }, [drain]);

  // finished drain (nothing left to send) closes by itself
  useEffect(() => {
    if (!outbox || !drain || drain.phase !== 'draining') return;
    if (drainView(snapshot.items, drain.startTotal, 'draining').done) void closeDrain(outbox);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- closeDrain only reads refs
  }, [outbox, drain, snapshot.items]);

  const prompt = useMemo(() => promptView(snapshot.items, now, snapshot), [snapshot, now]);

  // gentle prompt (7): one local notification + banner, then markPrompted
  useEffect(() => {
    if (!outbox || !prompt) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reacting to a timed condition
    setBanner(prompt);
    void notifyLocal(prompt.title, prompt.body, null);
    void outbox.markPrompted();
  }, [outbox, prompt]);

  const storage = useMemo(() => storageView(freeBytes, snapshot.items), [freeBytes, snapshot.items]);

  const guardCapture = useCallback(() => {
    const d = storage.cameraDialog;
    if (!d) return true;
    Alert.alert('Phone storage', d.body, [
      { text: d.primary, onPress: () => router.push('/outbox') },
      { text: d.secondary, style: 'cancel' },
    ]);
    return false;
  }, [storage, router]);

  const signOutNow = useCallback(async () => {
    await endDutyForSignOut(); // D89: sign-out ends duty first (records duty_end; queued points are still sent)
    await clearShortcut();
    if (outbox) await outbox.wipe();
    await getCommentQueue().then((q) => q.wipe()).catch(() => {});
    await getDeleteQueue().then((q) => q.wipe()).catch(() => {}); // D80: unsent deletes are dropped (files stay in the case)
    await getPdfQueue().then((q) => q.wipe()).catch(() => {});
    await getCropQueue().then((q) => q.wipe()).catch(() => {}); // D86 crop saves are not drained
    await getRetained().then((r) => r.wipe()).catch(() => {}); // D86 recording parts kept for cropping
    await cache?.clear().catch(() => {});
    clearCaptureContext();
    await clearInbox().catch(() => {}); // files shared to the app but never sent to a case
    await clearFileStore(); // thread thumbnails / viewer copies
    getStills()?.clear(); // video still frames (player picture, crop edges)
    setDelivery(emptyDelivery());
    await forgetDevice(secretStore).catch(() => {});
    await unregisterOutboxBackgroundTask().catch(() => {});
    await supabase.auth.signOut();
  }, [outbox, cache]);

  const requestSignOut = useCallback(async () => {
    await settleRecorder(); // D91: what is being recorded counts as unsent
    const v = signOutView(outbox?.snapshot().items ?? snapRef.current.items);
    if (!v.allowed) {
      Alert.alert(v.title, v.body, [
        { text: 'Send now', onPress: () => void outbox?.sendNow() },
        { text: v.openOutbox, onPress: () => router.push('/outbox') },
        { text: v.stay, style: 'cancel' },
      ]);
      return;
    }
    // comments on files still on the phone (D54): say they would be lost; the operator may still sign out
    const queue = await getCommentQueue().catch(() => null);
    const c = commentSignOutView(queue?.snapshot().comments ?? []);
    if (!c.allowed) {
      Alert.alert(c.title, c.body, [
        { text: c.sendNow, onPress: () => void queue?.sendNow() },
        { text: c.signOut, style: 'destructive', onPress: () => void signOutNow() },
        { text: c.stay, style: 'cancel' },
      ]);
      return;
    }
    await signOutNow();
  }, [outbox, router, signOutNow]);

  const rememberNames = useCallback((n: Record<string, CaseName>) => setNames((p) => ({ ...p, ...n })), []);
  const markSynced = useCallback((k: string) => setSynced((p) => ({ ...p, [k]: new Date().toISOString() })), []);
  const setActiveThread = useCallback((id: string | null) => { activeThread.current = id; }, []);
  const finishDrain = useCallback(() => { closing.current = false; setDrain(null); }, []);
  const applyOpenTasks = useCallback(async (open: OpenTask[]) => {
    void noteOpenTasksForShortcut(open, (id) => namesRef.current[id]?.title ?? namesRef.current[id]?.case_ref ?? '');
    if (!outbox || !cache) return;
    const held = new Set(snapRef.current.items.filter((i) => i.state === 'held').map((i) => i.case_id));
    const known = await cache.getKnownTasks();
    // D86: kept recording parts start their 72 h clock when their task is no longer open
    await getRetained().then((r) => r.noteOpenTasks(new Set(open.map((t) => t.task_id)))).catch(() => {});
    for (const r of newTasksForHeld(open, known, held)) await outbox.retryHeld(r.caseId, r.taskId);
    // comments refused for lack of an open task get another go on a case with a new task (D54)
    if (known) {
      const queue = await getCommentQueue().catch(() => null);
      for (const caseId of new Set(open.filter((t) => !known.has(t.task_id)).map((t) => t.case_id))) await queue?.retryHeld(caseId);
    }
    await cache.putKnownTasks(open.map((t) => t.task_id));
  }, [outbox, cache]);
  const dismissPrompt = useCallback(() => setBanner(null), []);

  const value: Ctx = {
    outbox, snapshot, now, storage, prompt: snapshot.items.length === 0 ? null : banner,
    dismissPrompt, names,
    rememberNames, syncedAt, markSynced, setActiveThread, cache, applyOpenTasks, guardCapture, requestSignOut, drain, finishDrain,
    delivery, confirmDelivered,
  };
  return <C.Provider value={value}>{children}</C.Provider>;
}
