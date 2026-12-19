// D81 Case info: what is this case and what did the insurer send? (docs/11 "Case info"; spec docs/21 C).
// Opened from the case header title or the menu. Essentials the operator may already read, their tasks, then the
// files the office shared from the insurer's mail (images in the viewer, PDFs and large images via a link).
// D93: a "Payment" row when the operator has a payment or an agreed fee on the case (opens the payment).
import { Linking, Text, View } from 'react-native';
import type { ThreadFile } from '../../thread/model';
import { colors, space, typo } from '../../theme';
import { SHARED_TITLE, type CaseInfoView } from '../../ui-logic/caseInfo';
import type { CasePaymentView } from '../../ui-logic/payments';
import { BottomSheet } from '../BottomSheet';
import { Chip, Icon, PressableScale } from '../ux';
import { FileChips, ImageGrid } from '../thread/Attachments';

function Heading({ children }: { children: string }) {
  return <Text accessibilityRole="header" style={[typo.label, { marginTop: space.section, marginBottom: space.sm }]}>{children}</Text>;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ paddingVertical: space.xs }}>
      <Text style={typo.meta}>{label}</Text>
      <Text style={typo.body} selectable>{value}</Text>
    </View>
  );
}

export function CaseInfoSheet({ visible, title, view, online, width, onClose, onOpenImage, onOpenFile, payment, onOpenPayment }: {
  visible: boolean;
  title: string;
  view: CaseInfoView;
  online: boolean;
  /** content width for the image grid */
  width: number;
  onClose: () => void;
  onOpenImage: (images: ThreadFile[], index: number) => void;
  onOpenFile: (f: ThreadFile) => void;
  /** D93: own payment / fee on this case (null: none, or not loaded) */
  payment?: CasePaymentView | null;
  onOpenPayment?: (paymentId: string) => void;
}) {
  const shared = view.tiles.length + view.rows.length;
  return (
    <BottomSheet visible={visible} onClose={onClose} title={title} maxHeightRatio={0.9}>
      {view.facts.length > 0 ? (
        <>
          <Heading>Case</Heading>
          {view.facts.map((f) => <Row key={f.label} label={f.label} value={f.value} />)}
        </>
      ) : null}

      {view.parties.length > 0 ? (
        <>
          <Heading>People</Heading>
          {view.parties.map((p) => (
            <View key={p.key} style={{ paddingVertical: space.xs }}>
              <Text style={typo.meta}>{p.role}</Text>
              <Text style={typo.bodyStrong}>{p.name}</Text>
              {p.address ? <Text style={typo.secondary} selectable>{p.address}</Text> : null}
              {p.phone ? (
                <PressableScale
                  onPress={() => { Linking.openURL(`tel:${p.phone}`).catch(() => undefined); }} scaleTo={0.98}
                  accessibilityRole="button" accessibilityLabel={`Call ${p.name}, ${p.phone}`}
                  style={{ minHeight: 44, justifyContent: 'center' }}
                >
                  <Text style={[typo.bodyStrong, { color: colors.action }]}>{`Call ${p.phone}`}</Text>
                </PressableScale>
              ) : null}
            </View>
          ))}
        </>
      ) : null}

      {view.tasks.length > 0 ? (
        <>
          <Heading>{view.tasks.length === 1 ? 'Your task' : 'Your tasks'}</Heading>
          {view.tasks.map((t, i) => (
            <View key={t.id} style={[{ paddingVertical: space.sm }, i > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}>
              <Text style={typo.bodyStrong}>{t.title}</Text>
              <Text style={typo.meta}>{t.status}</Text>
              {t.rows.map((r) => <Row key={r.label} label={r.label} value={r.value} />)}
            </View>
          ))}
        </>
      ) : null}
      {payment ? (
        <>
          <Heading>Payment</Heading>
          {payment.paymentId && onOpenPayment ? (
            <PressableScale
              onPress={() => onOpenPayment(payment.paymentId!)} scaleTo={1} accessibilityRole="button"
              accessibilityLabel={[payment.text, payment.chip?.label].filter(Boolean).join(', ')} accessibilityHint="Opens the payment"
              style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 48, paddingVertical: space.xs }}
            >
              <Text style={[typo.body, { flex: 1 }]}>{payment.text}</Text>
              {payment.chip ? <Chip label={payment.chip.label} tone={payment.chip.tone} /> : null}
              <Icon name="chevron-right" size={20} color={colors.text3} />
            </PressableScale>
          ) : (
            <Text style={[typo.body, { paddingVertical: space.xs }]}>{payment.text}</Text>
          )}
        </>
      ) : null}

      {shared > 0 ? (
        <>
          <Text accessibilityRole="header" style={[typo.label, { marginTop: space.section, marginBottom: space.xs }]}>{`${SHARED_TITLE} (${shared})`}</Text>
          <Text style={typo.meta}>Shared by the office for your visit. Tap to open.</Text>
          <ImageGrid images={view.tiles} width={width} online={online} onOpen={(i) => onOpenImage(view.tiles, i)} />
          <FileChips files={view.rows} onOpen={onOpenFile} />
        </>
      ) : null}

      <View style={{ height: space.lg }} />
    </BottomSheet>
  );
}
