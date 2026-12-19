// Info panel of one file (D54): category chips, the reading's description, the statement transcript (D56), the
// file's comments and "Add comment".
// Used under the photo in the full-screen viewer (dark) and in the file sheet for PDFs / audio / video (light).
// Everything shown comes from fileInfoView (src/ui-logic/fileInfo.ts); this file only lays it out.
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { COMMENT_MAX } from '../../comments/types';
import { chipLabel, KIND_ICON, type ThreadFile } from '../../thread/model';
import { colors } from '../../theme';
import {
  COMMENT_PLACEHOLDER, DETAILS_TITLE, GENERATING_TEXT, INTENTION_TITLE, TRANSCRIPT_LESS, TRANSCRIPT_LINES, TRANSCRIPT_MORE, TRANSCRIPT_TITLE, TRANSLATION_MORE, TRANSLATION_TITLE,
  type FileInfoView, type InfoComment,
} from '../../ui-logic/fileInfo';
import { DELETE_ACTION_LABEL } from '../../ui-logic/fileDelete';
import { BottomSheet, haptic, PressableScale } from '../ux';
import { Icon } from '../Icon';
import { SheetNoteView, useSheetNote } from './fx';
import { VideoFilePlayer } from '../recording/VideoFilePlayer';
import { LocationLine } from './LocationLine';

const AMBER = '#8a5a00';
const AMBER_DARK = '#ffcc66';

export interface CommentActions {
  /** Queues the comment; resolves to an error text, or null when it was saved (the draft is then cleared). */
  onSend: (f: ThreadFile, body: string) => Promise<string | null>;
  onRetry: () => void;
  onRemove: (clientCommentId: string) => void;
  /** after a comment was saved: the note to show under the box ("Comment saved · will send when online"), or null */
  savedNote?: () => string | null;
  /** D80: "Delete this file" pressed (confirm first); the row shows only when the view allows it and this is given. */
  onDelete?: (f: ThreadFile) => void;
}

function palette(dark: boolean) {
  return dark
    ? { text: '#fff', muted: '#D0D5DD', chip: 'rgba(255,255,255,0.16)', ownChip: 'rgba(29,78,216,0.8)', input: '#1F2630', border: '#344054', amber: AMBER_DARK, bg: '#161B22', danger: '#FF8A80' }
    : { text: colors.text, muted: colors.muted, chip: '#eef1f5', ownChip: '#dbe8fb', input: colors.card, border: colors.border, amber: AMBER, bg: colors.card, danger: colors.error };
}

function CommentItem({ c, dark, onRetry, onRemove }: { c: InfoComment; dark: boolean; onRetry: () => void; onRemove: (id: string) => void }) {
  const p = palette(dark);
  return (
    <View style={{ paddingVertical: 8, borderTopWidth: 1, borderTopColor: p.border }}>
      <Text style={{ fontSize: 14, color: p.muted, fontWeight: '600' }}>{c.author}{c.time ? ` · ${c.time}` : ''}</Text>
      <Text style={{ fontSize: 16, color: p.text, marginTop: 2 }}>{c.body}</Text>
      {c.status ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
          <Text style={{ flexShrink: 1, fontSize: 14, color: c.stuck ? p.amber : p.muted }}>{c.status}</Text>
          {c.retry ? <SmallBtn label="Retry" onPress={onRetry} dark={dark} primary /> : null}
          {c.removable && c.stuck && c.clientCommentId ? (
            <SmallBtn label="Remove" onPress={() => onRemove(c.clientCommentId as string)} dark={dark} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * The statement transcript (or, D75, its English translation): selectable (long-press to copy), paragraphs kept,
 * collapsed to a few lines when long.
 */
function TranscriptBlock({ text, collapsible, dark, title = TRANSCRIPT_TITLE, more = TRANSCRIPT_MORE }: {
  text: string; collapsible: boolean; dark: boolean; title?: string; more?: string;
}) {
  const p = palette(dark);
  const [open, setOpen] = useState(false);
  const collapsed = collapsible && !open;
  return (
    <View style={{ marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: p.border }}>
      <Text style={{ fontSize: 15, color: p.muted, fontWeight: '700', marginBottom: 4 }}>{title}</Text>
      <View style={{ borderLeftWidth: 3, borderLeftColor: p.border, paddingLeft: 10 }}>
        <Text selectable numberOfLines={collapsed ? TRANSCRIPT_LINES : undefined} style={{ fontSize: 16, lineHeight: 23, color: p.text }}>
          {text}
        </Text>
      </View>
      {collapsible ? (
        <Pressable
          onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityLabel={open ? TRANSCRIPT_LESS : more}
          accessibilityState={{ expanded: open }} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}
        >
          <Text style={{ fontSize: 15, color: dark ? '#8ab4f8' : colors.primary, fontWeight: '700' }}>{open ? TRANSCRIPT_LESS : more}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function SmallBtn({ label, onPress, dark, primary }: { label: string; onPress: () => void; dark: boolean; primary?: boolean }) {
  const p = palette(dark);
  return (
    <PressableScale
      onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
      style={{
        minHeight: 48, minWidth: 80, paddingHorizontal: 14, borderRadius: 24, alignItems: 'center', justifyContent: 'center',
        backgroundColor: primary ? colors.primary : 'transparent', borderWidth: primary ? 0 : 1, borderColor: p.border,
      }}
    >
      <Text style={{ color: primary ? colors.onPrimary : p.text, fontSize: 15, fontWeight: '700' }}>{label}</Text>
    </PressableScale>
  );
}

/** Chips, description, comments (scrolls inside `maxHeight`) and the comment input below them. */
export function FileInfoPanel({ file, view, dark, draft, onDraft, actions, maxHeight, onHide }: {
  file: ThreadFile; view: FileInfoView; dark: boolean; draft: string; onDraft: (s: string) => void; actions: CommentActions;
  maxHeight: number; onHide?: () => void;
}) {
  const p = palette(dark);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canSend = draft.trim() !== '' && !busy;

  const saved = useSheetNote();

  async function send() {
    if (!canSend) return;
    setBusy(true);
    const e = await actions.onSend(file, draft);
    setBusy(false);
    setError(e);
    if (e) { haptic.error(); return; }
    onDraft('');
    haptic.success();
    const note = actions.savedNote?.();
    if (note) saved.show(note, 'info');
  }

  return (
    <View
      style={[
        { backgroundColor: p.bg, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
        // in the viewer: a card on the black page (rounded top, firm border)
        dark && { borderTopLeftRadius: 14, borderTopRightRadius: 14, borderWidth: 1, borderBottomWidth: 0, borderColor: p.border },
      ]}
    >
      <ScrollView style={{ maxHeight }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
          <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {view.chips.map((c) => (
              <View key={c.key} style={{ borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: c.own ? p.ownChip : p.chip }}
                accessibilityLabel={c.own ? `Your tag: ${c.text}` : c.text}>
                <Text style={{ fontSize: 14, color: p.text, fontWeight: '600' }}>{c.own ? `🏷 ${c.text}` : c.text}</Text>
              </View>
            ))}
          </View>
          {onHide ? (
            <Pressable onPress={onHide} accessibilityRole="button" accessibilityLabel="Hide details" hitSlop={8} style={{ minHeight: 48, minWidth: 64, alignItems: 'flex-end', justifyContent: 'center' }}>
              <Text style={{ fontSize: 15, color: p.muted, fontWeight: '600' }}>Hide</Text>
            </Pressable>
          ) : null}
        </View>
        {view.description ? <Text style={{ fontSize: 16, color: p.text, marginTop: 8 }}>{view.description}</Text> : null}
        {view.location ? <LocationLine text={view.location} color={p.muted} /> : null}
        {view.intention ? (
          <View testID="file-intention" style={{ marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: p.border }} accessibilityLabel={`${INTENTION_TITLE}: ${view.intention.label}`}>
            <Text style={{ fontSize: 15, color: p.muted, fontWeight: '700', marginBottom: 4 }}>{INTENTION_TITLE}</Text>
            <Text style={{ fontSize: 16, fontWeight: '700', color: p.text }}>{view.intention.label}</Text>
            {view.intention.note ? <Text selectable style={{ fontSize: 16, lineHeight: 23, color: p.text, marginTop: 2 }}>{view.intention.note}</Text> : null}
          </View>
        ) : null}
        {view.details.length > 0 ? (
          <View style={{ marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: p.border }} accessibilityLabel="Details read by AI">
            <Text style={{ fontSize: 15, color: p.muted, fontWeight: '700', marginBottom: 4 }}>{DETAILS_TITLE}</Text>
            {view.details.map((d) => (
              d.block ? (
                <View key={d.key} testID="detail-block" style={{ paddingVertical: 4 }}>
                  <Text style={{ fontSize: 14, color: p.muted, fontWeight: '600' }}>{d.name}</Text>
                  <Text selectable style={{ fontSize: 16, lineHeight: 23, color: p.text }}>{d.value}</Text>
                </View>
              ) : (
                <View key={d.key} testID="detail-row" style={{ flexDirection: 'row', gap: 10, paddingVertical: 4 }}>
                  <Text style={{ width: 120, fontSize: 14, color: p.muted, fontWeight: '600' }}>{d.name}</Text>
                  <Text selectable style={{ flex: 1, fontSize: 16, color: p.text }}>{d.value}</Text>
                </View>
              )
            ))}
          </View>
        ) : null}
        {view.generating ? <Text style={{ fontSize: 15, color: p.muted, fontStyle: 'italic', marginTop: 8 }}>{GENERATING_TEXT}</Text> : null}
        {view.transcript ? <TranscriptBlock key={file.key} text={view.transcript} collapsible={view.transcriptCollapsible} dark={dark} /> : null}
        {view.transcriptEn ? (
          <TranscriptBlock
            key={`${file.key}-en`} text={view.transcriptEn} collapsible={view.transcriptEnCollapsible} dark={dark}
            title={TRANSLATION_TITLE} more={TRANSLATION_MORE}
          />
        ) : null}
        <Text style={{ fontSize: 15, color: p.muted, fontWeight: '700', marginTop: 12, marginBottom: 2 }}>
          {view.comments.length > 0 ? `Comments (${view.comments.length})` : 'Comments'}
        </Text>
        {view.comments.length === 0 && view.canComment ? <Text style={{ fontSize: 15, color: p.muted }}>No comments yet.</Text> : null}
        {view.comments.map((c) => <CommentItem key={c.key} c={c} dark={dark} onRetry={actions.onRetry} onRemove={actions.onRemove} />)}
      </ScrollView>
      {view.canComment ? (
        <View style={{ marginTop: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
            <TextInput
              value={draft} onChangeText={(t) => { onDraft(t); if (error) setError(null); }}
              placeholder={COMMENT_PLACEHOLDER} placeholderTextColor={p.muted} multiline maxLength={COMMENT_MAX}
              // keyboard Send / Done submits; a new line is not needed in a short comment
              submitBehavior="submit" returnKeyType="send" enablesReturnKeyAutomatically onSubmitEditing={() => void send()}
              accessibilityLabel="Add comment"
              style={{
                flex: 1, minHeight: 48, maxHeight: 120, borderWidth: 1, borderColor: p.border, borderRadius: 10, paddingHorizontal: 12,
                paddingVertical: 10, fontSize: 16, color: p.text, backgroundColor: p.input,
              }}
            />
            <PressableScale
              onPress={() => void send()} disabled={!canSend} accessibilityRole="button" accessibilityLabel={busy ? 'Saving comment' : 'Send comment'}
              accessibilityState={{ disabled: !canSend, busy }}
              style={{ minHeight: 48, minWidth: 72, paddingHorizontal: 14, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: canSend ? colors.action : p.border }}
            >
              {busy ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={{ color: colors.onPrimary, fontSize: 16, fontWeight: '700' }}>Send</Text>}
            </PressableScale>
          </View>
          {error ? <Text style={{ fontSize: 14, color: p.amber, marginTop: 4 }} accessibilityLiveRegion="polite">{error}</Text> : null}
          <SheetNoteView note={saved.note} />
        </View>
      ) : view.cannotCommentText ? (
        <Text style={{ fontSize: 15, color: p.muted, marginTop: 8 }}>{view.cannotCommentText}</Text>
      ) : null}
      {view.canDelete && actions.onDelete ? (
        // D80: the last row, below the comments, after a divider; red text, not a filled button (rarely used, easy to avoid)
        <View style={{ marginTop: 10, borderTopWidth: 1, borderTopColor: p.border }}>
          <Pressable
            onPress={() => actions.onDelete?.(file)} accessibilityRole="button" accessibilityLabel={DELETE_ACTION_LABEL}
            accessibilityHint="Asks first. The office keeps a copy."
            style={({ pressed }) => ({ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, opacity: pressed ? 0.6 : 1 })}
          >
            <Icon name="trash" size={20} color={p.danger} />
            <Text style={{ fontSize: 16, fontWeight: '700', color: p.danger }}>{DELETE_ACTION_LABEL}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/**
 * PDFs, documents, audio and video: tap the chip → this sheet with the same info and comments (Back closes it).
 * A video gets its player on top (`online` = it may stream from the server); `playVideo` false leaves it out.
 */
export function FileInfoSheet({ file, view, actions, onClose, maxHeight, online = true, playVideo = true }: {
  file: ThreadFile | null; view: FileInfoView | null; actions: CommentActions; onClose: () => void; maxHeight: number;
  online?: boolean; playVideo?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const video = !!file && file.kind === 'video' && playVideo;
  const pictureH = Math.round(Math.max(160, Math.min(220, maxHeight * 0.6)));
  return (
    <BottomSheet visible={file !== null && view !== null} onClose={onClose} scroll={false} contentStyle={{ paddingHorizontal: 0, paddingTop: 0 }}>
      {file && view ? (
        <View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16 }}>
            <Text style={{ fontSize: 22 }}>{KIND_ICON[file.kind]}</Text>
            <Text accessibilityRole="header" style={{ flex: 1, fontSize: 17, fontWeight: '700', color: colors.text }} numberOfLines={2}>{chipLabel(file)}</Text>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ fontSize: 26, color: colors.text }}>×</Text>
            </Pressable>
          </View>
          {video ? <VideoFilePlayer file={file} online={online} height={pictureH} /> : null}
          <FileInfoPanel file={file} view={view} dark={false} draft={draft} onDraft={setDraft} actions={actions} maxHeight={video ? Math.max(160, maxHeight - pictureH + 40) : maxHeight} />
        </View>
      ) : null}
    </BottomSheet>
  );
}
