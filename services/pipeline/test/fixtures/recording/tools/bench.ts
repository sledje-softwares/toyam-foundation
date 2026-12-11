// D86 piece A: time and memory of a 10-minute crop (~190 MB of 2.5 Mbit/s video) from 60 s MediaRecorder-style parts.
// Run one mode per process (peak RSS is per process):
//   cd services/pipeline
//   npx -y node@22.22.1 --expose-gc test/fixtures/recording/tools/bench.ts memory
//   npx -y node@22.22.1 --expose-gc test/fixtures/recording/tools/bench.ts stream
// memory: every part held in memory, the output built in one buffer, then hashed (what a naive job would do).
// stream: index pass (each part fetched, its moov parsed, bytes dropped), then the output streamed part by part into
//         an incremental SHA-256 and an 8 MiB multipart-upload buffer (discarded here): one part in memory at a time.
// Part bytes are synthetic (sample sizes like the recorder's: IDR ~60 KB once a second, P-frames ~9 KB, AAC 128 kbit/s).
// Two parts are built once (moov at the back / in front) and every "fetch" returns a fresh copy (like a GET body),
// so the numbers are the cutter's, not the synthetic generator's. GC=1 forces a GC after each part (live set).
import { createHash } from 'node:crypto';
import { cutInMemory, parseMp4, planCut, writeCut } from '../../../../src/recording-cut/index.ts';
import type { MovieIndex } from '../../../../src/recording-cut/index.ts';
import { avc1Entry, ascLc, mp4aEntry, muxRecorderStyle } from '../../../recording-fixtures.ts';
import type { FxTrack } from '../../../recording-fixtures.ts';

const mode = process.argv[2] ?? 'stream';
const PARTS = 11;            // 11 x 60 s; the crop runs 0:30 .. 10:30 (10 min across 11 parts)
const PART_S = 60;
const VIDEO_BPS = 2_500_000;
const AUDIO_BPS = 128_000;
const avcC = new Uint8Array([1, 0x42, 0xc0, 0x1e, 0xff, 0xe1, 0, 9, 0x67, 0x42, 0xc0, 0x1e, 0x8c, 0x68, 0x0b, 0x40, 0x3c, 1, 0, 4, 0x68, 0xce, 0x3c, 0x80]);

function part(n: number): Uint8Array {
  const frames = PART_S * 30;
  const perSecond = VIDEO_BPS / 8;
  const idr = 60_000;
  const p = Math.round((perSecond - idr) / 29);
  const v: FxTrack = { kind: 'video', timescale: 90000, samples: [], entry: avc1Entry(avcC, 1280, 720), width: 1280, height: 720, rotate90: true };
  for (let i = 0; i < frames; i++) {
    const size = i % 30 === 0 ? idr : p;
    const data = new Uint8Array(size);
    data[3] = 0; data.fill((n * 31 + i) & 0xff, 4);
    v.samples.push({ data, dts: i * 3000, dur: 3000, sync: i % 30 === 0 });
  }
  const aFrames = Math.floor(PART_S * 44100 / 1024);
  const aSize = Math.round(AUDIO_BPS / 8 / (44100 / 1024));
  const a: FxTrack = { kind: 'audio', timescale: 44100, samples: [], entry: mp4aEntry(ascLc(44100, 1), 1, 44100) };
  for (let i = 0; i < aFrames; i++) a.samples.push({ data: new Uint8Array(aSize).fill(i & 0xff), dts: i * 1024, dur: 1024, sync: true });
  if (n % 2) a.emptyEditMs = 30;
  return muxRecorderStyle([v, a], { moovAtFront: n % 2 === 0 });
}

const mb = (b: number) => Math.round(b / 1024 / 1024 * 10) / 10;
const cpuMs = (c: NodeJS.CpuUsage) => Math.round((c.user + c.system) / 1000);
const range = { startMs: 30_000, endMs: 630_000 };
const gc = (globalThis as { gc?: () => void }).gc ?? (() => {});
gc();
const baseRss = process.memoryUsage().rss;

const tpl = [part(0), part(1)];
const fresh = (i: number) => tpl[i % 2].slice();
const forceGc = process.env.GC === '1';
gc();
const baseRss2 = process.memoryUsage().rss;

if (mode === 'memory') {
  const t0 = performance.now();
  const files = Array.from({ length: PARTS }, (_, i) => fresh(i));
  const genMs = performance.now() - t0;
  gc();
  const afterParts = process.memoryUsage();
  const c0 = process.cpuUsage(); const t1 = performance.now();
  const { bytes, report } = await cutInMemory(files, range);
  const cutMs = performance.now() - t1; const cutCpu = cpuMs(process.cpuUsage(c0));
  const c1 = process.cpuUsage(); const t2 = performance.now();
  const sha = createHash('sha256').update(bytes).digest('hex');
  const hashMs = performance.now() - t2; const hashCpu = cpuMs(process.cpuUsage(c1));
  const t3 = performance.now();
  const web = Buffer.from(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)).toString('hex');
  const webHashMs = performance.now() - t3;
  console.log(JSON.stringify({
    mode, parts: PARTS, inputMB: mb(files.reduce((a, f) => a + f.length, 0)), outputMB: mb(bytes.length), durationMs: report.durationMs,
    genMs: Math.round(genMs), cutMs: Math.round(cutMs), cutCpuMs: cutCpu, hashMs: Math.round(hashMs), hashCpuMs: hashCpu,
    webCryptoHashMs: Math.round(webHashMs), sameHash: sha === web,
    rssBaseMB: mb(baseRss), rssWithTemplatesMB: mb(baseRss2), rssAfterPartsMB: mb(afterParts.rss), peakRssMB: mb(process.resourceUsage().maxRSS * 1024),
    arrayBuffersMB: mb(process.memoryUsage().arrayBuffers),
  }));
} else {
  // index pass: fetch each part, parse its moov, keep only the index
  let genMs = 0;
  const fetchPart = (i: number) => { if (forceGc) gc(); const t = performance.now(); const b = fresh(i); genMs += performance.now() - t; return b; };
  const c0 = process.cpuUsage(); const t0 = performance.now();
  const indexes: MovieIndex[] = [];
  for (let i = 0; i < PARTS; i++) indexes.push(parseMp4(fetchPart(i)));
  const plan = planCut(indexes.map((index) => ({ index })), range);
  const planMs = performance.now() - t0 - genMs;
  gc();
  // write pass: one part at a time -> incremental hash + 8 MiB upload buffer
  const hash = createHash('sha256');
  const UP = 8 * 1024 * 1024;
  const buf = new Uint8Array(UP);
  let fill = 0; let uploads = 0; let maxPartMB = 0;
  const genBefore = genMs;
  const t1 = performance.now();
  await writeCut(plan, (i) => { const b = fetchPart(i); maxPartMB = Math.max(maxPartMB, mb(b.length)); return b; }, (chunk) => {
    hash.update(chunk);
    let at = 0;
    while (at < chunk.length) {
      const n = Math.min(UP - fill, chunk.length - at);
      buf.set(chunk.subarray(at, at + n), fill); fill += n; at += n;
      if (fill === UP) { uploads++; fill = 0; } // here: await uploadPart(buf) (R2 multipart, equal 8 MiB parts)
    }
  });
  if (fill) uploads++;
  const sha = hash.digest('hex');
  const writeMs = performance.now() - t1 - (genMs - genBefore);
  const cpu = cpuMs(process.cpuUsage(c0));
  console.log(JSON.stringify({
    mode, gcEachPart: forceGc, parts: PARTS, outputMB: mb(plan.totalBytes), headerKB: Math.round(plan.header.length / 1024), durationMs: plan.report.durationMs,
    planMs: Math.round(planMs), writeAndHashMs: Math.round(writeMs), synthGenMs: Math.round(genMs), totalCpuMsInclSynth: cpu,
    uploads, sha: sha.slice(0, 12), maxPartMB,
    rssBaseMB: mb(baseRss), rssWithTemplatesMB: mb(baseRss2), peakRssMB: mb(process.resourceUsage().maxRSS * 1024),
  }));
}
