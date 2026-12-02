// One thread row (docs/16 "Messages tab"): own TEXT messages on the right in action blue with white text and ticks;
// office text messages on the left as a white card with a small "Office" label; system events as one small centred
// grey line. Messages with photos / files have no bubble: the thumbnails on their own (radius 12), then the caption and
// the meta line ("5 files · 21:18 ✓✓", "Seen by the office") in secondary colour, on the right for own messages.
import { memo } from 'react';
import { Text, View } from 'react-native';
import { clockTime } from '../../thread/days';
import { rowFallbackText, rowMeta, type ThreadFile, type ThreadRow } from '../../thread/model';
import { colors, radius, space, tones, typo } from '../../theme';
import { FileChips, ImageGrid } from './Attachments';
import { PressableScale } from '../ux';

/** Meta text on the blue bubble (≥ 4.5:1 on action blue). */
const ON_BLUE_META = '#DCE4FB';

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
  const text = row.text ?? rowFallbackText(row);

  if (row.kind === 'system') {
    return (
      <View style={{ alignSelf: 'center', maxWidth: '88%', marginTop: space.sm, paddingHorizontal: space.md }} accessible>
        <Text style={[typo.meta, { fontSize: 14, lineHeight: 19, textAlign: 'center' }]}>
          {text}{text ? ' · ' : ''}{clockTime(row.at, now)}
        </Text>
      </View>
    );
  }

  const mine = row.mine;
  const media = row.tiles.length > 0 || row.others.length > 0;
  // a tile is a photo (viewer at that photo) or a video with its frame (D74: opens like its chip did)
  const openTile = (i: number) => {
    const f = row.tiles[i];
    if (!f) return;
    if (f.kind !== 'video') onOpenImage(row, Math.max(0, row.images.indexOf(f)));
    else if (row.pending && row.clientMessageId) onPending(row.clientMessageId);
    else onOpenFile(row, f);
  };
  // text bubble: white on blue (own) / text on white (office); media: no bubble, on the grey screen
  const onBlue = mine && !media;
  const fg = onBlue ? colors.onAction : colors.text;
  const metaColor = onBlue ? ON_BLUE_META : media ? colors.text2 : colors.text3;
  // ✓✓ seen: white on the blue bubble, action blue on the light background
  const seenColor = onBlue ? colors.onAction : colors.action;
  const tickColor = meta.blue ? seenColor : onBlue ? ON_BLUE_META : colors.text3;
  const frame = media
    ? { alignItems: (mine ? 'flex-end' : 'flex-start') as 'flex-end' | 'flex-start' }
    : {
      padding: 10, borderRadius: radius.card,
      backgroundColor: mine ? colors.action : colors.card,
      borderWidth: mine ? 0 : 1, borderColor: colors.border,
      ...(mine ? { borderBottomRightRadius: 4 } : { borderBottomLeftRadius: 4 }),
    };
  const body = (
    <View style={{ alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '84%', marginHorizontal: space.md, marginTop: space.sm, ...frame }}>
      {!mine ? <Text style={[typo.label, { marginBottom: 2 }]}>{row.kind === 'request' ? 'Office · request' : 'Office'}</Text> : null}
      {row.tiles.length > 0 ? (
        <ImageGrid
          images={row.tiles} width={media ? width + 20 : width} online={online} onOpen={openTile}
          serverTick={mine && showLabel ? row.tick : null} tileRadius={12} alignEnd={mine}
        />
      ) : null}
      {/* on the phone, tapping the message opens the 🕓 sheet instead */}
      <FileChips files={row.others} onDark={onBlue} onOpen={row.pending ? undefined : (f) => onOpenFile(row, f)} />
      {text ? (
        <Text style={[typo.body, { color: fg, marginTop: row.fileCount > 0 ? 6 : 0, fontStyle: row.withdrawn ? 'italic' : 'normal', textAlign: media && mine ? 'right' : 'left' }]}>
          {text}
        </Text>
      ) : null}
      {row.status ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm, marginTop: 6, justifyContent: media && mine ? 'flex-end' : 'flex-start' }}>
          <View style={{ flexShrink: 1, borderRadius: radius.chip, paddingHorizontal: space.sm, paddingVertical: 4, backgroundColor: tones.needs.bg }}>
            <Text style={[typo.secondary, { color: tones.needs.fg }]} accessibilityLiveRegion="polite">{row.status}</Text>
          </View>
          {row.retry ? (
            <PressableScale onPress={onRetry} haptic="light" accessibilityRole="button" accessibilityLabel="Retry sending now" hitSlop={4}
              style={{ minHeight: 48, minWidth: 88, paddingHorizontal: 14, borderRadius: radius.button, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.card, borderWidth: 1.5, borderColor: colors.action }}>
              <Text style={[typo.button, { color: colors.action }]}>Retry</Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', justifyContent: media && !mine ? 'flex-start' : 'flex-end', alignItems: 'center', flexWrap: 'wrap', columnGap: 6, marginTop: 4 }}>
        {meta.count ? <Text style={[typo.meta, { fontSize: 13, color: metaColor }]}>{meta.count}</Text> : null}
        <Text style={[typo.meta, { fontSize: 13, color: metaColor }]}>{clockTime(row.at, now)}</Text>
        {showLabel && meta.label ? (
          <Text style={[typo.meta, { fontSize: 13, color: meta.blue && onBlue ? fg : metaColor, fontWeight: meta.blue ? '700' : '400' }]}>{meta.label}</Text>
        ) : null}
        {meta.tick ? (
          <Text style={{ fontSize: 14, fontWeight: '700', color: tickColor }} accessibilityLabel={tickLabel(row.tick)}>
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
