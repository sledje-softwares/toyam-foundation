// D86 piece A: read the index (moov) of a non-fragmented MP4 written by Android MediaRecorder (MPEG4Writer) into
// flat per-sample tables. Only what the cutter needs: one or two tracks (H.264 video `avc1`/`avc3`, AAC audio
// `mp4a`), stts / ctts / stss / stsz / stsc / stco / co64, an optional edit list (empty edit + one media edit, as
// MPEG4Writer writes when one track starts later than the other). Fragmented files (moof) and anything else are
// refused with an Mp4Error, never guessed.
import { children, dv, find, fourcc, Mp4Error, need, path, u64 } from './boxes.ts';
import type { Box } from './boxes.ts';

export type TrackKind = 'video' | 'audio';

export interface TrackIndex {
  id: number;
  kind: TrackKind;
  timescale: number;              // mdhd
  language: number;               // mdhd packed ISO-639-2 code
  handlerName: string;
  tkhd: { matrix: Uint8Array; width: number; height: number; volume: number; layer: number; alternateGroup: number };
  /** The whole stsd box (entry count + entries), copied as is when a single entry is used. */
  stsd: Uint8Array;
  /** The sample entries inside stsd (e.g. the `avc1` box with avcC), raw. */
  entries: Uint8Array[];
  /** Raw payload of the decoder configuration (avcC body, or esds body) of entry 1: equal bytes = same encoder setup. */
  codecConfig: Uint8Array;
  codec: string;                  // sample entry type: avc1 / avc3 / mp4a
  /** Presentation offset of the track from the edit list, in seconds (empty edit minus media_time); 0 without edts. */
  presentationOffsetS: number;
  sampleCount: number;
  offsets: Float64Array;          // file offset of each sample
  sizes: Uint32Array;
  dts: Float64Array;              // decode time, track timescale
  durations: Uint32Array;         // stts delta of each sample
  cto: Int32Array;                // composition offset (ctts), 0 without ctts
  sync: Uint8Array | null;        // 1 = sync sample; null = every sample is a sync sample (no stss)
  entryIndex: Uint8Array;         // 1-based sample description index of each sample (stsc)
  /** Media duration from mdhd, track timescale. */
  mediaDuration: number;
}

export interface MovieIndex {
  timescale: number;              // mvhd
  duration: number;               // mvhd, movie timescale
  durationS: number;              // presentation length: max over tracks of (offset + last pts end), seconds
  brands: { major: string; compatible: string[] };
  moov: { start: number; end: number };
  mdat: Array<{ start: number; end: number }>;
  tracks: TrackIndex[];
  video: TrackIndex | null;
  audio: TrackIndex | null;
  /** Things worth knowing that do not stop a cut (e.g. user data dropped). */
  notes: string[];
}

/** Read the box layout and the moov of an MP4 held in memory. Only the moov bytes and box headers are read. */
export function parseMp4(file: Uint8Array): MovieIndex {
  const top = children(file, 0, file.length);
  const notes: string[] = [];
  if (top.some((b) => b.type === 'moof' || b.type === 'mvex')) throw new Mp4Error('fragmented', 'fragmented MP4 is not supported');
  const ftyp = top.find((b) => b.type === 'ftyp');
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) throw new Mp4Error('no_moov', 'no moov box (recording not finalised?)');
  const brands = { major: '', compatible: [] as string[] };
  if (ftyp) {
    brands.major = fourcc(file, ftyp.body);
    for (let at = ftyp.body + 8; at + 4 <= ftyp.end; at += 4) brands.compatible.push(fourcc(file, at));
  }
  return parseMoov(file.subarray(moov.start, moov.end), {
    moov: { start: moov.start, end: moov.end },
    mdat: top.filter((b) => b.type === 'mdat').map((b) => ({ start: b.body, end: b.end })),
    brands,
    notes,
  });
}

/**
 * Parse a moov box held on its own (e.g. fetched with a ranged GET). `moovBytes` starts at the moov header; chunk
 * offsets in it are absolute file offsets and are kept as they are.
 */
export function parseMoov(moovBytes: Uint8Array, ctx: {
  moov?: { start: number; end: number }; mdat?: Array<{ start: number; end: number }>;
  brands?: { major: string; compatible: string[] }; notes?: string[];
} = {}): MovieIndex {
  const b = moovBytes;
  const [moov] = children(b, 0, b.length);
  if (!moov || moov.type !== 'moov') throw new Mp4Error('no_moov', 'bytes do not start with a moov box');
  const notes = ctx.notes ?? [];
  const v = dv(b);
  const mvhd = need(b, moov, 'mvhd');
  const mver = b[mvhd.body];
  const timescale = mver === 1 ? v.getUint32(mvhd.body + 20) : v.getUint32(mvhd.body + 12);
  const duration = mver === 1 ? u64(v, mvhd.body + 24) : v.getUint32(mvhd.body + 16);
  if (!timescale) throw new Mp4Error('bad_mvhd', 'movie timescale is 0');
  if (find(b, moov, 'mvex')) throw new Mp4Error('fragmented', 'fragmented MP4 (mvex) is not supported');
  if (find(b, moov, 'udta') || find(b, moov, 'meta')) notes.push('movie user data / meta (e.g. com.android.version) is not copied');

  const tracks: TrackIndex[] = [];
  for (const trak of children(b, moov.body, moov.end).filter((c) => c.type === 'trak')) {
    const t = parseTrak(b, trak, timescale, notes);
    if (t) tracks.push(t);
  }
  const video = tracks.find((t) => t.kind === 'video') ?? null;
  const audio = tracks.find((t) => t.kind === 'audio') ?? null;
  if (tracks.filter((t) => t.kind === 'video').length > 1 || tracks.filter((t) => t.kind === 'audio').length > 1) {
    throw new Mp4Error('unsupported_tracks', 'more than one video or audio track');
  }
  if (!video && !audio) throw new Mp4Error('no_tracks', 'no H.264 video or AAC audio track');
  let durationS = 0;
  for (const t of tracks) durationS = Math.max(durationS, trackEndS(t));
  return {
    timescale, duration, durationS, brands: ctx.brands ?? { major: '', compatible: [] },
    moov: ctx.moov ?? { start: 0, end: b.length }, mdat: ctx.mdat ?? [], tracks, video, audio, notes,
  };
}

/** Presentation time (seconds, file timeline after the edit list) of sample i. */
export function ptsS(t: TrackIndex, i: number): number {
  return t.presentationOffsetS + (t.dts[i] + t.cto[i]) / t.timescale;
}

/** End of the track's presentation, seconds (latest pts + its duration). */
export function trackEndS(t: TrackIndex): number {
  let end = 0;
  for (let i = 0; i < t.sampleCount; i++) end = Math.max(end, ptsS(t, i) + t.durations[i] / t.timescale);
  return end;
}

function parseTrak(b: Uint8Array, trak: Box, movieTimescale: number, notes: string[]): TrackIndex | null {
  const v = dv(b);
  const tkhd = need(b, trak, 'tkhd');
  const tver = b[tkhd.body];
  const id = tver === 1 ? v.getUint32(tkhd.body + 4 + 16) : v.getUint32(tkhd.body + 4 + 8);
  const tail = tkhd.body + 4 + (tver === 1 ? 32 : 20); // after duration: reserved(8) layer alt volume reserved matrix w h
  const layer = v.getInt16(tail + 8);
  const alternateGroup = v.getInt16(tail + 10);
  const volume = v.getInt16(tail + 12);
  const matrix = b.slice(tail + 16, tail + 52);
  const width = v.getUint32(tail + 52);
  const height = v.getUint32(tail + 56);

  const mdia = need(b, trak, 'mdia');
  const mdhd = need(b, mdia, 'mdhd');
  const dver = b[mdhd.body];
  const timescale = dver === 1 ? v.getUint32(mdhd.body + 20) : v.getUint32(mdhd.body + 12);
  const mediaDuration = dver === 1 ? u64(v, mdhd.body + 24) : v.getUint32(mdhd.body + 16);
  const language = dver === 1 ? v.getUint16(mdhd.body + 32) : v.getUint16(mdhd.body + 20);
  if (!timescale) throw new Mp4Error('bad_mdhd', `track ${id} has timescale 0`);
  const hdlr = need(b, mdia, 'hdlr');
  const handler = fourcc(b, hdlr.body + 8);
  let handlerName = '';
  for (let at = hdlr.body + 24; at < hdlr.end && b[at] !== 0; at++) handlerName += String.fromCharCode(b[at]);
  if (handler !== 'vide' && handler !== 'soun') {
    notes.push(`track ${id} (${handler}) is not copied`);
    return null;
  }
  const kind: TrackKind = handler === 'vide' ? 'video' : 'audio';

  const stbl = path(b, mdia, 'minf', 'stbl');
  if (!stbl) throw new Mp4Error('missing_box', `track ${id} has no stbl`);
  const stsd = need(b, stbl, 'stsd');
  const entries = children(b, stsd.body + 8, stsd.end);
  if (entries.length === 0) throw new Mp4Error('bad_stsd', `track ${id} has no sample entry`);
  const codec = entries[0].type;
  if (kind === 'video' && codec !== 'avc1' && codec !== 'avc3') throw new Mp4Error('unsupported_codec', `video codec ${codec} (only H.264 avc1/avc3)`);
  if (kind === 'audio' && codec !== 'mp4a') throw new Mp4Error('unsupported_codec', `audio codec ${codec} (only AAC mp4a)`);
  const codecConfig = sampleEntryConfig(b, entries[0], kind);

  // ---- edit list: [empty edit] + one media edit at rate 1 (what MPEG4Writer writes); anything else is refused
  let presentationOffsetS = 0;
  const elst = path(b, trak, 'edts', 'elst');
  if (elst) {
    const ever = b[elst.body];
    const n = v.getUint32(elst.body + 4);
    let at = elst.body + 8;
    let emptyS = 0;
    let media = 0;
    for (let k = 0; k < n; k++) {
      const segDur = ever === 1 ? u64(v, at) : v.getUint32(at);
      const mediaTime = ever === 1 ? Number(v.getBigInt64(at + 8)) : v.getInt32(at + 4);
      const rate = v.getInt16(at + (ever === 1 ? 16 : 8));
      at += ever === 1 ? 20 : 12;
      if (mediaTime === -1) { emptyS += segDur / movieTimescale; continue; }
      media += 1;
      if (media > 1 || rate !== 1) throw new Mp4Error('unsupported_edit_list', `track ${id} has an edit list with ${n} entries / rate ${rate}`);
      presentationOffsetS = emptyS - mediaTime / timescale;
    }
  }

  // ---- sample tables
  const stsz = find(b, stbl, 'stsz');
  if (!stsz) throw new Mp4Error('unsupported_tables', `track ${id} has no stsz (stz2 is not supported)`);
  const constSize = v.getUint32(stsz.body + 4);
  const sampleCount = v.getUint32(stsz.body + 8);
  const sizes = new Uint32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) sizes[i] = constSize || v.getUint32(stsz.body + 12 + 4 * i);

  const stts = need(b, stbl, 'stts');
  const dts = new Float64Array(sampleCount);
  const durations = new Uint32Array(sampleCount);
  {
    const n = v.getUint32(stts.body + 4);
    let i = 0;
    let t = 0;
    for (let k = 0; k < n; k++) {
      const count = v.getUint32(stts.body + 8 + 8 * k);
      const delta = v.getUint32(stts.body + 12 + 8 * k);
      for (let c = 0; c < count && i < sampleCount; c++, i++) { dts[i] = t; durations[i] = delta; t += delta; }
    }
    if (i !== sampleCount) throw new Mp4Error('bad_stts', `track ${id}: stts covers ${i} of ${sampleCount} samples`);
  }

  const cto = new Int32Array(sampleCount);
  const ctts = find(b, stbl, 'ctts');
  if (ctts) {
    const cver = b[ctts.body];
    const n = v.getUint32(ctts.body + 4);
    let i = 0;
    for (let k = 0; k < n; k++) {
      const count = v.getUint32(ctts.body + 8 + 8 * k);
      const off = cver === 1 ? v.getInt32(ctts.body + 12 + 8 * k) : v.getUint32(ctts.body + 12 + 8 * k);
      for (let c = 0; c < count && i < sampleCount; c++, i++) cto[i] = off;
    }
  }

  let sync: Uint8Array | null = null;
  const stss = find(b, stbl, 'stss');
  if (stss) {
    sync = new Uint8Array(sampleCount);
    const n = v.getUint32(stss.body + 4);
    for (let k = 0; k < n; k++) {
      const s = v.getUint32(stss.body + 8 + 4 * k);
      if (s >= 1 && s <= sampleCount) sync[s - 1] = 1;
    }
  }

  const stco = find(b, stbl, 'stco');
  const co64 = find(b, stbl, 'co64');
  const chunkBox = stco ?? co64;
  if (!chunkBox) throw new Mp4Error('missing_box', `track ${id} has no stco / co64`);
  const chunkCount = v.getUint32(chunkBox.body + 4);
  const chunkOffsets = new Float64Array(chunkCount);
  for (let k = 0; k < chunkCount; k++) {
    chunkOffsets[k] = stco ? v.getUint32(chunkBox.body + 8 + 4 * k) : u64(v, chunkBox.body + 8 + 8 * k);
  }

  const stsc = need(b, stbl, 'stsc');
  const offsets = new Float64Array(sampleCount);
  const entryIndex = new Uint8Array(sampleCount);
  {
    const n = v.getUint32(stsc.body + 4);
    const first: number[] = [];
    const per: number[] = [];
    const desc: number[] = [];
    for (let k = 0; k < n; k++) {
      first.push(v.getUint32(stsc.body + 8 + 12 * k));
      per.push(v.getUint32(stsc.body + 12 + 12 * k));
      desc.push(v.getUint32(stsc.body + 16 + 12 * k));
    }
    let i = 0;
    for (let k = 0; k < n; k++) {
      const lastChunk = k + 1 < n ? first[k + 1] - 1 : chunkCount;
      for (let c = first[k]; c <= lastChunk && i < sampleCount; c++) {
        let at = chunkOffsets[c - 1];
        for (let s = 0; s < per[k] && i < sampleCount; s++, i++) {
          offsets[i] = at;
          entryIndex[i] = desc[k];
          at += sizes[i];
        }
      }
    }
    if (i !== sampleCount) throw new Mp4Error('bad_stsc', `track ${id}: stsc covers ${i} of ${sampleCount} samples`);
  }

  return {
    id, kind, timescale, language, handlerName,
    tkhd: { matrix, width, height, volume, layer, alternateGroup },
    stsd: b.slice(stsd.start, stsd.end),
    entries: entries.map((e) => b.slice(e.start, e.end)),
    codecConfig, codec, presentationOffsetS, sampleCount, offsets, sizes, dts, durations, cto, sync, entryIndex, mediaDuration,
  };
}

/** The decoder configuration of a sample entry: avcC body for video, esds body for audio. */
function sampleEntryConfig(b: Uint8Array, entry: Box, kind: TrackKind): Uint8Array {
  // VisualSampleEntry: 8 (SampleEntry) + 70 bytes before child boxes; AudioSampleEntry (v0): 8 + 20.
  const childStart = entry.body + (kind === 'video' ? 78 : 28);
  const kids = children(b, childStart, entry.end);
  if (kind === 'video') {
    const avcC = kids.find((k) => k.type === 'avcC');
    if (!avcC) throw new Mp4Error('bad_stsd', 'H.264 sample entry without avcC');
    return b.slice(avcC.body, avcC.end);
  }
  const version = dv(b).getUint16(entry.body + 8);
  if (version !== 0) throw new Mp4Error('unsupported_codec', `mp4a sample entry version ${version}`);
  const esds = kids.find((k) => k.type === 'esds');
  if (!esds) throw new Mp4Error('bad_stsd', 'AAC sample entry without esds');
  return b.slice(esds.body, esds.end);
}

/** AudioSpecificConfig bytes from an esds body (DecoderSpecificInfo, tag 5). */
export function audioSpecificConfig(esdsBody: Uint8Array): Uint8Array | null {
  // esds body: version/flags (4), then descriptors: tag(1) + size (1..4 bytes, 7 bits each) + payload.
  let at = 4;
  const readLen = (): number => {
    let len = 0;
    for (let k = 0; k < 4; k++) {
      const c = esdsBody[at++];
      len = (len << 7) | (c & 0x7f);
      if (!(c & 0x80)) break;
    }
    return len;
  };
  while (at < esdsBody.length) {
    const tag = esdsBody[at++];
    const len = readLen();
    if (tag === 3) { at += 3; const flags = esdsBody[at - 1]; if (flags & 0x80) at += 2; if (flags & 0x40) at += 1 + esdsBody[at]; if (flags & 0x20) at += 2; continue; }
    if (tag === 4) { at += 13; continue; }
    if (tag === 5) return esdsBody.slice(at, at + len);
    at += len;
  }
  return null;
}

/** SPS and PPS NAL units and the NAL length size from an avcC body. */
export function avcParameterSets(avcC: Uint8Array): { lengthSize: number; sps: Uint8Array[]; pps: Uint8Array[] } {
  const v = dv(avcC);
  const lengthSize = (avcC[4] & 3) + 1;
  const sps: Uint8Array[] = [];
  const pps: Uint8Array[] = [];
  let at = 6;
  const nSps = avcC[5] & 0x1f;
  for (let k = 0; k < nSps; k++) { const l = v.getUint16(at); sps.push(avcC.slice(at + 2, at + 2 + l)); at += 2 + l; }
  const nPps = avcC[at++];
  for (let k = 0; k < nPps; k++) { const l = v.getUint16(at); pps.push(avcC.slice(at + 2, at + 2 + l)); at += 2 + l; }
  return { lengthSize, sps, pps };
}

/**
 * Where the moov of a part is, from the first bytes of the file (e.g. a 64 KB ranged GET) and the object size, so
 * the job can fetch only the index: MPEG4Writer puts moov after ftyp (reserved space) or after mdat at the end.
 * Returns the byte range [start, end) of the moov box, or null when the head does not say (fetch the whole part).
 */
export function locateMoov(head: Uint8Array, fileSize: number): { start: number; end: number } | null {
  const v = dv(head);
  let at = 0;
  while (at + 8 <= head.length) {
    let size = v.getUint32(at);
    const type = fourcc(head, at + 4);
    if (size === 1) { if (at + 16 > head.length) return null; size = u64(v, at + 8); }
    else if (size === 0) size = fileSize - at;
    if (size < 8) return null;
    if (type === 'moov') return { start: at, end: at + size };
    if (type === 'moof') throw new Mp4Error('fragmented', 'fragmented MP4 is not supported');
    at += size;
    if (at >= fileSize) return null;
  }
  // the boxes so far end past the head: the next box header is at `at` (the moov, after mdat, at the end of the file)
  return at < fileSize ? { start: at, end: fileSize } : null;
}
