// D86 piece A test tool: encode small H.264 (Constrained Baseline, avcC) clips with the installed Google Chrome's
// WebCodecs (OpenH264 on Linux). One encoder session per part, like one MediaRecorder per part. Each frame carries
// marks the checks read back after decoding: block (0..31,0..31) grey = frame number in the part × 2.5, block
// (32..63,0..31) grey = part × 60. Output JSON: [{ part, width, height, avcC, samples: [{ key, ts, data }] }] (base64).
// h264.json was made with:
//   node gen-h264.mjs h264.json '[{"part":1,"width":128,"height":96,"frames":90,"fps":30,"gop":30},
//     {"part":2,...same},{"part":3,...same},{"part":4,"width":160,"height":96,"frames":60,"fps":30,"gop":30}]'
// then make-fixtures.ts writes ../*.mp4 / ../*.m4a.
import { openChrome } from './cdp.mjs';
import { writeFileSync } from 'node:fs';
const [out, spec] = [process.argv[2], JSON.parse(process.argv[3])];
const c = await openChrome();
try {
  const res = await c.evaluate(`(async () => {
    const spec = ${JSON.stringify(spec)};
    const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
    const parts = [];
    for (const p of spec) {
      const { width, height, frames, fps, gop, part } = p;
      const samples = []; let avcC = null;
      const enc = new VideoEncoder({
        output: (chunk, meta) => {
          if (meta?.decoderConfig?.description && !avcC) avcC = new Uint8Array(meta.decoderConfig.description);
          const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d);
          samples.push({ key: chunk.type === 'key', ts: chunk.timestamp, data: b64(d) });
        },
        error: (e) => { throw e; },
      });
      enc.configure({ codec: p.codec || 'avc1.42c01e', width, height, bitrate: p.bitrate || 80000, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality' });
      const cv = new OffscreenCanvas(width, height); const g = cv.getContext('2d');
      for (let i = 0; i < frames; i++) {
        // block 0: frame number in the part (grey level i*2.5), block 1: part number (grey part*60), moving bar
        g.fillStyle = '#204060'; g.fillRect(0, 0, width, height);
        const lv = Math.round(i * 2.5) % 256; g.fillStyle = 'rgb(' + lv + ',' + lv + ',' + lv + ')'; g.fillRect(0, 0, 32, 32);
        const pv = part * 60; g.fillStyle = 'rgb(' + pv + ',' + pv + ',' + pv + ')'; g.fillRect(32, 0, 32, 32);
        g.fillStyle = '#e0c020'; g.fillRect((i * 3) % width, height - 24, 12, 24);
        const vf = new VideoFrame(cv, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
        enc.encode(vf, { keyFrame: i % gop === 0 });
        vf.close();
      }
      await enc.flush(); enc.close();
      parts.push({ part, width, height, avcC: b64(avcC), samples });
    }
    return JSON.stringify(parts);
  })()`);
  writeFileSync(out, res);
  const j = JSON.parse(res);
  for (const p of j) console.log(p.part, p.width + 'x' + p.height, p.samples.length, 'samples', p.samples.filter(s => s.key).length, 'keys', p.samples.reduce((a, s) => a + s.data.length * 3 / 4, 0) | 0, 'bytes', 'avcC', p.avcC);
} finally { await c.close(); }
