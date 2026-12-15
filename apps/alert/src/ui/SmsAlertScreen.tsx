// Alert screen of an SOS that reached this phone by SMS and that the server has not linked yet (docs/26-sos.md
// decision 11; route /sos/sms:<short id>). Works with no internet. Same question and order as the server alert screen
// ("Who needs help, where, and has anyone answered?"), from what the SMS carries:
//   top:    red header — "SOS · Feroz Khan" (or "SOS · Unknown sender · check before acting"), "Received by SMS 10:41 ·
//           3 min ago", the sender, Call <first name> / Call the sender
//   note:   "Not yet confirmed by the server" (or why the server did not raise it)
//   middle: the one location from the SMS with Open in Maps (or "No location in the SMS"), battery
//   bottom: orchestrator / admin: note + Acknowledge (stops this phone; sent to the office when online) · office:
//           "Ringing until an orchestrator acknowledges." · acknowledged here: green line + when it is sent + Close
// Once the server links the SMS to its SOS, the screen moves to that SOS (/sos/<id>).
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Linking, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { alarmNative } from '../alarm/native';
import { useAuth } from '../auth';
import { smsAlertView, type SmsAlert } from '../sms/alerts';
import { ACK_NOTE_MAX, cleanNote } from '../sos/view';
import { useAlarm } from './AlarmProvider';
import { Button, Chip, Loading, SectionLabel } from './kit';
import { LocationCard } from './LocationCard';
import { colors, hairline, radius, space, tones, typo } from './theme';
import { useAckLink } from './useAckLink';

const TICK_MS = 30_000;

export function SmsAlertScreen({ ringId, ack }: { ringId: string; ack?: string }) {
  const insets = useSafeAreaInsets();
  const { profile } = useAuth();
  const alarm = useAlarm();
  // the provider's list may not be read yet when the full-screen alert opens this screen
  const [own, setOwn] = useState<SmsAlert[] | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [ackError, setAckError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    void (alarmNative?.sms ? alarmNative.getSmsAlerts() : Promise.resolve([])).then(setOwn, () => setOwn([]));
  }, [alarm.sms]);
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    void alarmNative?.setShowOverLockScreen(true);
    return () => {
      void alarmNative?.setShowOverLockScreen(false);
    };
  }, []);

  const a = alarm.sms.find((x) => x.ringId === ringId) ?? own?.find((x) => x.ringId === ringId) ?? null;
  const linkedTo = a?.sosId ?? null;
  // linked to the server SOS (and not acknowledged on this phone): the full alert screen takes over
  useEffect(() => {
    if (linkedTo && !a?.ackQueued) router.replace(`/sos/${linkedTo}`);
  }, [linkedTo, a?.ackQueued]);

  const view = useMemo(() => (a ? smsAlertView(a, profile?.role ?? null, now) : null), [a, profile?.role, now]);
  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));

  async function acknowledge() {
    setBusy(true);
    setAckError(null);
    const err = await alarm.acknowledgeSms(ringId, cleanNote(note));
    setBusy(false);
    if (err) setAckError(err);
  }
  useAckLink(ringId, ack, acknowledge);

  if (!view) {
    if (own === null) return <Loading />;
    return (
      <View style={{ flex: 1, padding: space.gutter, paddingTop: insets.top + space.xxl, gap: space.lg, backgroundColor: colors.screen }}>
        <Text style={typo.cardTitle}>SOS SMS not found</Text>
        <Text style={typo.secondary}>It may be older than 7 days, or this phone was signed out since.</Text>
        <Button label="Close" variant="quiet" onPress={close} />
      </View>
    );
  }

  const done = view.bottom.kind === 'acknowledged';
  const headerBg = done ? colors.acked : colors.sos;
  const sub = done ? colors.onAcked2 : colors.onSos2;

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: colors.screen }}>
      <StatusBar style="light" />
      {/* who and when */}
      <View style={{ backgroundColor: headerBg, paddingHorizontal: space.gutter, paddingBottom: space.lg, paddingTop: insets.top + space.lg, gap: space.sm }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
          <Text style={[view.unknownSender ? typo.cardTitle : typo.sosName, { flex: 1, color: colors.onSos }]} accessibilityRole="header">
            {view.title}
          </Text>
          <Pressable
            onPress={close} accessibilityRole="button" accessibilityLabel="Close"
            style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ color: colors.onSos, fontSize: 26, lineHeight: 28, fontWeight: '600' }}>×</Text>
          </Pressable>
        </View>
        <Text style={[typo.body, { color: sub, fontVariant: ['tabular-nums'] }]}>{view.received}</Text>
        {view.sender ? <Text style={[typo.secondary, { color: sub }]}>{view.sender}</Text> : null}
        {view.call ? (
          <Button
            label={view.call.label} tone={done ? 'done' : 'onSos'} big
            style={done ? { borderWidth: 1.5, borderColor: colors.card } : undefined}
            onPress={() => void Linking.openURL(view.call!.url)}
          />
        ) : null}
      </View>

      {/* where */}
      <ScrollView contentContainerStyle={{ padding: space.gutter, gap: space.md }} keyboardShouldPersistTaps="handled">
        {view.server ? (
          <View
            accessibilityRole="text"
            style={{ backgroundColor: tones.needs.bg, borderColor: tones.needs.border, borderWidth: 1, borderRadius: radius.card, padding: space.md, gap: space.xs }}
          >
            <Text style={[typo.bodyStrong, { color: tones.needs.fg }]}>{view.server}</Text>
            <Text style={typo.secondary}>Received by SMS on this phone. Other phones ring once it reaches the server.</Text>
          </View>
        ) : null}
        <SectionLabel style={{ marginBottom: 0 }}>Location</SectionLabel>
        {view.location ? <LocationCard row={view.location} /> : <Text style={typo.secondary}>{view.noLocation}</Text>}
        {view.battery && !view.location?.battery ? <Chip label={view.battery} /> : null}
      </ScrollView>

      {/* has anyone answered? */}
      <View
        style={{
          borderTopWidth: hairline, borderTopColor: colors.border, padding: space.gutter,
          paddingBottom: insets.bottom + space.gutter, gap: space.sm,
          backgroundColor: done ? tones.done.bg : colors.card,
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
              accessibilityHint="Stops the ring on this phone; the office is told when this phone is online"
            />
          </>
        ) : view.bottom.kind === 'office' ? (
          <Text style={[typo.bodyStrong, { textAlign: 'center', paddingVertical: space.sm }]}>{view.bottom.text}</Text>
        ) : (
          <>
            <Text style={[typo.bodyStrong, { color: tones.done.fg }]} accessibilityRole="alert">{view.bottom.text}</Text>
            {view.bottom.note ? <Text style={typo.body}>{view.bottom.note}</Text> : null}
            <Text style={typo.secondary}>{view.bottom.sync}</Text>
            <Button label="Close" variant="secondary" onPress={close} style={{ marginTop: space.xs }} />
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}
