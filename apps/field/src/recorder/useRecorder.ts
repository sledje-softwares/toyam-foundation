// React binding (thin, untested): re-renders on every recorder snapshot change.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { RecorderController, RecorderSnapshot } from './controller';
import { getRecorder, recorderAvailable } from './runtime';

const EMPTY: RecorderSnapshot = {
  recording: false, mode: null, sessionId: null, startedAtMs: null, queued: 0, dropped: 0, problem: null,
};
const noop = () => () => {};

/** `{ controller, snapshot, available }`; `controller` is null until the outbox has loaded. */
export function useRecorder(): { controller: RecorderController | null; snapshot: RecorderSnapshot; available: boolean } {
  const [controller, setController] = useState<RecorderController | null>(null);
  const available = recorderAvailable();
  useEffect(() => {
    if (!available) return;
    let live = true;
    void getRecorder().then((c) => {
      if (live) setController(c);
    }).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [available]);
  const snapshot = useSyncExternalStore(
    controller ? (cb: () => void) => controller.subscribe(cb) : noop,
    () => (controller ? controller.snapshot() : EMPTY),
  );
  return { controller, snapshot, available };
}
