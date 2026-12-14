// D85 agreement screen (docs/22 "Screens → Field app"), one step at a time. The FE's moment: at home or at a print
// shop, phone in one hand, maybe weak signal.
//   1 get    "Your agreement is ready" — Download PDF (the phone's browser saves it to Downloads and opens it; from
//            there the FE prints or shares it to a print shop). "Print all N pages, sign at the bottom of every page,
//            then send it back here."
//   2 send   "Send the signed agreement" — Photograph pages (camera in page mode) or Choose scanned PDF; the office's
//            reason first when it asked again.
//   3 sent   "Sent, waiting for the office to check".
// Online only; while sending, the screen shows "Sending page k of N" and keeps trying until it is sent or the FE
// leaves (leaving asks first). Steps from src/joining/view.ts agreementStep (tested).
import * as DocumentPicker from 'expo-document-picker';
import { Stack, useNavigation, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Linking, ScrollView, Text, View } from 'react-native';
import { useAuth } from '../../src/auth';
import { fileLink, joiningServer } from '../../src/joining/api';
import { asJoiningError, JoiningError } from '../../src/joining/errors';
import { checkPagesTotal } from '../../src/joining/files';
import { newPagesJob, newScanJob, runWithRetry, sendPages, sendScan } from '../../src/joining/flow';
import { clearFolder, markDownloaded, preparePdf, PrepareError, readDownloaded } from '../../src/joining/native';
import { useJoining } from '../../src/joining/useJoining';
import { agreementStep, printInstruction, type AgreementStep } from '../../src/joining/view';
import { newUuid } from '../../src/outbox/runtime';
import { JoiningCamera, type PreparedPage } from '../../src/ui/joining/JoiningCamera';
import {
  BottomBar, Button, Card, EmptyState, Facts, Icon, ProgressBar, SectionLabel, SkeletonList, colors, formatDmyTime, radius,
  space, tones, typo, useConfirm, useSnackbar,
} from '../../src/ui/ux';

/** The part of the native-stack navigation used here (expo-router's useNavigation is untyped for this event). */
interface LeaveGuardNav {
  addListener(type: 'beforeRemove', cb: (e: { preventDefault(): void; data: { action: unknown } }) => void): () => void;
  dispatch(action: unknown): void;
}

type Sending = { what: 'pages' | 'scan'; done: number; total: number; note: string | null };

/** Refusals after which the screen reloads (someone else changed the agreement meanwhile). */
const RELOAD_ON = new Set(['agreement_withdrawn', 'copy_under_review', 'already_signed', 'not_found']);

export default function JoiningAgreement() {
  const router = useRouter();
  const navigation = useNavigation() as unknown as LeaveGuardNav;
  const snackbar = useSnackbar();
  const confirm = useConfirm();
  const { session } = useAuth();
  const uid = session?.user.id ?? null;
  const j = useJoining(false);
  const [downloaded, setDownloaded] = useState<Set<string>>(new Set());
  const [override, setOverride] = useState<'get' | 'send' | null>(null);
  const [camera, setCamera] = useState(false);
  const [sending, setSending] = useState<Sending | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const open = useRef(true);
  const sendingRef = useRef(false);

  useEffect(() => {
    open.current = true;
    void readDownloaded().then((s) => { if (open.current) setDownloaded(s); });
    void clearFolder('pages');
    void clearFolder('scan');
    return () => {
      open.current = false;
      void clearFolder('pages');
      void clearFolder('scan');
    };
  }, []);

  // leaving while pages are on their way: ask first (the photos are not kept)
  useEffect(() => {
    const unsub = navigation.addListener('beforeRemove', (e) => {
      if (!sendingRef.current) return;
      e.preventDefault();
      void confirm({
        title: 'Stop sending?', body: 'The signed agreement has not reached the office yet. If you leave, you will have to send it again.',
        confirmLabel: 'Leave', cancelLabel: 'Keep sending', tone: 'warning',
      }).then((ok) => { if (ok) { sendingRef.current = false; navigation.dispatch(e.data.action); } });
    });
    return unsub;
  }, [navigation, confirm]);

  const base = j.view ? agreementStep(j.view, downloaded) : null;
  const step: AgreementStep | null = base && (base.kind === 'get' || base.kind === 'send') && override
    ? (override === 'get' ? { kind: 'get', agreement: base.agreement } : { kind: 'send', agreement: base.agreement, again: base.kind === 'send' ? base.again : null })
    : base;

  async function download(agreementId: string) {
    setDownloading(true);
    try {
      const url = await fileLink('agreement', agreementId, true);
      await Linking.openURL(url);
      await markDownloaded(agreementId);
      if (open.current) setDownloaded((s) => new Set(s).add(agreementId));
      snackbar.show({ message: 'Downloading. Open it from the notification to print or share it.', kind: 'info', duration: 6000 });
    } catch (e) {
      snackbar.show({ message: e instanceof JoiningError ? e.message : 'The PDF could not be opened. Try again.', kind: 'error' });
    } finally {
      if (open.current) setDownloading(false);
    }
  }

  async function finishSend(run: (onProgress: (done: number, total: number) => void) => Promise<void>, what: Sending['what'], total: number) {
    setFailure(null);
    sendingRef.current = true;
    setSending({ what, done: 0, total, note: null });
    try {
      await runWithRetry(() => run((done, t) => { if (open.current) setSending((s) => (s ? { ...s, done, total: t, note: null } : s)); }), {
        isOpen: () => open.current && sendingRef.current,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        onRetry: (e) => { if (open.current) setSending((s) => (s ? { ...s, note: e.message } : s)); },
      });
      sendingRef.current = false;
      if (!open.current) return;
      await j.reload();
      setSending(null);
      setOverride(null);
      snackbar.show({ message: 'Signed agreement sent', kind: 'success' });
    } catch (e) {
      sendingRef.current = false;
      if (!open.current) return;
      const err = asJoiningError(e);
      setSending(null);
      if (RELOAD_ON.has(err.code)) {
        await j.reload();
        snackbar.show({ message: err.message, kind: 'info' });
      } else {
        setFailure(err.message);
      }
    } finally {
      void clearFolder('pages');
      void clearFolder('scan');
    }
  }

  function sendPhotos(agreementId: string, pages: PreparedPage[]) {
    setCamera(false);
    if (!uid) return;
    const fit = checkPagesTotal(pages.map((p) => p.photo.size));
    if (!fit.ok) {
      setFailure(fit.message);
      void clearFolder('pages');
      return;
    }
    const job = newPagesJob(agreementId, newUuid(), pages);
    void finishSend((onProgress) => sendPages(joiningServer, uid, job, onProgress), 'pages', pages.length);
  }

  async function chooseScan(agreementId: string) {
    if (!uid) return;
    const res = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', multiple: false, copyToCacheDirectory: true });
    if (res.canceled || !res.assets[0]) return;
    const a = res.assets[0];
    let pdf;
    try {
      pdf = await preparePdf({ uri: a.uri, mimeType: a.mimeType, name: a.name, size: a.size });
    } catch (e) {
      setFailure(e instanceof PrepareError ? e.message : 'This file could not be read. Choose it again.');
      return;
    }
    const job = newScanJob(agreementId, newUuid(), pdf);
    void finishSend(() => sendScan(joiningServer, uid, job), 'scan', 1);
  }

  const title = 'Joining agreement';
  if (!j.loaded) {
    return <View style={{ flex: 1, paddingTop: space.lg }}><Stack.Screen options={{ title }} /><SkeletonList count={2} /></View>;
  }
  if (!j.view || !step) {
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen options={{ title }} />
        <EmptyState icon="wifi-off" title="Could not load your agreement" body="The agreement needs a signal." actionLabel="Try again" onAction={() => void j.reload()} />
      </View>
    );
  }

  // ---- sending: the only thing on screen
  if (sending) {
    const text = sending.what === 'scan' ? 'Sending the scan'
      : `Sending page ${Math.min(sending.done + 1, sending.total)} of ${sending.total}`;
    return (
      <View style={{ flex: 1, padding: space.gutter }}>
        <Stack.Screen options={{ title }} />
        <Card style={{ gap: space.md }}>
          <Text style={typo.cardTitle} accessibilityLiveRegion="polite">{sending.done >= sending.total && sending.what === 'pages' ? 'Finishing…' : `${text}…`}</Text>
          <ProgressBar fraction={sending.total > 0 ? sending.done / sending.total : 0} tone={sending.note ? 'needs' : 'info'} />
          {sending.note ? <Text style={[typo.secondary, { color: tones.needs.fg }]}>{sending.note}</Text> : null}
          <Text style={typo.secondary}>Keep this screen open until it is sent.</Text>
        </Card>
      </View>
    );
  }

  // ---- 3 sent / nothing to sign
  if (step.kind === 'sent' || step.kind === 'none') {
    const sent = step.kind === 'sent';
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen options={{ title }} />
        <EmptyState
          icon={sent || step.signed ? 'check' : 'clock'}
          title={sent ? 'Sent, waiting for the office to check' : step.signed ? 'Your agreement is signed' : 'The office is preparing your agreement'}
          body={sent ? `Sent on ${formatDmyTime(step.sentAt)}` : step.signed ? undefined : 'You will see it here when it is ready.'}
          actionLabel={step.kind === 'none' && step.signed ? 'My documents' : 'Back to my cases'}
          onAction={() => (step.kind === 'none' && step.signed ? router.replace('/joining/documents') : router.back())}
        />
      </View>
    );
  }

  const a = step.agreement;
  const failureBox = failure ? (
    <View style={{ padding: space.md, borderRadius: radius.sm, backgroundColor: tones.late.bg, borderWidth: 1, borderColor: tones.late.border }} accessibilityRole="alert">
      <Text style={[typo.body, { color: tones.late.fg }]}>{failure}</Text>
    </View>
  ) : null;

  // ---- 1 get the PDF
  if (step.kind === 'get') {
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen options={{ title }} />
        <ScrollView contentContainerStyle={{ padding: space.gutter, gap: space.lg }}>
          <SectionLabel style={{ marginBottom: 0 }}>Step 1 of 2</SectionLabel>
          <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
            <Icon name="document" size={28} color={colors.action} />
            <Text style={[typo.screenTitle, { flex: 1 }]} accessibilityRole="header">Your agreement is ready</Text>
          </View>
          <Text style={typo.body}>{printInstruction(a.page_count)}</Text>
          <Facts items={[{ label: 'Pages', value: a.page_count }, { label: 'Version', value: a.version }]} />
          {failureBox}
          <Button label="I have printed and signed it" variant="quiet" onPress={() => setOverride('send')} />
        </ScrollView>
        <BottomBar>
          <Button label="Download PDF" icon="document" busy={downloading} onPress={() => void download(a.id)} />
        </BottomBar>
      </View>
    );
  }

  // ---- 2 send the signed copy
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ title }} />
      <ScrollView contentContainerStyle={{ padding: space.gutter, gap: space.lg }}>
        <SectionLabel style={{ marginBottom: 0 }}>Step 2 of 2</SectionLabel>
        {step.again ? (
          <View style={{ padding: space.md, borderRadius: radius.sm, backgroundColor: tones.needs.bg, borderWidth: 1, borderColor: tones.needs.border }} accessibilityRole="alert">
            <Text style={[typo.bodyStrong, { color: tones.needs.fg }]}>{`Send again: ${step.again}`}</Text>
          </View>
        ) : null}
        <Text style={typo.screenTitle} accessibilityRole="header">Send the signed agreement</Text>
        <Text style={typo.body}>
          {a.page_count === 1 ? 'Photograph the signed page, or choose a scanned PDF.' : `Photograph every page in order, page 1 to ${a.page_count}, or choose a scanned PDF.`}
        </Text>
        {failureBox}
        <Button label="Download the agreement again" variant="quiet" busy={downloading} onPress={() => void download(a.id)} />
      </ScrollView>
      <BottomBar>
        <View style={{ gap: space.sm }}>
          <Button label="Photograph pages" icon="camera" onPress={() => { setFailure(null); setCamera(true); }} />
          <Button label="Choose scanned PDF" icon="document" variant="secondary" onPress={() => { setFailure(null); void chooseScan(a.id); }} />
        </View>
      </BottomBar>
      {camera ? (
        <JoiningCamera mode="pages" visible total={a.page_count} onClose={() => setCamera(false)} onSend={(pages) => sendPhotos(a.id, pages)} />
      ) : null}
    </View>
  );
}
