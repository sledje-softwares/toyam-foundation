// D93 Payments (⋮ on the case list; docs/27 "Field app"). Question: "Did this money reach me?".
// One action per row: open it (the answer is on the payment's screen). Payments to check first, then newest.
// Online only: no copy is kept on the phone, so with no signal the screen says so.
import { Stack, useRouter } from 'expo-router';
import { useMemo } from 'react';
import { FlatList, Text, View } from 'react-native';
import { usePayments } from '../src/payments/usePayments';
import { paymentRow, sortPayments, type FieldPayment } from '../src/ui-logic/payments';
import { useOffline } from '../src/ui/OutboxProvider';
import { Banner, Card, Chip, EmptyState, SectionLabel, SkeletonList, ThemedRefreshControl, space, typo, useRefresh, useSnackbar } from '../src/ui/ux';

type Item = { kind: 'label'; key: string; text: string } | { kind: 'row'; key: string; p: FieldPayment };

export default function Payments() {
  const router = useRouter();
  const snackbar = useSnackbar();
  const online = useOffline().snapshot.online;
  const st = usePayments();
  const refresh = useRefresh(async () => {
    if (!(await st.reload())) snackbar.show({ message: 'Could not refresh. Check the signal.', kind: 'error' });
  });

  const items = useMemo<Item[]>(() => {
    const list = sortPayments(st.payments ?? []);
    const waiting = list.filter((p) => p.status === 'awaiting_fe');
    const rest = list.filter((p) => p.status !== 'awaiting_fe');
    const out: Item[] = [];
    if (waiting.length > 0) {
      out.push({ kind: 'label', key: 'l-check', text: 'To check' });
      for (const p of waiting) out.push({ kind: 'row', key: p.payment_id, p });
    }
    if (rest.length > 0) {
      if (waiting.length > 0) out.push({ kind: 'label', key: 'l-earlier', text: 'Earlier' });
      for (const p of rest) out.push({ kind: 'row', key: p.payment_id, p });
    }
    return out;
  }, [st.payments]);

  const title = 'Payments';
  if (!st.loaded) return <View style={{ flex: 1, paddingTop: space.lg }}><Stack.Screen options={{ title }} /><SkeletonList count={3} /></View>;
  if (st.payments === null) {
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen options={{ title }} />
        <EmptyState
          icon="wifi-off" title="Could not load your payments" body={online ? 'Try again in a moment.' : 'Payments need signal.'}
          actionLabel="Try again" onAction={refresh.onRefresh}
        />
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ title }} />
      {!online ? <Banner kind="offline" text="No signal. This list may be old; answering needs signal." /> : null}
      <FlatList
        data={items}
        keyExtractor={(i) => i.key}
        contentContainerStyle={{ padding: space.gutter, paddingBottom: space.xxxl }}
        refreshControl={<ThemedRefreshControl {...refresh} />}
        ListEmptyComponent={<EmptyState icon="document" title="No payments yet" body="When the office pays you for a case, it shows here." />}
        renderItem={({ item, index }) => {
          if (item.kind === 'label') return <SectionLabel style={index > 0 ? { marginTop: space.section - space.md } : undefined}>{item.text}</SectionLabel>;
          const v = paymentRow(item.p);
          return (
            <Card
              onPress={() => router.push({ pathname: '/payment/[id]', params: { id: item.p.payment_id } })}
              accessibilityLabel={v.a11y} accessibilityHint="Opens the payment" style={{ marginBottom: space.betweenCards, gap: 2 }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                <Text style={[typo.cardTitle, { flex: 1, fontVariant: ['tabular-nums'] }]} numberOfLines={1}>{v.amount}</Text>
                <Chip label={v.status.label} tone={v.status.tone} />
              </View>
              <Text style={typo.secondary} numberOfLines={1}>{`${v.caseRef} · ${v.line}`}</Text>
              {v.txn ? <Text style={typo.meta} numberOfLines={1}>{v.txn}</Text> : null}
            </Card>
          );
        }}
      />
    </View>
  );
}
