// React bindings for D86 (thin, untested): crop queue, kept parts and the player re-render on change.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { SequencePlayer, PlayerSnapshot } from './player';
import type { CropQueue, CropSnapshot } from './queue';
import type { RetainedRecordings } from './retained';
import { getCropQueue, getPlayer, getRetained } from './runtime';

const EMPTY_CROPS: CropSnapshot = { saves: [], online: false, paused: false, next_retry_at: null };
const EMPTY_PATHS: ReadonlyMap<string, string> = new Map();
const IDLE: PlayerSnapshot = { owner: null, playing: false, moving: false, loading: false, position_ms: 0, total_ms: 0, range: null, problem: null };
const noop = () => () => {};

/** `{ queue, snapshot }`; `queue` is null until the store has loaded. */
export function useCrops(): { queue: CropQueue | null; snapshot: CropSnapshot } {
  const [queue, setQueue] = useState<CropQueue | null>(null);
  useEffect(() => {
    let live = true;
    void getCropQueue().then((q) => { if (live) setQueue(q); }, () => {});
    return () => { live = false; };
  }, []);
  const snapshot = useSyncExternalStore(queue ? (cb: () => void) => queue.subscribe(cb) : noop, () => (queue ? queue.snapshot() : EMPTY_CROPS));
  return { queue, snapshot };
}

/** Local files of the kept parts, by partKey(recording_id, part). */
export function useRetained(): { store: RetainedRecordings | null; paths: ReadonlyMap<string, string> } {
  const [store, setStore] = useState<RetainedRecordings | null>(null);
  useEffect(() => {
    let live = true;
    void getRetained().then((r) => { if (live) setStore(r); }, () => {});
    return () => { live = false; };
  }, []);
  const paths = useSyncExternalStore(store ? (cb: () => void) => store.subscribe(cb) : noop, () => (store ? store.paths() : EMPTY_PATHS));
  return { store, paths };
}

/** The app's player (null when this build has none) and its snapshot. */
export function usePlayer(): { player: SequencePlayer | null; snapshot: PlayerSnapshot } {
  const player = getPlayer();
  const snapshot = useSyncExternalStore(player ? (cb: () => void) => player.subscribe(cb) : noop, () => (player ? player.snapshot() : IDLE));
  return { player, snapshot };
}
