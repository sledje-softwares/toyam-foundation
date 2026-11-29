// One thread row: own messages on the right with ticks, office / system messages on the left.
import { memo } from 'react';
import { Text, View } from 'react-native';
import { clockTime } from '../../thread/days';
import { rowFallbackText, rowMeta, type ThreadFile, type ThreadRow } from '../../thread/model';
import { colors } from '../../theme';
import { FileChips, ImageGrid } from './Attachments';
import { PressableScale } from '../ux';

const BLUE = '#1e88e5';

export const Bubble = memo(function Bubble({ row, width, online, now, onOpenImage, onOpenFile, onPending, onRetry, showLabel }: {
  row: ThreadRow;
  /** Content width of the bubble (for the grid). */
  width: number;
  online: boolean;
  now: Date;
  onOpenImage: (row: ThreadRow, index: number) => void;
  /** A PDF / audio / video chip: its details and comments (D54). */
  onOpenFile: (row: ThreadRow, file: ThreadFile) => void;
  onPending: (clientMessageId: string) => void;
  /** "Retry" on a stuck item: send now (resets the backoff, retries held files). */
  onRetry: () => void;
  /** Show the state text next to the tick (items on the phone and the newest own message). */
  showLabel: boolean;
}) {
  const meta = rowMeta(row);
  const system = row.kind === 'system';
  const text = row.text ?? rowFallbackText(row);
  const body = (
    <View
      style={{
        alignSelf: system ? 'center' : row.mine ? 'flex-end' : 'flex-start',
        maxWidth: system ? '92%' : '84%',
        marginHorizontal: 12, marginTop: 8, padding: 10, borderRadius: 12,
        backgroundColor: system ? colors.bg : row.mine ? '#e3efff' : colors.card,
        borderWidth: 1, borderColor: system ? 'transparent' : colors.border,
      }}
    >
      {row.kind === 'request' ? <Text style={{ fontSize: 14, fontWeight: '700', color: colors.muted }}>Request from the office</Text> : null}
      {row.images.length > 0 ? (
        <ImageGrid images={row.images} width={width} online={online} onOpen={(i) => onOpenImage(row, i)} serverTick={row.mine && showLabel ? row.tick : null} />
      ) : null}
      {/* on the phone, tapping the bubble opens the 🕓 sheet instead */}
      <FileChips files={row.others} onOpen={row.pending ? undefined : (f) => onOpenFile(row, f)} />
      {text ? (
        <Text style={{ fontSize: system ? 15 : 17, color: system ? colors.muted : colors.text, marginTop: row.fileCount > 0 ? 6 : 0, fontStyle: row.withdrawn ? 'italic' : 'normal' }}>
          {text}
        </Text>
      ) : null}
      {row.status ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 }}>
          <Text style={{ flex: 1, fontSize: 14, color: '#8a5a00' }} accessibilityLiveRegion="polite">{row.status}</Text>
          {row.retry ? (
            <PressableScale onPress={onRetry} haptic="light" accessibilityRole="button" accessibilityLabel="Retry sending now" hitSlop={4}
              style={{ minHeight: 48, minWidth: 88, paddingHorizontal: 14, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary }}>
              <Text style={{ color: colors.onPrimary, fontSize: 16, fontWeight: '700' }}>Retry</Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 6, marginTop: 4 }}>
        {meta.count ? <Text style={{ fontSize: 13, color: colors.muted }}>{meta.count}</Text> : null}
        <Text style={{ fontSize: 13, color: colors.muted }}>{clockTime(row.at, now)}</Text>
        {showLabel && meta.label ? <Text style={{ fontSize: 13, color: meta.blue ? BLUE : colors.muted }}>{meta.label}</Text> : null}
        {meta.tick ? (
          <Text style={{ fontSize: 14, fontWeight: '700', color: meta.blue ? BLUE : colors.muted }} accessibilityLabel={tickLabel(row.tick)}>
            {meta.tick}
          </Text>
        ) : null}
      </View>
    </View>
  );
  if (!row.pending || !row.clientMessageId) return body;
  const id = row.clientMessageId;
  return (
    <PressableScale onPress={() => onPending(id)} scaleTo={0.98} accessibilityRole="button"
      accessibilityLabel={`${row.label ?? 'Saved on this phone'}${row.status ? `. ${row.status}` : ''}`} accessibilityHint="Shows when it will be sent">
      {body}
    </PressableScale>
  );
});

function tickLabel(t: ThreadRow['tick']): string {
  switch (t) {
    case 'clock': return 'Saved on this phone';
    case 'stored': return 'Stored';
    case 'processed': return 'Processed';
    case 'seen': return 'Seen by the office';
    default: return '';
  }
}
