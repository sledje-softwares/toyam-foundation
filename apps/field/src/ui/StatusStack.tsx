import { useRouter } from 'expo-router';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { barView } from '../ui-logic/offline';
import { statusLine } from '../ui-logic/statusLine';
import { Banner, Bar } from './components';
import { StatusLine } from './kit';
import { useOffline } from './OutboxProvider';

/**
 * The sync line wired to the outbox: "Everything sent" / "3 waiting for signal" / "Sending 2 of 5" / "1 not sent".
 * Tap → Outbox. `hideWhenSent` (case screen): renders nothing while everything has reached the office.
 */
export function SyncStatusLine({ hideWhenSent = false, onPress, style }: {
  hideWhenSent?: boolean; onPress?: () => void; style?: StyleProp<ViewStyle>;
}) {
  const router = useRouter();
  const o = useOffline();
  const v = statusLine(o.snapshot);
  if (hideWhenSent && v.allSent) return null;
  return <StatusLine status={v} onPress={onPress ?? (() => router.push('/outbox'))} style={style} />;
}

/** Offline bar (1), gentle 6 h prompt (7) and low-storage banner (8), stacked under the app bar. */
export function StatusStack({ storage = false }: { storage?: boolean }) {
  const router = useRouter();
  const o = useOffline();
  const bar = barView(o.snapshot);
  return (
    <View>
      {bar.visible ? <Bar text={bar.text} tone={bar.tone} onPress={() => router.push('/outbox')} /> : null}
      {o.prompt ? (
        <Banner
          title={o.prompt.title} text={o.prompt.body} action={o.prompt.button}
          onAction={() => { void o.outbox?.sendNow(); o.dismissPrompt(); }} onClose={o.dismissPrompt}
        />
      ) : null}
      {storage && o.storage.banner ? <Banner text={o.storage.banner} /> : null}
    </View>
  );
}
