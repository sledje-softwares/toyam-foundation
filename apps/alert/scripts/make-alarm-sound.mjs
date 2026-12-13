// Generates the SOS alarm sound (docs/26 "Native": res/raw/sos_alarm, generated, not copyrighted).
// A two-tone "hi-lo" siren synthesised here from sine waves (no samples, no downloads): 960 Hz / 770 Hz, 0.45 s each,
// two cycles = 1.8 s, looped by MediaPlayer. A few odd harmonics make it carry on small phone speakers; every tone
// fades in / out over 6 ms so neither the tone changes nor the loop seam click.
//
// Output: WAV (PCM 16-bit, mono, 22 050 Hz, ~79 KB). Android plays WAV from res/raw like OGG, and the resource id
// (R.raw.sos_alarm) does not include the extension. Run from apps/alert: node scripts/make-alarm-sound.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const OUT = new URL('../modules/toyam-alarm/android/src/main/res/raw/sos_alarm.wav', import.meta.url).pathname;
const RATE = 22050;
const TONES = [960, 770, 960, 770];
const TONE_S = 0.45;
const FADE_S = 0.006;
// relative amplitude of harmonics 1, 3, 5, 7 (a softened square wave)
const HARMONICS = [
  [1, 1],
  [3, 0.33],
  [5, 0.16],
  [7, 0.07],
];
const PEAK = 0.89;

const perTone = Math.round(TONE_S * RATE);
const fade = Math.round(FADE_S * RATE);
const samples = new Float64Array(perTone * TONES.length);

TONES.forEach((f, t) => {
  for (let i = 0; i < perTone; i++) {
    const x = i / RATE;
    let v = 0;
    for (const [h, a] of HARMONICS) v += a * Math.sin(2 * Math.PI * f * h * x);
    const env = Math.min(1, i / fade, (perTone - 1 - i) / fade);
    samples[t * perTone + i] = v * Math.max(0, env);
  }
});

let max = 0;
for (const v of samples) max = Math.max(max, Math.abs(v));
const pcm = Buffer.alloc(samples.length * 2);
samples.forEach((v, i) => pcm.writeInt16LE(Math.round((v / max) * PEAK * 32767), i * 2));

const header = Buffer.alloc(44);
header.write('RIFF', 0, 'ascii');
header.writeUInt32LE(36 + pcm.length, 4);
header.write('WAVE', 8, 'ascii');
header.write('fmt ', 12, 'ascii');
header.writeUInt32LE(16, 16); // fmt chunk size
header.writeUInt16LE(1, 20); // PCM
header.writeUInt16LE(1, 22); // mono
header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 2, 28); // byte rate
header.writeUInt16LE(2, 32); // block align
header.writeUInt16LE(16, 34); // bits per sample
header.write('data', 36, 'ascii');
header.writeUInt32LE(pcm.length, 40);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, Buffer.concat([header, pcm]));
console.log(`wrote ${OUT} (${(44 + pcm.length).toLocaleString()} bytes, ${(samples.length / RATE).toFixed(2)} s)`);
