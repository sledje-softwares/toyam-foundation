// React binding (thin, untested): re-renders on every delete queue change.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { DeleteQueue, DeleteSnapshot } from './queue';
import { getDeleteQueue } from './runtime';

const EMPTY: DeleteSnapshot = { deletes: [], online: false, paused: false, next_retry_at: null };
const noop = () => () => {};

/** `{ queue, snapshot }`; `queue` is null until the store has loaded. */
export function useDeletes(): { queue: DeleteQueue | null; snapshot: DeleteSnapshot } {
  const [queue, setQueue] = useState<DeleteQueue | null>(null);
  useEffect(() => {
    let live = true;
    void getDeleteQueue().then((q) => { if (live) setQueue(q); }, () => {});
    return () => { live = false; };
  }, []);
  const snapshot = useSyncExternalStore(
    queue ? (cb: () => void) => queue.subscribe(cb) : noop,
    () => (queue ? queue.snapshot() : EMPTY),
  );
  return { queue, snapshot };
}
