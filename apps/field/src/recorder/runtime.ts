// App-wide recorder instance (thin wiring, untested). One foreground service per process, so one controller, wired to
// the shared outbox. The UI uses getRecorder() / useRecorder().
import { getOutbox, newUuid } from '../outbox/runtime';
import { RecorderController } from './controller';
import { recorderEngine, recorderIo, RECORDER_OUTPUT_DIR } from './native';
import type { RecordMode } from './session';

let instance: Promise<RecorderController> | null = null;

/** True when this build has the native recorder module. */
export const recorderAvailable = (): boolean => recorderEngine !== null;

function notify(mode: RecordMode): { title: string; body: string } {
  return {
    title: 'Toyam Field — recording',
    body: mode === 'video' ? 'Recording video for a case. Tap Stop to finish.' : 'Recording audio for a case. Tap Stop to finish.',
  };
}

export function getRecorder(): Promise<RecorderController> {
  if (!recorderEngine) return Promise.reject(new Error('recorder module not available in this build'));
  if (!instance) {
    instance = (async () => {
      const outbox = await getOutbox();
      return new RecorderController({
        engine: recorderEngine!,
        io: recorderIo,
        enqueue: async (item) => {
          await outbox.enqueue(item);
        },
        uuid: newUuid,
        outputDir: RECORDER_OUTPUT_DIR,
        notify,
        log: (m) => console.log(m),
      });
    })();
  }
  return instance;
}
