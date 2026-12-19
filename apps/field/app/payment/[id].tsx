// D93 one payment (from Payments, a case-card chip or the case info; docs/27 "Field app").
// Question: "Did this money reach me?". Top: the amount and its state. Then how it was sent (date, method,
// transaction ID), the office's proof, and this case's fee / sent so far. On a payment that waits for the operator,
// the answer sits in the thumb zone: [Not received / wrong amount] [Received]. Online only (no outbox).
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Linking, ScrollView, Text, TextInput, View } from 'react-native';
import { proofLink, respondToPayment } from '../../src/payments/api';
import { usePayments } from '../../src/payments/usePayments';
import {
  NEEDS_SIGNAL, NOTE_MAX, PROBLEM_CHOICES, answeredText, noteProblem, paymentDetail, paymentRow, receivedConfirm, sortPayments,
  type FieldPayment, type PaymentResponse,
} from '../../src/ui-logic/payments';
import { useOffline } from '../../src/ui/OutboxProvider';
import {
  BottomBar, BottomSheet, Button, Card, Chip, EmptyState, Facts, Icon, ListRow, PressableScale, SectionLabel, SkeletonList,
  colors, haptic, s, space, tones, typo, useConfirm, useSnackbar,
} from '../../src/ui/ux';

type Problem = Exclude<PaymentResponse, 'received'>;
type ProofState = { kind: 'idle' } | { kind: 'loading' } | { kind: 'ready'; url: string } | { kind: 'failed' };

const PROOF_FAILED = 'The proof could not be opened. Try again in a moment.';

function Proof({ p, online }: { p: FieldPayment; online: boolean }) {
  const snackbar = useSnackbar();
  const kind = paymentDetail(p).proof;
  const [state, setState] = useState<ProofState>({ kind: 'idle' });
  const [ratio, setRatio] = useState(4 / 3);
  const [opening, setOpening] = useState(false);

  const loadImage = useCallback(async () => {
    if (!p.proof_path) return;
    setState({ kind: 'loading' });
    const url = await proofLink(p.proof_path);
    setState(url ? { kind: 'ready', url } : { kind: 'failed' });
  }, [p.proof_path]);

  useEffect(() => {
    if (kind === 'image' && online && state.kind === 'idle') void loadImage();
  }, [kind, online, state.kind, loadImage]);

  /** A fresh link each time (they last 5 minutes); the phone's browser / PDF viewer shows the file full size. */
  async function openFull() {
    if (!p.proof_path) return;
    if (!online) { snackbar.show({ message: 'Opening the proof needs signal.', kind: 'info' }); return; }
    setOpening(true);
    const url = await proofLink(p.proof_path);
    setOpening(false);
    if (!url) { snackbar.show({ message: PROOF_FAILED, kind: 'error' }); return; }
    Linking.openURL(url).catch(() => snackbar.show({ message: PROOF_FAILED, kind: 'error' }));
  }

  if (!kind) return null;
  return (
    <>
      <SectionLabel style={{ marginTop: space.section - space.md }}>Proof from the office</SectionLabel>
      {kind === 'pdf' ? (
        <Card padded={false}>
          <ListRow
            first title="Payment proof (PDF)" subtitle={online ? 'Opens in your PDF viewer' : 'Needs signal'}
            left={<Icon name="document" color={colors.text2} />} right={opening ? <ActivityIndicator color={colors.action} /> : null}
            chevron onPress={() => void openFull()} accessibilityHint="Opens the proof"
          />
        </Card>
      ) : state.kind === 'ready' ? (
        <Card padded={false}>
          <PressableScale onPress={() => void openFull()} scaleTo={1} accessibilityLabel="Payment proof. Opens full size.">
            <Image
              source={{ uri: state.url }} resizeMode="contain" accessibilityIgnoresInvertColors
              onLoad={(e) => { const { width, height } = e.nativeEvent.source; if (width > 0 && height > 0) setRatio(width / height); }}
              onError={() => setState({ kind: 'failed' })}
              style={{ width: '100%', aspectRatio: Math.max(ratio, 0.5), maxHeight: 460, backgroundColor: colors.field }}
            />
          </PressableScale>
        </Card>
      ) : state.kind === 'loading' ? (
        <Card style={{ minHeight: 160, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={colors.action} /></Card>
      ) : (
        <Card style={{ gap: space.md }}>
          <Text style={typo.secondary}>{online ? 'The proof could not be loaded.' : 'The proof needs signal to show.'}</Text>
          {online ? <Button label="Try again" variant="secondary" compact onPress={() => void loadImage()} /> : null}
        </Card>
      )}
    </>
  );
}

export default function PaymentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const snackbar = useSnackbar();
  const confirm = useConfirm();
  const online = useOffline().snapshot.online;
  const st = usePayments();
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [choice, setChoice] = useState<Problem>('not_received');
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);

  const p = st.payments?.find((x) => x.payment_id === id) ?? null;
  const others = p ? sortPayments((st.payments ?? []).filter((x) => x.case_id === p.case_id && x.payment_id !== p.payment_id)) : [];
  const title = 'Payment';

  async function answer(response: PaymentResponse, text: string | null): Promise<boolean> {
    if (!p) return false;
    if (!online) { snackbar.show({ message: NEEDS_SIGNAL, kind: 'info' }); return false; }
    setBusy(true);
    const r = await respondToPayment(p.payment_id, response, text);
    setBusy(false);
    if (!r.ok) {
      snackbar.show({ message: r.error.message, kind: 'error' });
      if (r.error.reload) void st.reload();
      return false;
    }
    haptic.success();
    snackbar.show({ message: answeredText(response), kind: 'success' });
    void st.reload();
    return true;
  }

  async function onReceived() {
    if (!p) return;
    const c = receivedConfirm(p);
    if (!(await confirm({ title: c.title, body: c.body, confirmLabel: c.confirm, cancelLabel: 'Not yet' }))) return;
    await answer('received', null);
  }

  async function sendProblem() {
    const problem = noteProblem(note);
    if (problem) { setNoteError(problem); return; }
    if (await answer(choice, note.trim())) { setSheet(false); setNote(''); setNoteError(null); }
  }

  if (!st.loaded) return <View style={{ flex: 1, paddingTop: space.lg }}><Stack.Screen options={{ title }} /><SkeletonList count={2} /></View>;
  if (!p) {
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen options={{ title }} />
        {st.payments === null ? (
          <EmptyState icon="wifi-off" title="Could not load this payment" body={online ? 'Try again in a moment.' : 'Payments need signal.'} actionLabel="Try again" onAction={() => void st.reload()} />
        ) : (
          <EmptyState icon="document" title="Payment not found" body="It may have been removed. Your other payments are in Payments." actionLabel="Open Payments" onAction={() => router.replace('/payments')} />
        )}
      </View>
    );
  }

  const v = paymentDetail(p);
  const outcomeTone = v.outcome ? tones[v.outcome.tone] : null;

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ title }} />
      <ScrollView contentContainerStyle={{ padding: space.gutter, paddingBottom: space.xxxl, gap: space.md }}>
        <Card style={{ gap: space.md }}>
          <View style={{ gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <Text
                style={{ flex: 1, fontSize: 30, lineHeight: 36, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] }}
                accessibilityLabel={v.amountA11y} numberOfLines={1} adjustsFontSizeToFit
              >{v.amount}</Text>
              <Chip label={v.status.label} tone={v.status.tone} />
            </View>
            <Text style={typo.secondary} numberOfLines={2}>{v.caseLine}</Text>
          </View>
          <Facts items={v.facts} />
        </Card>

        {v.outcome && outcomeTone ? (
          <View
            accessible accessibilityRole="text" accessibilityLabel={[v.outcome.title, v.outcome.body].filter(Boolean).join('. ')}
            style={{ flexDirection: 'row', gap: space.md, padding: space.lg, borderRadius: 14, borderWidth: 1, backgroundColor: outcomeTone.bg, borderColor: outcomeTone.border }}
          >
            <Icon name={v.outcome.tone === 'done' ? 'check' : 'alert'} color={outcomeTone.fg} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[typo.bodyStrong, { color: outcomeTone.fg }]}>{v.outcome.title}</Text>
              {v.outcome.body ? <Text style={[typo.body, { color: outcomeTone.fg }]}>{v.outcome.body}</Text> : null}
            </View>
          </View>
        ) : null}

        <Proof p={p} online={online} />

        {v.caseMoney.length > 0 ? (
          <>
            <SectionLabel style={{ marginTop: space.section - space.md }}>{`This case · ${p.case_ref}`}</SectionLabel>
            <Card><Facts items={v.caseMoney} /></Card>
          </>
        ) : null}

        {others.length > 0 ? (
          <>
            <SectionLabel style={{ marginTop: space.section - space.md }}>Other payments on this case</SectionLabel>
            <Card padded={false}>
              {others.map((o, i) => {
                const r = paymentRow(o);
                return (
                  <ListRow
                    key={o.payment_id} first={i === 0} title={r.amount} subtitle={r.line} chevron accessibilityLabel={r.a11y}
                    right={<Chip label={r.status.label} tone={r.status.tone} />}
                    onPress={() => router.push({ pathname: '/payment/[id]', params: { id: o.payment_id } })}
                  />
                );
              })}
            </Card>
          </>
        ) : null}
      </ScrollView>

      {v.canAnswer ? (
        <View>
          {!online ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.gutter, paddingVertical: space.sm, backgroundColor: tones.info.bg }}>
              <Icon name="wifi-off" size={18} color={tones.info.fg} />
              <Text style={[typo.secondary, { flex: 1, color: tones.info.fg }]}>{NEEDS_SIGNAL}</Text>
            </View>
          ) : null}
          <BottomBar>
            <Button
              label="Not received / wrong amount" variant="secondary" disabled={!online || busy}
              onPress={() => { setNoteError(null); setSheet(true); }}
            />
            <Button label="Received" icon="check" busy={busy} disabled={!online} onPress={() => void onReceived()} />
          </BottomBar>
        </View>
      ) : null}

      <BottomSheet
        visible={sheet} onClose={() => { if (!busy) setSheet(false); }} title="What is wrong?"
        footer={<Button label="Send to the office" busy={busy} disabled={!online} onPress={() => void sendProblem()} />}
      >
        <View accessibilityRole="radiogroup" style={{ gap: space.sm }}>
          {PROBLEM_CHOICES.map((c) => {
            const on = c.key === choice;
            return (
              <PressableScale
                key={c.key} onPress={() => setChoice(c.key)} scaleTo={1} haptic="selection"
                accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={c.label}
                style={{
                  flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 52, paddingHorizontal: space.lg, borderRadius: 12,
                  borderWidth: on ? 2 : 1, borderColor: on ? colors.action : colors.border, backgroundColor: on ? colors.actionTint : colors.card,
                }}
              >
                <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? colors.action : colors.text3, alignItems: 'center', justifyContent: 'center' }}>
                  {on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.action }} /> : null}
                </View>
                <Text style={[typo.body, on && { fontWeight: '600' }]}>{c.label}</Text>
              </PressableScale>
            );
          })}
        </View>
        <Text style={[typo.label, { marginTop: space.lg, marginBottom: space.xs }]}>Tell the office what you see</Text>
        <TextInput
          value={note} onChangeText={(t) => { setNote(t); if (noteError) setNoteError(null); }} multiline maxLength={NOTE_MAX}
          placeholder={PROBLEM_CHOICES.find((c) => c.key === choice)?.placeholder} placeholderTextColor={colors.text3}
          accessibilityLabel="Tell the office what you see"
          style={[s.input, { minHeight: 96, paddingVertical: space.md, textAlignVertical: 'top' }, noteError ? { borderColor: tones.late.fg } : null]}
        />
        <View style={{ flexDirection: 'row', marginTop: space.xs, gap: space.sm }}>
          <Text style={[typo.meta, { flex: 1 }, noteError ? { color: tones.late.fg } : null]} accessibilityLiveRegion="polite">
            {noteError ?? (online ? '' : NEEDS_SIGNAL)}
          </Text>
          <Text style={[typo.meta, { fontVariant: ['tabular-nums'] }]}>{`${note.trim().length} / ${NOTE_MAX}`}</Text>
        </View>
      </BottomSheet>
    </View>
  );
}
