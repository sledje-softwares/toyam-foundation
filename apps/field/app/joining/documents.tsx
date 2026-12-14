// D85 "My documents" (⋮ on the case list once the agreement is signed; docs/22 "Screens → Field app").
// Question: "Is my agreement signed, and can I get my copy?" One action: Download my copy (the signed PDF; the phone's
// browser saves it to Downloads). A 404 from fe-files means the PDF is still being put together: "not ready yet".
import { Stack, useRouter } from 'expo-router';
import { useState } from 'react';
import { Linking, ScrollView, Text, View } from 'react-native';
import { fileLink } from '../../src/joining/api';
import { JoiningError } from '../../src/joining/errors';
import { useJoining } from '../../src/joining/useJoining';
import { joiningCard } from '../../src/joining/view';
import { JoiningCard } from '../../src/ui/joining/JoiningCard';
import { BottomBar, Button, Card, EmptyState, Facts, Icon, SkeletonList, formatDmy, space, tones, typo, useSnackbar } from '../../src/ui/ux';

export default function MyDocuments() {
  const router = useRouter();
  const snackbar = useSnackbar();
  const j = useJoining(false);
  const [busy, setBusy] = useState(false);
  const title = 'My documents';

  if (!j.loaded) return <View style={{ flex: 1, paddingTop: space.lg }}><Stack.Screen options={{ title }} /><SkeletonList count={1} /></View>;
  if (!j.view) {
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen options={{ title }} />
        <EmptyState icon="wifi-off" title="Could not load your documents" body="Your documents need a signal." actionLabel="Try again" onAction={() => void j.reload()} />
      </View>
    );
  }

  const signed = j.view.signed;
  // a new version to sign (or the first one not signed yet): the same card as on the case list
  const todo = joiningCard(j.view);

  async function download(copyId: string) {
    setBusy(true);
    try {
      await Linking.openURL(await fileLink('signed_copy', copyId, true));
      snackbar.show({ message: 'Downloading your copy.', kind: 'info' });
    } catch (e) {
      const err = e instanceof JoiningError ? e : null;
      snackbar.show({ message: err?.message ?? 'Your copy could not be opened. Try again.', kind: err?.kind === 'not_ready' ? 'info' : 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ title }} />
      <ScrollView contentContainerStyle={{ padding: space.gutter, gap: space.md }}>
        {todo ? <JoiningCard view={todo} onOpen={() => router.push(todo.route)} /> : null}
        {signed ? (
          <Card style={{ gap: space.md }}>
            <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }} accessible>
              <Icon name="check" size={22} color={tones.done.fg} />
              <Text style={[typo.cardTitle, { flex: 1 }]}>{`Agreement signed on ${formatDmy(signed.copy.reviewed_at ?? signed.copy.created_at)}`}</Text>
            </View>
            <Facts items={[{ label: 'Version', value: signed.agreement.version }, { label: 'Pages', value: signed.agreement.page_count }]} />
          </Card>
        ) : null}
        {!signed && !todo ? <EmptyState icon="document" title="No documents yet" /> : null}
      </ScrollView>
      {signed ? (
        <BottomBar>
          <Button label="Download my copy" icon="document" busy={busy} onPress={() => void download(signed.copy.id)} />
        </BottomBar>
      ) : null}
    </View>
  );
}
