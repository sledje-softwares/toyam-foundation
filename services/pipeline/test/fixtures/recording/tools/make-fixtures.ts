// D86 piece A: writes the recording-cut fixtures (../*.mp4, ../*.m4a) from h264.json (H.264 Baseline frames encoded
// by Chrome's WebCodecs, see gen-h264.mjs) and synthetic silent AAC-LC frames, laid out like MediaRecorder output.
//   cd services/pipeline && npx -y node@22.22.1 test/fixtures/recording/tools/make-fixtures.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aacTrack, fromB64, muxRecorderStyle, videoTrack } from '../../../recording-fixtures.ts';

const here = dirname(fileURLToPath(import.meta.url));
const parts = JSON.parse(readFileSync(join(here, 'h264.json'), 'utf8')) as Array<{
  part: number; width: number; height: number; avcC: string; samples: Array<{ key: boolean; data: string }> }>;
const out = (name: string, b: Uint8Array) => { writeFileSync(join(here, '..', name), b); console.log(name, b.length); };

for (const p of parts) {
  const v = videoTrack(p.samples.map((s) => ({ data: fromB64(s.data), key: s.key })), fromB64(p.avcC), p.width, p.height);
  const a = aacTrack(p.samples.length / 30, 44100, p.part);
  // part 1: audio starts 40 ms after video (empty edit on audio), moov at the end
  // part 2: video starts 20 ms after audio (empty edit on video), moov at the front (MPEG4Writer reserved space)
  if (p.part === 1) a.emptyEditMs = 40;
  if (p.part === 2) v.emptyEditMs = 20;
  const name = p.part === 4 ? 'video-other-config.mp4' : `video-part${p.part}.mp4`;
  out(name, muxRecorderStyle([v, a], { moovAtFront: p.part === 2 }));
}
for (let n = 1; n <= 3; n++) out(`audio-part${n}.m4a`, muxRecorderStyle([aacTrack(3, 44100, 10 + n)], { moovAtFront: n === 2 }));
