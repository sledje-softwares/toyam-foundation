// D90 SOS wiring (docs/26-sos.md "In-app"): the SOS the phone knows (native duty path or the JS off-duty path), the
// Send action of app/sos.tsx, and the JS off-duty loop. Decisions are pure in src/sos/ (tested); this file only
// connects them.
//   on duty   sosNative.send('app'): Kotlin does everything (store, raise, fix, SMS, 1-minute fixes), as from the
//             notification bar; status comes back through getSosStatus / onSos.
//   off duty  (or an APK without the native SOS): JS raises with the signed-in user's JWT, takes a fix with
//             expo-location (20 s) and one every minute while the app is open, retries every 15 s and on network
//             back, and sends the SMS through the native module when it can (SEND_SMS granted, SOS number set).
import * as Linking from 'expo-linking';
import * as Location from 'expo-location';
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import { AppState, PermissionsAndroid } from 'react-native';
import { useAuth } from '../auth';
import { LargeSecureStore } from '../lib/largeSecureStore';
import { supabase } from '../lib/supabase';
import { currentlyOnline, watchConnectivity } from '../outbox/netinfo';
import { newUuid } from '../outbox/runtime';
import { postSos, raiseBody, updateBody } from '../sos/api';
import {
  applyAnswer, finishFix, finishSms, jobSnapshot, newJob, onNetworkBack, planSos, restoreJob, SOS_FIX_TIMEOUT_MS,
  sosLocation, startFix, startSend, startSms, type SosJob,
} from '../sos/job';
import { sosNative } from '../sos/native';
import { sosSmsBody } from '../sos/sms';
import { KEEP_ACKNOWLEDGED_MS, pickSos } from '../sos/status';
import type { SmsBackup, SosLocation, SosSnapshot } from '../sos/types';
import { formatRecordedAt } from '../trail/point';
import { useDuty } from './DutyProvider';

const SMS_NUMBER = (process.env.EXPO_PUBLIC_SOS_SMS_NUMBER ?? '').trim();
const baseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
const JOB_KEY = 'toyam.field.sos_job';
const LOOP_MS = 2_000;

const jobStore = new LargeSecureStore();
const offsetMinutes = () => -new Date().getTimezoneOffset();

interface SosCtx {
  /** the SOS to show (open first), or null */
  sos: SosSnapshot | null;
  online: boolean | null;
  smsBackup: SmsBackup;
  busy: boolean;
  /** Send SOS (click 2 in the app). A second press while one is open adds a fresh fix. */
  send: () => Promise<void>;
}

const C = createContext<SosCtx | null>(null);

export function useSos(): SosCtx {
  const v = useContext(C);
  if (!v) throw new Error('useSos outside SosProvider');
  return v;
}

async function smsBackupNow(): Promise<SmsBackup> {
  if (!SMS_NUMBER) return 'no_number';
  if (!sosNative) return 'unavailable';
  const ok = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.SEND_SMS).catch(() => false);
  return ok ? 'on' : 'no_permission';
}

/** A fix with expo-location: high accuracy, given up after 20 s. Never throws. */
async function currentFix(source: SosLocation['source']): Promise<SosLocation | null> {
  try {
    let perm = await Location.getForegroundPermissionsAsync();
    if (!perm.granted && perm.canAskAgain) perm = await Location.requestForegroundPermissionsAsync();
    if (!perm.granted) return null;
    const pos = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<null>((r) => setTimeout(() => r(null), SOS_FIX_TIMEOUT_MS)),
    ]);
    if (!pos) return null;
    return sosLocation({
      id: newUuid(), source, at: pos.timestamp || Date.now(), offsetMinutes: offsetMinutes(), lat: pos.coords.latitude,
      lon: pos.coords.longitude, accuracy: pos.coords.accuracy, mocked: typeof pos.mocked === 'boolean' ? pos.mocked : null,
    });
  } catch {
    return null;
  }
}

/** Last known position (≤ 2 h old) sent with the raise, so the office has a place at once. */
async function lastKnown(): Promise<SosLocation | null> {
  try {
    const perm = await Location.getForegroundPermissionsAsync();
    if (!perm.granted) return null;
    const pos = await Location.getLastKnownPositionAsync({ maxAge: 2 * 60 * 60_000 });
    if (!pos) return null;
    return sosLocation({
      id: newUuid(), source: 'update', at: pos.timestamp, offsetMinutes: offsetMinutes(), lat: pos.coords.latitude,
      lon: pos.coords.longitude, accuracy: pos.coords.accuracy, mocked: typeof pos.mocked === 'boolean' ? pos.mocked : null,
    });
  } catch {
    return null;
  }
}

export function SosProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const signedIn = !!session;
  const duty = useDuty();
  const [nativeSos, setNativeSos] = useState<SosSnapshot | null>(null);
  const [job, setJob] = useState<SosJob | null>(null);
  const jobRef = useRef<SosJob | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  const onlineRef = useRef<boolean | null>(null);
  const [smsBackup, setSmsBackup] = useState<SmsBackup>(SMS_NUMBER ? 'unavailable' : 'no_number');
  const smsRef = useRef<SmsBackup>(smsBackup);
  const [busy, setBusy] = useState(false);
  const [, setTick] = useState(0);

  /** Every change of the JS job goes through here (state + saved for the next app open). */
  const update = useCallback((fn: (j: SosJob) => SosJob) => {
    const cur = jobRef.current;
    if (!cur) return;
    const next = fn(cur);
    jobRef.current = next;
    setJob(next);
    void jobStore.setItem(JOB_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  // native: configure (SOS number, deep link), read, subscribe
  useEffect(() => {
    if (!sosNative || !signedIn) return;
    const n = sosNative;
    let url: string | undefined;
    try { url = Linking.createURL('sos'); } catch { url = undefined; }
    void n.configure(SMS_NUMBER, url).then(setNativeSos, () => {});
    const off = n.onStatus(setNativeSos);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void n.status().then(setNativeSos, () => {}); });
    return () => { off(); sub.remove(); };
  }, [signedIn]);

  // JS job saved by an earlier run: carry on (or forget an old acknowledged one)
  useEffect(() => {
    if (!signedIn) return;
    void jobStore.getItem(JOB_KEY).then((raw) => {
      const j = raw ? restoreJob(JSON.parse(raw), Date.now()) : null;
      if (j && j.acknowledgedAt !== null && Date.now() - j.acknowledgedAt > KEEP_ACKNOWLEDGED_MS) {
        void jobStore.removeItem(JOB_KEY).catch(() => {});
        return;
      }
      if (j && !jobRef.current) { jobRef.current = j; setJob(j); }
    }, () => {});
  }, [signedIn]);

  // network + SMS backup state
  useEffect(() => {
    void currentlyOnline().then((o) => { onlineRef.current = o; setOnline(o); }, () => {});
    const off = watchConnectivity((o) => {
      const was = onlineRef.current;
      onlineRef.current = o;
      setOnline(o);
      if (o && was === false) update((j) => onNetworkBack(j, Date.now()));
    });
    const refresh = () => void smsBackupNow().then((b) => { smsRef.current = b; setSmsBackup(b); });
    refresh();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') refresh(); });
    return () => { off(); sub.remove(); };
  }, [update]);

  // the JS off-duty loop (also re-renders the time-based phase "sending" → "not sent yet")
  useEffect(() => {
    if (!signedIn || !job || job.acknowledgedAt !== null) return;
    const run = () => {
      const j = jobRef.current;
      if (!j) return;
      const now = Date.now();
      const plan = planSos(j, now, { online: onlineRef.current, smsBackup: smsRef.current, appActive: AppState.currentState === 'active' });
      if (plan.send) {
        const s = startSend(j, now);
        update(() => s.job);
        void (async () => {
          let token = (await supabase.auth.getSession().catch(() => null))?.data.session?.access_token ?? null;
          const body = s.kind === 'raise'
            ? raiseBody({ clientSosId: j.clientSosId, raisedAt: j.raisedAtIso, batteryPct: j.batteryPct, source: j.source, locations: s.locations })
            : updateBody(j.sosId ?? '', s.locations);
          let answer = await postSos({ url: baseUrl, anonKey, accessToken: token, fetch }, body);
          if (answer.kind === 'reauth') {
            token = (await supabase.auth.refreshSession().catch(() => null))?.data.session?.access_token ?? null;
            if (token) answer = await postSos({ url: baseUrl, anonKey, accessToken: token, fetch }, body);
          }
          update((cur) => applyAnswer(cur, answer, Date.now()));
        })();
      }
      if (plan.sms && sosNative) {
        const n = sosNative;
        update((cur) => startSms(cur, now));
        const text = sosSmsBody({ clientSosId: j.clientSosId, fix: j.lastFix, batteryPct: j.batteryPct });
        void n.sendSms(SMS_NUMBER, text).then(
          (r) => update((cur) => finishSms(cur, r, Date.now())),
          () => update((cur) => finishSms(cur, 'failed', Date.now())),
        );
      }
      if (plan.fix) {
        update((cur) => startFix(cur, now));
        void currentFix(j.lastFixAt === null ? 'sos_fix' : 'update').then((loc) => update((cur) => finishFix(cur, loc, Date.now())));
      }
      setTick((t) => t + 1);
    };
    run();
    const id = setInterval(run, LOOP_MS);
    return () => clearInterval(id);
    // the loop reads the job through jobRef; it only restarts when an SOS starts or ends
  }, [signedIn, job?.clientSosId, job?.acknowledgedAt, update]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = useCallback(async () => {
    setBusy(true);
    try {
      // on duty: the native path (same as the notification bar)
      if (sosNative && duty.status.onDuty) {
        try {
          setNativeSos(await sosNative.send('app'));
          return;
        } catch {
          // off duty after all (ERR_SOS_OFF_DUTY), or the native path failed to start: the JS path below (the server
          // joins both to the FE's one open SOS)
        }
      }
      const open = jobRef.current && jobRef.current.acknowledgedAt === null ? jobRef.current : null;
      if (open) {
        // second press: a fresh fix now (decision 8)
        update((cur) => ({ ...cur, lastFixTryAt: null }));
        return;
      }
      const now = Date.now();
      const first = await lastKnown();
      const j = newJob({
        clientSosId: newUuid(), source: 'app', now, nowIso: formatRecordedAt(now, offsetMinutes()), batteryPct: null,
        locations: first ? [first] : [],
      });
      jobRef.current = j;
      setJob(j);
      await jobStore.setItem(JOB_KEY, JSON.stringify(j)).catch(() => {});
    } finally {
      setBusy(false);
    }
  }, [duty.status.onDuty, update]);

  // forget the JS SOS on sign-out (the server keeps it; the native one is the device's)
  useEffect(() => {
    if (signedIn) return;
    jobRef.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clears state on sign-out
    setJob(null);
    setNativeSos(null);
    void jobStore.removeItem(JOB_KEY).catch(() => {});
  }, [signedIn]);

  const appSnap = job ? jobSnapshot(job, smsBackup) : null;
  const shown = pickSos(nativeSos, appSnap);
  // an acknowledged SOS is kept 12 h: natively by getSosStatus, for the JS one when it is loaded at app start
  const sos = shown;

  const value = useMemo<SosCtx>(() => ({ sos, online, smsBackup: sos?.smsBackup ?? smsBackup, busy, send }), [sos, online, smsBackup, busy, send]);
  return <C.Provider value={value}>{children}</C.Provider>;
}
