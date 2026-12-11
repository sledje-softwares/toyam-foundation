// D86 piece A: decode cut outputs in the installed Google Chrome (headless): <video> metadata, full playback with a
// frame count, Web Audio decode of the audio track, and the grey-level marks of the fixture frames at given times
// (block 0 = frame number in the part × 2.5, block 1 = part × 60; see gen-h264.mjs).
//   node verify-chrome.mjs file.mp4[@t1,t2,...] ...   -> one JSON line per file
import { readFileSync } from 'node:fs';
import { openChrome } from './cdp.mjs';

const c = await openChrome();
try {
  for (const arg of process.argv.slice(2)) {
    const [file, times] = arg.split('@');
    const b64 = readFileSync(file).toString('base64');
    const probe = (times ? times.split(',').map(Number) : []);
    const type = file.endsWith('.m4a') ? 'audio/mp4' : 'video/mp4';
    const r = await c.evaluate(`(async () => {
      const bin = atob(${JSON.stringify(b64)}); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([u8], { type: ${JSON.stringify(type)} }));
      const res = {};
      // Web Audio decode (whole file; uses the audio track)
      try { const ab = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(u8.buffer.slice(0)); res.audioDecodedS = +ab.duration.toFixed(3); res.audioRate = ab.sampleRate; }
      catch (e) { res.audioDecodeError = String(e); }
      const v = document.createElement('video'); v.muted = true; v.src = url; document.body.appendChild(v);
      const meta = await new Promise((ok) => { v.onloadedmetadata = () => ok(true); v.onerror = () => ok(false); setTimeout(() => ok(false), 10000); });
      if (!meta) { res.mediaError = v.error ? v.error.code + ' ' + v.error.message : 'timeout'; return JSON.stringify(res); }
      res.durationS = +v.duration.toFixed(3); res.width = v.videoWidth; res.height = v.videoHeight;
      // marks at the requested times
      const cv = document.createElement('canvas'); cv.width = v.videoWidth || 1; cv.height = v.videoHeight || 1; const g = cv.getContext('2d', { willReadFrequently: true });
      res.marks = [];
      for (const t of ${JSON.stringify(probe)}) {
        await new Promise((ok) => { v.onseeked = ok; v.currentTime = t; setTimeout(ok, 5000); });
        await new Promise((ok) => { v.requestVideoFrameCallback(() => ok()); setTimeout(ok, 400); });
        g.drawImage(v, 0, 0);
        const px = (x, y) => g.getImageData(x, y, 1, 1).data[0];
        // the fixtures carry a 90° rotation matrix: Chrome shows them rotated, so the marks of the encoded frame at
        // (16,16) and (48,16) are drawn at (H-1-16, 16) and (H-1-16, 48) of the upright picture
        const rot = v.videoHeight > v.videoWidth;
        const [x0, y0, x1, y1] = rot ? [v.videoWidth - 17, 16, v.videoWidth - 17, 48] : [16, 16, 48, 16];
        res.marks.push({ t, frame: +(px(x0, y0) / 2.5).toFixed(1), part: +(px(x1, y1) / 60).toFixed(2) });
      }
      // full playback: count presented frames
      if (v.videoWidth) {
        v.currentTime = 0; await new Promise((ok) => { v.onseeked = ok; setTimeout(ok, 2000); });
        let frames = 0; const cb = () => { frames++; v.requestVideoFrameCallback(cb); }; v.requestVideoFrameCallback(cb);
        v.playbackRate = 4;
        const ended = await new Promise((ok) => { v.onended = () => ok(true); v.onerror = () => ok(false); v.play().catch(() => ok(false)); setTimeout(() => ok(false), 30000); });
        res.playedToEnd = ended; res.presentedFrames = frames;
        const q = v.getVideoPlaybackQuality(); res.decodedFrames = q.totalVideoFrames; res.droppedFrames = q.droppedVideoFrames;
      } else {
        v.playbackRate = 4;
        res.playedToEnd = await new Promise((ok) => { v.onended = () => ok(true); v.onerror = () => ok(false); v.play().catch(() => ok(false)); setTimeout(() => ok(false), 30000); });
      }
      res.error = v.error ? v.error.code + ' ' + v.error.message : null;
      return JSON.stringify(res);
    })()`);
    console.log(JSON.stringify({ file: file.split('/').pop(), ...JSON.parse(r) }));
  }
} finally { await c.close(); }
