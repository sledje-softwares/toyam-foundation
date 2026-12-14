// D89 duty wiring (docs/25 "Phone (field app)"): status of the native duty service, the Start duty flow, End duty,
// the on-screen alert that comes back on every foreground while location is off / permission removed / repeated
// no_fix, the restart of a duty whose service Android stopped (records duty_resumed), and the send of points left on
// the phone. Decisions are pure in src/trail/status.ts + startFlow.ts (tested); this file only connects them.
import * as Linking from 'expo-linking';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { useRouter } from 'expo-router';
import {
  createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode,
} from 'react';
import { AppState, Linking as RNLinking, PermissionsAndroid, Text, TextInput, View } from 'react-native';
import { useAuth } from '../auth';
import { secretStore } from '../lib/secretStore';
import { supabase } from '../lib/supabase';
import { ensureRegisteredDevice, loadDevice } from '../outbox/device';
import { randomBytes } from '../outbox/runtime';
import { trailNative } from '../trail/native';
import { sosNative } from '../sos/native';
import { refreshSmsNumbers } from '../sos/smsNumbers';
import { SMS_OFF_WARNING } from '../sos/status';
import { needsExplanation, runStartDuty, EXPLANATION_VERSION } from '../trail/startFlow';
import {
  ALERT_HIDDEN, END_DUTY_CONFIRM, END_NOTE_MAX, END_REASON_SHEET, NOTIFICATIONS_OFF_WARNING, dutyAlertView, dutyProblem,
  endReasonAnswer, needsEndReason, nextAlert, shouldFlush, shouldRestart, type AlertAction, type CardAction,
} from '../trail/status';
import { OFF_STATUS, type EndReason, type TrailStatus } from '../trail/types';
import { colors, s as legacy, space, tones, typo } from '../theme';
import { BottomSheet } from './BottomSheet';
import { useConfirm } from './Confirm';
import { Icon } from './Icon';
import { Button, Card, ListRow } from './kit';
import { useSnackbar } from './Snackbar';

const SEEN_KEY = 'toyam.field.duty_explained';
const baseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

interface DutyCtx {
  /** false without the native module (Expo Go, an APK built before D89): no duty card */
  available: boolean;
  status: TrailStatus;
  /** the last Start duty stopped at the location permission */
  blocked: 'permission' | null;
  busy: boolean;
  /** card "Start duty": explanation screen first when not seen, else the flow */
  start: () => Promise<void>;
  /** explanation screen "Start duty": remembers it was seen, runs the flow; true when duty started */
  startAfterExplanation: () => Promise<boolean>;
  /** card / alert actions */
  act: (a: CardAction | AlertAction) => Promise<void>;
  /** the "Location is off" notification was tapped (deep link /duty-alert) */
  openAlert: () => void;
}

const C = createContext<DutyCtx | null>(null);

export function useDuty(): DutyCtx {
  const v = useContext(C);
  if (!v) throw new Error('useDuty outside DutyProvider');
  return v;
}

/** The device credential the service sends with (D43). Registers when online; the stored one otherwise. */
async function deviceCreds(preferStored: boolean) {
  if (preferStored) {
    const d = await loadDevice(secretStore).catch(() => null);
    if (d) return d;
  }
  try {
    return await ensureRegisteredDevice(secretStore, supabase, randomBytes);
  } catch {
    return loadDevice(secretStore).catch(() => null);
  }
}

const alertUrl = () => {
  try { return Linking.createURL('duty-alert'); } catch { return undefined; }
};

export function DutyProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const confirm = useConfirm();
  const snackbar = useSnackbar();
  const { session } = useAuth();
  const signedIn = !!session;
  const [status, setStatus] = useState<TrailStatus>(OFF_STATUS);
  const [blocked, setBlocked] = useState<'permission' | null>(null);
  const [busy, setBusy] = useState(false);
  const [alert, dispatch] = useReducer(nextAlert, ALERT_HIDDEN);
  // End duty during a location problem asks why (docs/25 "End duty")
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reason, setReason] = useState<EndReason | null>(null);
  const [note, setNote] = useState('');
  const statusRef = useRef(status);
  useEffect(() => { statusRef.current = status; }, [status]);
  const restarting = useRef(false);

  // status events from the service; while the app is visible a new problem opens the alert
  useEffect(() => {
    if (!trailNative) return;
    return trailNative.onStatus((s) => {
      setStatus(s);
      if (AppState.currentState === 'active') dispatch({ type: 'status', problem: dutyProblem(s) });
    });
  }, []);

  /** App opened or brought back: read the status, restart / flush when needed, then decide the alert. */
  const onForeground = useCallback(async (kind: 'foreground' | 'open') => {
    if (!trailNative || !signedIn) return;
    let st = await trailNative.getStatus().catch(() => null);
    if (!st) return;
    if (shouldRestart(st) && !restarting.current) {
      restarting.current = true;
      try {
        const d = await deviceCreds(true);
        if (d) st = await trailNative.startDuty({ url: baseUrl, anonKey, deviceId: d.device_id, secret: d.secret, alertUrl: alertUrl(), resumed: true });
      } catch {
        // stays "on duty, not running"; tried again at the next foreground
      } finally {
        restarting.current = false;
      }
    } else if (shouldFlush(st)) {
      st = await trailNative.flush().catch(() => st);
    }
    if (!st) return;
    setStatus(st);
    // permission granted in Settings after a refused Start duty: back to "Start duty"
    if (st.permission === 'granted') setBlocked(null);
    dispatch({ type: kind, problem: dutyProblem(st) });
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the native service; state is set after it answers
    void onForeground('foreground');
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void onForeground('foreground'); });
    return () => sub.remove();
  }, [signedIn, onForeground]);

  const runFlow = useCallback(async (): Promise<boolean> => {
    if (!trailNative) return false;
    const native = trailNative;
    setBusy(true);
    try {
      const d = await deviceCreds(false);
      if (!d) {
        snackbar.show({ message: 'Could not start duty. Check the signal and try again.', kind: 'error' });
        return false;
      }
      // D90 decision 11: the SOS SMS numbers again at Start duty (cache kept when offline); SosProvider re-configures
      // the native sender when they change
      const smsNumbers = await refreshSmsNumbers().catch(() => [] as string[]);
      const r = await runStartDuty({
        locationPermission: async () => {
          const p = await Location.getForegroundPermissionsAsync();
          return { granted: p.granted, canAskAgain: p.canAskAgain };
        },
        requestLocationPermission: async () => (await Location.requestForegroundPermissionsAsync()).granted,
        notificationsGranted: async () => (await Notifications.getPermissionsAsync()).granted,
        requestNotifications: async () => (await Notifications.requestPermissionsAsync()).granted,
        locationServicesOn: () => Location.hasServicesEnabledAsync(),
        enableLocationServices: async () => {
          await Location.enableNetworkProviderAsync();
          return Location.hasServicesEnabledAsync();
        },
        start: async () => {
          setStatus(await native.startDuty({ url: baseUrl, anonKey, deviceId: d.device_id, secret: d.secret, alertUrl: alertUrl() }));
        },
        // D90: SOS by SMS needs SEND_SMS; asked here only when there is an SOS SMS number (server or build-time)
        ...(sosNative && smsNumbers.length > 0 ? {
          smsPermission: async () =>
            (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.SEND_SMS)) === PermissionsAndroid.RESULTS.GRANTED,
        } : {}),
      });
      setBlocked(r.blocked);
      if (r.error) snackbar.show({ message: 'Could not start duty. Try again.', kind: 'error' });
      else if (r.started && r.warnNotifications) {
        snackbar.show({ message: NOTIFICATIONS_OFF_WARNING, kind: 'warning', action: { label: 'Settings', onPress: () => void Linking.openSettings() } });
      }
      if (r.started && r.smsBackupOff) {
        snackbar.show({ message: SMS_OFF_WARNING, kind: 'warning', action: { label: 'Settings', onPress: () => void Linking.openSettings() } });
      }
      return r.started;
    } finally {
      setBusy(false);
    }
  }, [snackbar]);

  const start = useCallback(async () => {
    const seen = await secretStore.getItem(SEEN_KEY).catch(() => null);
    if (needsExplanation(seen)) { router.push('/duty-start'); return; }
    await runFlow();
  }, [router, runFlow]);

  const startAfterExplanation = useCallback(async () => {
    await secretStore.setItem(SEEN_KEY, String(EXPLANATION_VERSION)).catch(() => {});
    return runFlow();
  }, [runFlow]);

  const finishEnd = useCallback(async (answer?: { reason: EndReason; note?: string }) => {
    if (!trailNative) return;
    setBusy(true);
    try {
      await trailNative.endDuty(answer?.reason, answer?.note);
      setReasonOpen(false);
      setStatus(await trailNative.getStatus());
      dispatch({ type: 'status', problem: null });
    } catch {
      snackbar.show({ message: 'Could not end duty. Try again.', kind: 'error' });
    } finally {
      setBusy(false);
    }
  }, [snackbar]);

  const end = useCallback(async () => {
    if (!trailNative) return;
    if (needsEndReason(statusRef.current)) {
      dispatch({ type: 'dismiss' });
      setReason(null);
      setNote('');
      setReasonOpen(true);
      return;
    }
    if (!(await confirm({ ...END_DUTY_CONFIRM }))) return;
    await finishEnd();
  }, [confirm, finishEnd]);

  const act = useCallback(async (a: CardAction | AlertAction) => {
    if (!trailNative) return;
    switch (a) {
      case 'start': return start();
      case 'end': return end();
      case 'open_settings':
        dispatch({ type: 'dismiss' });
        await Linking.openSettings().catch(() => {});
        return;
      case 'location_settings':
        dispatch({ type: 'dismiss' });
        await RNLinking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS').catch(() => Linking.openSettings());
        return;
      case 'turn_on_location': {
        setBusy(true);
        try {
          await Location.enableNetworkProviderAsync();
          dispatch({ type: 'dismiss' });
          await trailNative.requestFixNow().catch(() => '');
        } catch {
          // declined: the card keeps saying so; the alert returns at the next foreground
        } finally {
          setBusy(false);
          setStatus(await trailNative.getStatus().catch(() => statusRef.current));
        }
        return;
      }
      case 'try_again': {
        setBusy(true);
        try {
          const kind = await trailNative.requestFixNow();
          if (kind === 'fix') dispatch({ type: 'dismiss' });
          else snackbar.show({ message: 'Still no location. Go under open sky and keep location on.', kind: 'warning' });
        } catch {
          // ignore
        } finally {
          setBusy(false);
          setStatus(await trailNative.getStatus().catch(() => statusRef.current));
        }
        return;
      }
    }
  }, [start, end, snackbar]);

  const openAlert = useCallback(() => { void onForeground('open'); }, [onForeground]);

  const value = useMemo<DutyCtx>(() => ({
    available: !!trailNative, status, blocked, busy, start, startAfterExplanation, act, openAlert,
  }), [status, blocked, busy, start, startAfterExplanation, act, openAlert]);

  const problem = alert.problem;
  const view = problem ? dutyAlertView(problem) : null;
  const answer = endReasonAnswer(reason, note);
  const tone = problem === 'no_fix' ? tones.needs : tones.late;

  return (
    <C.Provider value={value}>
      {children}
      <BottomSheet
        visible={signedIn && alert.visible && !!view && status.onDuty}
        onClose={() => dispatch({ type: 'dismiss' })}
        closeLabel="Not now"
        footer={view ? (
          <View style={{ gap: space.sm }}>
            <Button label={view.primary.label} busy={busy} onPress={() => void act(view.primary.action)} />
            {view.secondary ? <Button label={view.secondary.label} variant="secondary" onPress={() => { const s = view.secondary; if (s) void act(s.action); }} /> : null}
            <Button label="Not now" variant="quiet" onPress={() => dispatch({ type: 'dismiss' })} style={{ alignSelf: 'center' }} />
          </View>
        ) : undefined}
      >
        {view ? (
          <View accessible accessibilityRole="alert" style={{ flexDirection: 'row', gap: space.md, paddingBottom: space.sm }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: tone.bg, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="alert" size={22} color={tone.fg} />
            </View>
            <View style={{ flex: 1, gap: space.xs }}>
              <Text style={[typo.cardTitle, { color: colors.text }]}>{view.title}</Text>
              <Text style={typo.body}>{view.body}</Text>
            </View>
          </View>
        ) : null}
      </BottomSheet>
      <BottomSheet
        visible={signedIn && reasonOpen && status.onDuty}
        onClose={() => setReasonOpen(false)}
        closeLabel={END_REASON_SHEET.cancelLabel}
        footer={
          <View style={{ gap: space.sm }}>
            <Button
              label={END_REASON_SHEET.confirmLabel}
              busy={busy}
              disabled={!answer}
              onPress={() => { if (answer) void finishEnd(answer); }}
            />
            <Button label={END_REASON_SHEET.cancelLabel} variant="quiet" onPress={() => setReasonOpen(false)} style={{ alignSelf: 'center' }} />
          </View>
        }
      >
        <View style={{ gap: space.md, paddingBottom: space.sm }}>
          <View style={{ gap: space.xs }}>
            <Text style={[typo.cardTitle, { color: colors.text }]}>{END_REASON_SHEET.title}</Text>
            <Text style={typo.body}>{END_REASON_SHEET.body}</Text>
          </View>
          <Card padded={false}>
            {END_REASON_SHEET.options.map((o, i) => (
              <ListRow
                key={o.reason}
                first={i === 0}
                title={o.label}
                onPress={() => setReason(o.reason)}
                accessibilityLabel={`${o.label}${reason === o.reason ? ', selected' : ''}`}
                right={reason === o.reason ? <Icon name="check" size={22} color={colors.action} /> : null}
              />
            ))}
          </Card>
          {reason === 'other' ? (
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder={END_REASON_SHEET.notePlaceholder}
              placeholderTextColor={colors.text2}
              maxLength={END_NOTE_MAX}
              autoFocus
              accessibilityLabel={END_REASON_SHEET.notePlaceholder}
              style={legacy.input}
            />
          ) : null}
        </View>
      </BottomSheet>
    </C.Provider>
  );
}
