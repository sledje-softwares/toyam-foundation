// The app-wide retained-recordings store (thin wiring, untested). Own file (no outbox import), because the outbox
// runtime hands stored parts to it.
import { RetainedRecordings } from './retained';
import { retainedIo } from './retainedNative';

let retained: Promise<RetainedRecordings> | null = null;

export function getRetained(): Promise<RetainedRecordings> {
  if (!retained) {
    retained = (async () => {
      const r = new RetainedRecordings(retainedIo);
      await r.init();
      return r;
    })();
  }
  return retained;
}
