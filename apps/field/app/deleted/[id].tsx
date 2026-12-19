// D80 "Deleted by me" (docs/21-images-and-pdfs/B-delete-restore.md, "Field operator"): the files this operator deleted
// from one case, newest first, with "Waiting to sync" while the delete is only on the phone. Tap → the normal viewer
// (photos) or file sheet, read-only: no Delete, no comment box, "You deleted this file. Ask the office ...".
// There is no undelete on the phone; a file the office restores leaves this list on the next refresh.
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Image, Text, useWindowDimensions, View } from 'react-native';
import { useAuth } from '../../src/auth';
import { fetchThreadFiles } from '../../src/cache/fetch';
import { useComments } from '../../src/comments/useComments';
import { useDeletes } from '../../src/deletes/useDeletes';
import { KIND_ICON, type ServerFile, type ThreadFile } from '../../src/thread/model';
import {
  DELETED_LIST_EMPTY, DELETED_LIST_EMPTY_BODY, DELETED_VIEWER_NOTE, deletedList, serverDeletedIds, WAITING_TO_SYNC, type DeletedRow,
} from '../../src/ui-logic/fileDelete';
import { fileInfoView } from '../../src/ui-logic/fileInfo';
import { useOffline } from '../../src/ui/OutboxProvider';
import { FileInfoSheet, type CommentActions } from '../../src/ui/thread/FileInfo';
import { useImageUri } from '../../src/ui/thread/useImageUri';
import { Viewer } from '../../src/ui/thread/Viewer';
import { Card, Chip, colors, EmptyState, PressableScale, space, ThemedRefreshControl, typo, useRefresh } from '../../src/ui/ux';

const THUMB = 56;

function Thumb({ f, online }: { f: ThreadFile; online: boolean }) {
  const shows = f.kind === 'image' || (f.kind === 'video' && f.frame);
  const img = useImageUri(f, 'thumb', online && shows);
  return (
    <View style={{ width: THUMB, height: THUMB, borderRadius: 8, overflow: 'hidden', backgroundColor: colors.track, alignItems: 'center', justifyContent: 'center' }}>
      {shows && img.uri ? (
        <Image source={{ uri: img.uri }} style={{ width: THUMB, height: THUMB }} resizeMode="cover" resizeMethod="resize" onError={img.onError} fadeDuration={0} />
      ) : (
        <Text style={{ fontSize: 26 }}>{KIND_ICON[f.kind]}</Text>
      )}
    </View>
  );
}

// read-only: nothing can be sent from here (the server refuses comments on deleted files too)
const READ_ONLY: CommentActions = { onSend: async () => DELETED_VIEWER_NOTE, onRetry: () => {}, onRemove: () => {} };

export default function DeletedFiles() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session } = useAuth();
  const me = session?.user.id ?? null;
  const { cache, snapshot, now } = useOffline();
  const online = snapshot.online;
  const { queue: deletes, snapshot: deleteSnap } = useDeletes();
  const { snapshot: commentSnap } = useComments();
  const { height } = useWindowDimensions();
  const [files, setFiles] = useState<ServerFile[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [viewer, setViewer] = useState<{ start: number; n: number } | null>(null);
  const [sheet, setSheet] = useState<ThreadFile | null>(null);

  const load = useCallback(async (fresh: boolean) => {
    if (!id) return;
    const cached = await cache?.getFiles(id);
    if (cached) setFiles((cur) => (cur.length > 0 ? cur : cached.data.files));
    if (fresh) {
      const f = await fetchThreadFiles(id, cached?.data.files ?? []);
      if (f) setFiles(f.files);
    }
    setLoaded(true);
  }, [id, cache]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial read (cache, then the server when online)
  useEffect(() => { void load(online); }, [load, online]);
  useEffect(() => {
    const ids = serverDeletedIds(files);
    if (ids.size > 0) void deletes?.confirm(ids);
  }, [files, deletes]);
  const refresh = useRefresh(async () => { await load(online); });

  const rows = useMemo(() => deletedList(files, me, deleteSnap.deletes, id ?? ''), [files, me, deleteSnap.deletes, id]);
  const images = useMemo(() => rows.map((r) => r.file).filter((f) => f.kind === 'image'), [rows]);
  const info = useCallback((f: ThreadFile) => fileInfoView(f, commentSnap, me, now, 'deleted'), [commentSnap, me, now]);

  function open(r: DeletedRow) {
    if (r.file.kind === 'image') setViewer((v) => ({ start: Math.max(0, images.indexOf(r.file)), n: (v?.n ?? 0) + 1 }));
    else setSheet(r.file);
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.screen }}>
      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        refreshControl={<ThemedRefreshControl refreshing={refresh.refreshing} onRefresh={refresh.onRefresh} />}
        contentContainerStyle={{ padding: space.gutter, flexGrow: 1 }}
        ListEmptyComponent={loaded ? <EmptyState icon="trash" title={DELETED_LIST_EMPTY} body={DELETED_LIST_EMPTY_BODY} /> : undefined}
        renderItem={({ item, index }) => (
          <Card padded={false} style={{ marginTop: index === 0 ? 0 : space.sm }}>
            <PressableScale
              onPress={() => open(item)} scaleTo={1} accessibilityRole="button"
              accessibilityLabel={[item.title, item.deleted, item.waiting ? WAITING_TO_SYNC : null].filter(Boolean).join(', ')}
              accessibilityHint="Opens the file, read-only"
              style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, minHeight: THUMB + 24 }}
            >
              <Thumb f={item.file} online={online} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={typo.bodyStrong} numberOfLines={1}>{item.title}</Text>
                <Text style={typo.secondary} numberOfLines={1}>{item.deleted}</Text>
                {item.waiting ? <Chip label={WAITING_TO_SYNC} tone="needs" icon="clock" style={{ marginTop: 4 }} /> : null}
              </View>
            </PressableScale>
          </Card>
        )}
      />
      {viewer && images.length > 0 ? (
        <Viewer key={viewer.n} images={images} start={viewer.start} online={online} onClose={() => setViewer(null)} info={info} actions={READ_ONLY} />
      ) : null}
      {sheet ? (
        <FileInfoSheet key={sheet.key} file={sheet} view={info(sheet)} actions={READ_ONLY} onClose={() => setSheet(null)} maxHeight={Math.round(height * 0.45)} playVideo={false} />
      ) : null}
    </View>
  );
}
