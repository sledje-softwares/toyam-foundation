// Home (design brief in README): "Will this phone ring?" An open SOS comes first (red, tap → alert screen); then the
// status card (Alerts are on / what is missing, one fix button each) with Test ring; then Recent SOS. Sign out in ⋮.
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Modal, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { autoOpen } from '../src/alarm/autoOpen';
import { useAuth } from '../src/auth';
import { roleLabel } from '../src/lib/roles';
import { clock } from '../src/lib/time';
import { statusCard, type Problem } from '../src/setup/status';
import { openSmsAlerts, smsBannerText } from '../src/sms/alerts';
import { recentRow } from '../src/sos/view';
import { useAlarm } from '../src/ui/AlarmProvider';
import { Button, Card, Chip, MoreButton, SectionLabel, StatusMark } from '../src/ui/kit';
import { colors, hairline, radius, size, space, tones, typo } from '../src/ui/theme';

/** Wait for the alert Android (full-screen intent) or the provider may be opening right now: it takes Home's focus. */
const AUTO_OPEN_MS = 700;

function ProblemRow({ p, tone, onFix }: { p: Problem; tone: 'late' | 'needs' | 'info'; onFix: () => void }) {
  return (
    <View style={{ gap: space.xs, paddingTop: space.md, borderTopWidth: hairline, borderTopColor: colors.border }}>
      <Text style={[typo.bodyStrong, { color: tone === 'info' ? colors.text : tones[tone].fg }]}>{p.title}</Text>
      <Text style={typo.secondary}>{p.text}</Text>
      {p.fix ? <Button label={p.fix.label} variant="secondary" compact onPress={onFix} style={{ marginTop: space.xs }} /> : null}
    </View>
  );
}

function Menu({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { profile } = useAuth();
  const { signOut } = useAlarm();
  const insets = useSafeAreaInsets();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setMessage(null);
    onClose();
  };
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
      <Pressable style={{ flex: 1, backgroundColor: colors.overlay }} onPress={close} accessibilityLabel="Close menu" />
      <View
        style={{
          backgroundColor: colors.card, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet,
          padding: space.gutter, paddingBottom: insets.bottom + space.gutter, gap: space.md,
        }}
      >
        <View>
          <Text style={typo.bodyStrong}>{profile?.fullName ?? 'Signed in'}</Text>
          <Text style={typo.secondary}>{roleLabel(profile?.role)}</Text>
        </View>
        {message ? <Text style={[typo.secondary, { color: tones.late.fg }]} accessibilityRole="alert">{message}</Text> : null}
        <Button
          label="Sign out" variant="secondary" tone="sos" busy={busy}
          accessibilityHint="This phone stops ringing for SOS"
          onPress={async () => {
            setBusy(true);
            const why = await signOut();
            setBusy(false);
            if (why) setMessage(why);
            else close();
          }}
        />
        <Button label="Cancel" variant="quiet" style={{ alignSelf: 'center' }} onPress={close} />
      </View>
    </Modal>
  );
}

export default function Home() {
  const insets = useSafeAreaInsets();
  const alarm = useAlarm();
  const [menu, setMenu] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const card = statusCard({ native: alarm.native, setup: alarm.setup, registration: alarm.registration });
  const open = alarm.active ?? [];
  // SOS SMS this phone received that the server has not linked yet (decision 11; works offline)
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const smsOpen = openSmsAlerts(alarm.sms, now);
  const recent = alarm.recent ?? [];
  const testing = alarm.ringing.test;

  // an SOS rings and its alert is not on the screen: open it (src/alarm/autoOpen.ts)
  const ringingIds = alarm.ringing.ringing;
  const [front, setFront] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => setFront(st === 'active'));
    return () => sub.remove();
  }, []);
  useFocusEffect(useCallback(() => {
    if (!front) return;
    const t = setTimeout(() => {
      const id = autoOpen.next(ringingIds);
      if (id) router.push(`/sos/${encodeURIComponent(id)}`);
    }, AUTO_OPEN_MS);
    return () => clearTimeout(t);
  }, [front, ringingIds]));

  async function onRefresh() {
    setRefreshing(true);
    await Promise.all([alarm.refresh(), alarm.refreshSetup()]);
    setRefreshing(false);
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.screen }}>
      <View
        style={{
          paddingTop: insets.top, backgroundColor: colors.card, borderBottomWidth: hairline, borderBottomColor: colors.border,
        }}
      >
        <View style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', paddingLeft: space.gutter, paddingRight: space.xs }}>
          <Text style={[typo.cardTitle, { flex: 1 }]} accessibilityRole="header">Toyam Alert</Text>
          <MoreButton onPress={() => setMenu(true)} label="Account and sign out" />
        </View>
      </View>

      <ScrollView
        contentContainerStyle={{ padding: space.gutter, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
      >
        {smsOpen.map((a) => {
          const t = smsBannerText(a, new Date(now));
          return (
            <Pressable
              key={a.ringId} onPress={() => router.push(`/sos/${encodeURIComponent(a.ringId)}`)}
              accessibilityRole="button" accessibilityLabel={`${t.title}. ${t.line}. Open`}
              android_ripple={{ color: 'rgba(255,255,255,0.25)' }}
              style={({ pressed }) => ({
                backgroundColor: pressed ? colors.sosPressed : colors.sos, borderRadius: radius.card, padding: space.lg,
                minHeight: size.big, flexDirection: 'row', alignItems: 'center', gap: space.md,
              })}
            >
              <View style={{ flex: 1 }}>
                <Text style={[typo.cardTitle, { color: colors.onSos }]} numberOfLines={2}>{t.title}</Text>
                <Text style={[typo.secondary, { color: colors.onSos2 }]}>{t.line}</Text>
              </View>
              <Text style={[typo.button, { color: colors.onSos }]}>Open</Text>
            </Pressable>
          );
        })}

        {open.map((s) => (
          <Pressable
            key={s.id} onPress={() => router.push(`/sos/${s.id}`)}
            accessibilityRole="button" accessibilityLabel={`SOS from ${s.feName}, raised ${clock(s.raisedAt)}. Open`}
            android_ripple={{ color: 'rgba(255,255,255,0.25)' }}
            style={({ pressed }) => ({
              backgroundColor: pressed ? colors.sosPressed : colors.sos, borderRadius: radius.card, padding: space.lg,
              minHeight: size.big, flexDirection: 'row', alignItems: 'center', gap: space.md,
            })}
          >
            <View style={{ flex: 1 }}>
              <Text style={[typo.cardTitle, { color: colors.onSos }]} numberOfLines={1}>{`SOS · ${s.feName}`}</Text>
              <Text style={[typo.secondary, { color: colors.onSos2 }]}>{`Raised ${clock(s.raisedAt)} · waiting for an orchestrator`}</Text>
            </View>
            <Text style={[typo.button, { color: colors.onSos }]}>Open</Text>
          </Pressable>
        ))}

        <Card style={{ gap: space.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
            {card.state === 'loading' ? null : <StatusMark tone={card.state === 'on' ? 'done' : 'late'} />}
            <Text
              style={[typo.cardTitle, { flex: 1, color: card.state === 'off' ? tones.late.fg : colors.text }]}
              accessibilityRole="header"
            >
              {card.title}
            </Text>
          </View>
          {card.line ? <Text style={typo.secondary}>{card.line}</Text> : null}
          {card.problems.map((p) => <ProblemRow key={p.key} p={p} tone="late" onFix={() => p.fix && void alarm.fix(p.fix.action)} />)}
          {card.warnings.map((p) => (
            <ProblemRow key={p.key} p={p} tone={p.key === 'registering' ? 'info' : 'needs'} onFix={() => p.fix && void alarm.fix(p.fix.action)} />
          ))}
          {alarm.native ? (
            <Button
              label={testing ? 'Ringing…' : 'Test ring'} variant="secondary" disabled={testing || alarm.ringing.ringing.length > 0}
              accessibilityHint="Rings this phone for 5 seconds" onPress={() => void alarm.testRing()}
              style={{ marginTop: space.xs }}
            />
          ) : null}
        </Card>

        <SectionLabel style={{ marginTop: space.md, marginBottom: 0 }}>Recent SOS</SectionLabel>
        {alarm.recent === null ? (
          <Text style={typo.secondary}>{alarm.loadError ? 'Could not load. Pull down to try again.' : 'Loading…'}</Text>
        ) : recent.length === 0 ? (
          <Text style={typo.secondary}>No SOS yet.</Text>
        ) : (
          <Card style={{ padding: 0 }}>
            {recent.map((s, i) => {
              const r = recentRow(s);
              return (
                <Pressable
                  key={r.id} onPress={() => router.push(`/sos/${r.id}`)}
                  accessibilityRole="button" accessibilityLabel={`${r.name}, ${r.when}, ${r.state}`}
                  android_ripple={{ color: 'rgba(16,24,40,0.08)' }}
                  style={{
                    minHeight: 64, paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.xs,
                    borderTopWidth: i === 0 ? 0 : hairline, borderTopColor: colors.border,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                    <Text style={[typo.bodyStrong, { flex: 1 }]} numberOfLines={1}>{r.name}</Text>
                    <Text style={typo.meta}>{r.when}</Text>
                  </View>
                  <Chip label={r.state} tone={r.open ? 'late' : 'done'} />
                </Pressable>
              );
            })}
          </Card>
        )}
        {alarm.loadError && alarm.recent !== null ? (
          <Text style={typo.meta}>Not up to date: no connection to the server.</Text>
        ) : null}
      </ScrollView>
      <Menu visible={menu} onClose={() => setMenu(false)} />
    </View>
  );
}
