// Alert (design brief in README): "Who needs help, where, and has anyone answered?" Opened by the full-screen alarm
// (toyamalert://sos/<id>, over the lock screen), by an SOS banner on Home or from Recent.
//   top:    red header — SOS · name, "Raised 10:41 · 3 min ago", Call <first name>; green once acknowledged
//   middle: Locations, newest first (the first one bigger, "Latest"), each with Open in Maps
//   bottom: orchestrator / admin: note + big Acknowledge · office: "Ringing until an orchestrator acknowledges."
//           · acknowledged: green "Acknowledged by Rahul at 10:45 · note" + Close
// "Acknowledge" on the notification opens this with ?ack=<token>: acknowledged at once (src/ui/useAckLink.ts).
// Several open SOS: a switcher above the header. Realtime refresh while open (AlarmProvider.version).
// An "sms:<short id>" id (decision 11: an SOS SMS this phone received, not linked to a server SOS yet) opens
// src/ui/SmsAlertScreen.tsx instead.
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Linking, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { autoOpen } from '../../src/alarm/autoOpen';
import { alarmNative } from '../../src/alarm/native';
import { useAuth } from '../../src/auth';
import { fetchSos } from '../../src/server';
import { sortLocations } from '../../src/sos/parse';
import type { Sos } from '../../src/sos/types';
import { isSmsRingId } from '../../src/sms/sosSms';
import { ACK_NOTE_MAX, alertView, cleanNote, switcher } from '../../src/sos/view';
import { useAlarm } from '../../src/ui/AlarmProvider';
import { Button, Loading, SectionLabel } from '../../src/ui/kit';
import { LocationCard } from '../../src/ui/LocationCard';
import { SmsAlertScreen } from '../../src/ui/SmsAlertScreen';
import { useAckLink } from '../../src/ui/useAckLink';
import { colors, hairline, radius, space, tones, typo } from '../../src/ui/theme';

const TICK_MS = 30_000;

/** detail (table read) merged with the active_sos() row: phone and locations from both */
function merge(detail: Sos | null, fromActive: Sos | undefined): Sos | null {
  if (!detail) return fromActive ?? null;
  if (!fromActive) return detail;
  return {
    ...detail,
    fePhone: detail.fePhone ?? fromActive.fePhone,
    feName: detail.feName === 'Field operator' ? fromActive.feName : detail.feName,
    locations: sortLocations([...detail.locations, ...fromActive.locations]),
  };
}

/** The route param: the server SOS id, or "sms:<short id>" (decision 11; may arrive URL-encoded). */
function routeId(raw: unknown): string {
  let s = String(raw ?? '');
  try {
    s = decodeURIComponent(s);
  } catch {
    // keep as is
  }
  return s.trim().toLowerCase();
}

export default function AlertRoute() {
  const { id: rawId, ack: rawAck } = useLocalSearchParams<{ id: string; ack?: string }>();
  const id = routeId(rawId);
  const ack = typeof rawAck === 'string' ? rawAck : undefined;
  useEffect(() => autoOpen.markSeen(id), [id]);
  // an SOS SMS the server has not linked yet has its own screen (works offline)
  return isSmsRingId(id) ? <SmsAlertScreen ringId={id} ack={ack} /> : <AlertScreen id={id} ack={ack} />;
}

function AlertScreen({ id, ack }: { id: string; ack?: string }) {
  const insets = useSafeAreaInsets();
  const { profile } = useAuth();
  const alarm = useAlarm();
  const [detail, setDetail] = useState<Sos | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [ackError, setAckError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  const apply = useCallback((res: Awaited<ReturnType<typeof fetchSos>>) => {
    if (res.ok) {
      setDetail(res.value);
      setFailed(false);
    } else setFailed(true);
    setLoaded(true);
  }, []);
  const load = useCallback(() => fetchSos(id).then(apply), [id, apply]);

  // reload on every realtime event (new location, acknowledgement) and every 30 s ("x min ago")
  useEffect(() => {
    void fetchSos(id).then(apply);
  }, [id, apply, alarm.version]);
  useEffect(() => {
    const t = setInterval(() => {
      setNow(new Date());
      void load();
    }, TICK_MS);
    return () => clearInterval(t);
  }, [load]);

  // keep this screen over the lock screen while it is open (the ring sets it too)
  useEffect(() => {
    void alarmNative?.setShowOverLockScreen(true);
    return () => {
      void alarmNative?.setShowOverLockScreen(false);
    };
  }, []);

  const fromList = alarm.active?.find((s) => s.id === id) ?? alarm.recent?.find((s) => s.id === id);
  const sos = merge(detail, fromList);
  const view = useMemo(() => (sos ? alertView(sos, profile?.role ?? null, now) : null), [sos, profile?.role, now]);
  const others = switcher(alarm.active ?? [], id);

  // acknowledged elsewhere while this phone still rings: stop here at once
  useEffect(() => {
    if (view?.acknowledged && alarm.ringing.ringing.includes(id)) void alarmNative?.acknowledged([id]);
  }, [view?.acknowledged, alarm.ringing.ringing, id]);

  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));

  async function acknowledge() {
    setBusy(true);
    setAckError(null);
    const err = await alarm.acknowledge(id, cleanNote(note));
    setBusy(false);
    if (err) setAckError(err);
    else void load();
  }
  useAckLink(id, ack, acknowledge);

  if (!view) {
    if (!loaded) return <Loading />;
    return (
      <View style={{ flex: 1, padding: space.gutter, paddingTop: insets.top + space.xxl, gap: space.lg, backgroundColor: colors.screen }}>
        <Text style={typo.cardTitle}>{failed ? 'Could not load this SOS' : 'SOS not found'}</Text>
        <Text style={typo.secondary}>{failed ? 'Check your internet. It loads again by itself.' : 'It may have been raised on another server.'}</Text>
        {failed ? <Button label="Try again" variant="secondary" onPress={() => void load()} /> : null}
        <Button label="Close" variant="quiet" onPress={close} />
      </View>
    );
  }

  const headerBg = view.acknowledged ? colors.acked : colors.sos;
  const sub = view.acknowledged ? colors.onAcked2 : colors.onSos2;

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: colors.screen }}>
      <StatusBar style="light" />
      {/* several open SOS: who else, one tap to switch */}
      {others.length > 0 ? (
        <View style={{ backgroundColor: colors.sosPressed, paddingTop: insets.top }}>
          <ScrollView horizontal contentContainerStyle={{ padding: space.sm, gap: space.sm }} showsHorizontalScrollIndicator={false}>
            <Text style={[typo.label, { color: colors.onSos2, alignSelf: 'center', marginHorizontal: space.xs }]}>
              {`${others.length} SOS open`}
            </Text>
            {others.map((o) => (
              <Pressable
                key={o.id} onPress={() => router.setParams({ id: o.id })}
                accessibilityRole="button" accessibilityState={{ selected: o.current }} accessibilityLabel={`SOS ${o.label}`}
                style={{
                  minHeight: 40, paddingHorizontal: space.md, borderRadius: radius.chip, justifyContent: 'center',
                  backgroundColor: o.current ? colors.card : 'transparent', borderWidth: 1, borderColor: colors.card,
                }}
              >
                <Text style={[typo.chip, { color: o.current ? colors.sos : colors.onSos }]}>{o.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      {/* who and when */}
      <View
        style={{
          backgroundColor: headerBg, paddingHorizontal: space.gutter, paddingBottom: space.lg,
          paddingTop: (others.length > 0 ? 0 : insets.top) + space.lg, gap: space.sm,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
          <Text style={[typo.sosName, { flex: 1 }]} accessibilityRole="header">{view.title}</Text>
          <Pressable
            onPress={close} accessibilityRole="button" accessibilityLabel="Close"
            style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ color: colors.onSos, fontSize: 26, lineHeight: 28, fontWeight: '600' }}>×</Text>
          </Pressable>
        </View>
        <Text style={[typo.body, { color: sub, fontVariant: ['tabular-nums'] }]}>{view.raised}</Text>
        {view.call ? (
          <Button
            label={view.call.label} tone={view.acknowledged ? 'done' : 'onSos'} big
            style={view.acknowledged ? { borderWidth: 1.5, borderColor: colors.card } : undefined}
            onPress={() => void Linking.openURL(view.call!.url)}
          />
        ) : null}
      </View>

      {/* where */}
      <ScrollView contentContainerStyle={{ padding: space.gutter, gap: space.md }} keyboardShouldPersistTaps="handled">
        <SectionLabel style={{ marginBottom: 0 }}>Locations</SectionLabel>
        {view.noLocation ? <Text style={typo.secondary}>{view.noLocation}</Text> : null}
        {view.locations.map((row) => <LocationCard key={row.key} row={row} />)}
        {failed ? <Text style={typo.meta}>Not up to date: no connection to the server.</Text> : null}
      </ScrollView>

      {/* has anyone answered? */}
      <View
        style={{
          borderTopWidth: hairline, borderTopColor: colors.border, padding: space.gutter,
          paddingBottom: insets.bottom + space.gutter, gap: space.sm,
          backgroundColor: view.bottom.kind === 'acknowledged' ? tones.done.bg : colors.card,
        }}
      >
        {view.bottom.kind === 'acknowledge' ? (
          <>
            <TextInput
              value={note} onChangeText={setNote} maxLength={ACK_NOTE_MAX} editable={!busy}
              placeholder="Note (optional), e.g. Calling him now" placeholderTextColor={colors.text3}
              accessibilityLabel="Note for the acknowledgement"
              style={{
                minHeight: 52, borderRadius: radius.button, paddingHorizontal: 14, fontSize: 16, color: colors.text,
                backgroundColor: colors.field, borderWidth: 1, borderColor: colors.border,
              }}
            />
            {ackError ? <Text style={[typo.secondary, { color: tones.late.fg }]} accessibilityRole="alert">{ackError}</Text> : null}
            <Button
              label="Acknowledge" big busy={busy} onPress={() => void acknowledge()}
              accessibilityHint="Stops the ring on every office phone"
            />
          </>
        ) : view.bottom.kind === 'office' ? (
          <Text style={[typo.bodyStrong, { textAlign: 'center', paddingVertical: space.sm }]}>{view.bottom.text}</Text>
        ) : (
          <>
            <Text style={[typo.bodyStrong, { color: tones.done.fg }]} accessibilityRole="alert">{view.bottom.text}</Text>
            {view.bottom.note ? <Text style={typo.body}>{view.bottom.note}</Text> : null}
            <Button label="Close" variant="secondary" onPress={close} style={{ marginTop: space.xs }} />
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}
