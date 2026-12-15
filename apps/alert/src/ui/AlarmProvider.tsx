// Everything the screens need about "will this phone ring" and the open SOS, for a signed-in staff member:
//   - native setup (permissions, battery, internet, Firebase) re-read on every foreground;
//   - registration of this phone (register_alert_device → native credential; again when the FCM token or user changes);
//   - open SOS (active_sos) + recent SOS, refreshed by realtime on sos_alerts / sos_locations and every 30 s while open;
//   - the native ringing state: rings the open SOS it saw (late / missing push), stops the ones the server no longer
//     lists as open, and opens the alert screen when a new SOS starts ringing while the app is in front;
//   - Sign out (refused while ringing; unregisters the phone first).
//   - SOS by SMS (decision 11): the FE list (sos_sms_senders()) handed to native when online (start, foreground, every
//     10 min at most); the native SMS queue (getSmsAlerts, onSms); queued SMS forwarded and offline acknowledgements
//     sent when online (forward first for the sos_id, then acknowledge_sos with the user's session); offline Acknowledge
//     of an SMS ring for orchestrator / admin.
// Decisions are pure functions (src/setup/status.ts, src/alarm/registration.ts, src/sos/reconcile.ts).
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { useAuth } from '../auth';
import { autoOpen } from '../alarm/autoOpen';
import { alarmNative } from '../alarm/native';
import { registrationDecision, signOutBlock } from '../alarm/registration';
import { NOT_RINGING, type RingingState } from '../alarm/ringing';
import { env } from '../lib/env';
import * as server from '../server';
import { SMS_RESTRICTED_SDK, type FixAction, type NativeSetup, type Registration } from '../setup/status';
import { canAcknowledge } from '../lib/roles';
import { ackPlan, acksToSend, SENDERS_REFRESH_MS, type SmsAlert } from '../sms/alerts';
import { shortOfRingId } from '../sms/sosSms';
import { payloadForRing } from '../sos/payload';
import { newlyRinging, reconcile } from '../sos/reconcile';
import type { Sos } from '../sos/types';

const REFRESH_MS = 30_000;

type AlarmState = {
  native: boolean;
  setup: NativeSetup | null;
  registration: Registration;
  ringing: RingingState;
  /** open SOS, newest first (null until the first successful read) */
  active: Sos[] | null;
  recent: Sos[] | null;
  /** SOS SMS received by this phone (native queue), newest first */
  sms: SmsAlert[];
  /** last read failed (offline) */
  loadError: boolean;
  /** bumps on every realtime event: screens with their own data reload on it */
  version: number;
  refresh: () => Promise<void>;
  refreshSetup: () => Promise<void>;
  fix: (action: FixAction) => Promise<void>;
  testRing: () => Promise<void>;
  acknowledge: (id: string, note: string | null) => Promise<string | null>;
  /** an SMS ring ("sms:<short id>") on this phone, works offline: null on success, otherwise why not */
  acknowledgeSms: (ringId: string, note: string | null) => Promise<string | null>;
  /** null on success, otherwise why not */
  signOut: () => Promise<string | null>;
};

const Ctx = createContext<AlarmState | null>(null);

export function AlarmProvider({ children }: { children: ReactNode }) {
  const { session, profile, signOutSession } = useAuth();
  const [setup, setSetup] = useState<NativeSetup | null>(null);
  const [registration, setRegistration] = useState<Registration>('unknown');
  const [ringing, setRinging] = useState<RingingState>(NOT_RINGING);
  const [active, setActive] = useState<Sos[] | null>(null);
  const [recent, setRecent] = useState<Sos[] | null>(null);
  const [sms, setSms] = useState<SmsAlert[]>([]);
  const sendersAtRef = useRef(0);
  const sendingAcksRef = useRef(false);
  const [loadError, setLoadError] = useState(false);
  const [version, setVersion] = useState(0);
  const ringingRef = useRef<RingingState>(NOT_RINGING);
  const registeringRef = useRef(false);
  const signedIn = !!session && !!profile;
  const profileId = profile?.userId ?? null;
  const role = profile?.role ?? null;

  // ------------------------------------------------------------------ native setup

  const refreshSetup = useCallback(async () => {
    if (!alarmNative) return;
    // on failure keep the last known state
    await alarmNative.getSetup().then(setSetup, () => undefined);
  }, []);

  // the Acknowledge action on the alarm notification (the server checks the role again)
  useEffect(() => {
    if (signedIn) void alarmNative?.setCanAcknowledge(canAcknowledge(role)).catch(() => undefined);
  }, [signedIn, role]);

  // ------------------------------------------------------------------ registration

  const register = useCallback(async () => {
    if (!alarmNative || !profileId || registeringRef.current) return;
    registeringRef.current = true;
    try {
      const token = await alarmNative.getToken();
      if (!token) {
        setRegistration('no_push');
        return;
      }
      const decision = registrationDecision({ credential: await alarmNative.getCredential(), token, profileId });
      if (decision.kind === 'keep') {
        setRegistration('registered');
        return;
      }
      setRegistration('registering');
      if (decision.kind === 'replace') {
        // best effort: the old row may belong to another user (then the server refuses) or be finished already
        await server.unregisterAlertDevice(decision.oldDeviceId).catch(() => undefined);
      }
      const res = await server.registerAlertDevice(token, Constants.expoConfig?.version ?? '0.0.0');
      if (!res.ok) {
        setRegistration('failed');
        return;
      }
      await alarmNative.setCredential({
        deviceId: res.value.deviceId, secret: res.value.secret, url: env.url, anonKey: env.anonKey, token, profileId,
      });
      setRegistration('registered');
    } catch {
      setRegistration('failed');
    } finally {
      registeringRef.current = false;
    }
  }, [profileId]);

  // ------------------------------------------------------------------ SOS by SMS (decision 11)

  const loadSms = useCallback(async () => {
    if (!alarmNative?.sms) return;
    await alarmNative.getSmsAlerts().then(setSms, () => undefined);
  }, []);

  /** FE list for naming an SMS sender offline; at most every 10 min (and when forced: app start / foreground) */
  const refreshSenders = useCallback(async (force: boolean) => {
    if (!alarmNative?.sms || !signedIn) return;
    if (!force && Date.now() - sendersAtRef.current < SENDERS_REFRESH_MS) return;
    const res = await server.fetchSmsSenders().catch(() => null);
    if (!res?.ok) return; // offline (or an older server): keep the cached list
    sendersAtRef.current = Date.now();
    await alarmNative.setSmsSenders(res.value).catch(() => undefined);
  }, [signedIn]);

  /** Offline acknowledgements made on this phone: forward the SMS first (for the sos_id), then acknowledge_sos. */
  const sendQueuedAcks = useCallback(async () => {
    const n = alarmNative;
    if (!n?.sms || !signedIn || sendingAcksRef.current) return;
    sendingAcksRef.current = true;
    try {
      for (const a of acksToSend(await n.getSmsAlerts())) {
        let plan = ackPlan(a);
        if (plan.kind === 'forward') {
          const f = await n.forwardSms(a.shortId).catch(() => null);
          if (!f?.ok) continue; // still offline: next time
          plan = f.sosId ? { kind: 'acknowledge', sosId: f.sosId } : { kind: 'drop' };
        }
        if (plan.kind === 'drop') {
          // the server raised nothing for this SMS (unknown sender, …): nothing to acknowledge there
          await n.smsAckSent(a.shortId, false).catch(() => undefined);
          continue;
        }
        const res = await server.acknowledgeSos(plan.sosId, a.ackNote);
        if (!res.ok) continue; // offline or refused: kept, tried again on the next refresh / network event
        await n.smsAckSent(a.shortId, true).catch(() => undefined);
        await n.acknowledged([plan.sosId]).catch(() => undefined);
      }
    } finally {
      sendingAcksRef.current = false;
      void loadSms();
    }
  }, [signedIn, loadSms]);

  // ------------------------------------------------------------------ SOS data

  const refresh = useCallback(async () => {
    if (!signedIn) return;
    const [a, r] = await Promise.all([server.fetchActiveSos(), server.fetchRecentSos()]);
    if (a.ok) setActive(a.value);
    if (r.ok) setRecent(r.value);
    setLoadError(!a.ok || !r.ok);
    void loadSms();
    if (a.ok && alarmNative?.sms) {
      // online: queued SMS to the server, then queued acknowledgements, and the FE list when due
      await alarmNative.flushSms().then(setSms, () => undefined);
      await sendQueuedAcks();
      void refreshSenders(false);
    }
    if (a.ok && alarmNative) {
      // ring what is open and not ringing yet; stop what the server no longer lists as open
      const { toRing, toStop } = reconcile(ringingRef.current.ringing, a.value);
      for (const s of toRing) await alarmNative.ring(payloadForRing(s)).catch(() => undefined);
      await alarmNative.acknowledged(toStop).catch(() => undefined);
    }
  }, [signedIn, loadSms, sendQueuedAcks, refreshSenders]);

  // ------------------------------------------------------------------ wiring

  useEffect(() => {
    if (!alarmNative) return;
    void alarmNative.getRinging().then((s) => {
      ringingRef.current = s;
      setRinging(s);
    }).catch(() => undefined);
    const offRinging = alarmNative.onRinging((s) => {
      const fresh = newlyRinging(ringingRef.current.ringing, s.ringing);
      ringingRef.current = s;
      setRinging(s);
      // a new SOS while the app is in front: show who and where at once (the full-screen intent only fires when locked)
      if (fresh[0] && AppState.currentState === 'active') router.push(`/sos/${encodeURIComponent(fresh[0])}`);
      setVersion((v) => v + 1);
    });
    const offToken = alarmNative.onToken(() => void register());
    // the SMS queue changed or the network came back: read it, send queued acknowledgements
    const offSms = alarmNative.onSms(() => {
      void loadSms();
      void sendQueuedAcks();
    });
    return () => {
      offRinging();
      offToken();
      offSms();
    };
  }, [register, loadSms, sendQueuedAcks]);

  // (state starts empty for each user: the provider is keyed by user id, see KeyedAlarmProvider)
  useEffect(() => {
    if (!signedIn) return;
    void refreshSetup();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start-up read; state is set after the native / server answer
    void register();
    void refresh();
    void refreshSenders(true);
    const off = server.subscribeSos(() => {
      setVersion((v) => v + 1);
      void refresh();
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refresh();
    }, REFRESH_MS);
    const app = AppState.addEventListener('change', (st) => {
      if (st === 'active') {
        void refreshSetup();
        void register();
        void refresh();
        void refreshSenders(true);
      } else if (st === 'background') autoOpen.reset();
    });
    return () => {
      off();
      clearInterval(timer);
      app.remove();
    };
  }, [signedIn, refreshSetup, register, refresh, refreshSenders]);

  // ------------------------------------------------------------------ actions

  const fix = useCallback(async (action: FixAction) => {
    if (!alarmNative) return;
    switch (action) {
      case 'notifications': {
        const sdk = typeof Platform.Version === 'number' ? Platform.Version : 0;
        if (sdk >= 33) {
          const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => null);
          if (res === PermissionsAndroid.RESULTS.GRANTED) break;
        }
        await alarmNative.openSettings('notifications');
        break;
      }
      case 'channel':
      case 'full_screen':
      case 'battery':
        await alarmNative.openSettings(action);
        break;
      case 'register':
        await register();
        break;
      case 'recheck':
        await refresh();
        break;
      case 'sms': {
        const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS).catch(() => null);
        // "never ask again", or blocked by Android 15+ for an app installed from a file ("Allow restricted settings" in
        // the ⋮ menu of App info, SMS_RESTRICTED_HELP): only the app's settings page can turn it on
        const sdk = typeof Platform.Version === 'number' ? Platform.Version : 0;
        if (res === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN
          || (sdk >= SMS_RESTRICTED_SDK && res !== PermissionsAndroid.RESULTS.GRANTED)) await alarmNative.openSettings('app');
        break;
      }
    }
    await refreshSetup();
  }, [refresh, refreshSetup, register]);

  const testRing = useCallback(async () => {
    await alarmNative?.testRing(5);
  }, []);

  const acknowledge = useCallback(async (id: string, note: string | null) => {
    const res = await server.acknowledgeSos(id, note);
    if (!res.ok) {
      if (res.error.code === '42501' || /not allowed|permission|orchestrator/i.test(res.error.message)) {
        return 'Only an orchestrator or admin can acknowledge.';
      }
      return 'Could not acknowledge. Check your internet and try again.';
    }
    // stop here at once; the other phones stop through the stop push / their poll
    await alarmNative?.acknowledged([id]).catch(() => undefined);
    setVersion((v) => v + 1);
    void refresh();
    return null;
  }, [refresh]);

  const acknowledgeSms = useCallback(async (ringId: string, note: string | null) => {
    if (!canAcknowledge(role)) return 'Only an orchestrator or admin can acknowledge.';
    const shortId = shortOfRingId(ringId);
    if (!alarmNative?.sms || !shortId) return 'This phone cannot acknowledge this SOS.';
    try {
      await alarmNative.acknowledgeSmsOffline(shortId, note);
    } catch {
      return 'Could not acknowledge. Try again.';
    }
    await loadSms();
    void sendQueuedAcks(); // goes out now when online, else later
    return null;
  }, [role, loadSms, sendQueuedAcks]);

  const signOut = useCallback(async () => {
    const block = signOutBlock(ringingRef.current.ringing);
    if (block) return block;
    const cred = await alarmNative?.getCredential().catch(() => null);
    if (cred) await server.unregisterAlertDevice(cred.deviceId).catch(() => undefined);
    await alarmNative?.clearCredential().catch(() => undefined);
    await signOutSession();
    return null;
  }, [signOutSession]);

  const value = useMemo<AlarmState>(() => ({
    native: !!alarmNative, setup, registration, ringing, active, recent, sms, loadError, version,
    refresh, refreshSetup, fix, testRing, acknowledge, acknowledgeSms, signOut,
  }), [setup, registration, ringing, active, recent, sms, loadError, version, refresh, refreshSetup, fix, testRing, acknowledge, acknowledgeSms, signOut]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** A fresh provider per signed-in user (no SOS list or registration state carried over to the next user). */
export function KeyedAlarmProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth();
  return <AlarmProvider key={profile?.userId ?? 'signed-out'}>{children}</AlarmProvider>;
}

export function useAlarm(): AlarmState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAlarm outside AlarmProvider');
  return v;
}
