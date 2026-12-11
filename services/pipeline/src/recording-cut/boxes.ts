// D86 piece A: ISO BMFF (MP4) box reading and writing helpers. Pure: Uint8Array in, Uint8Array out; no node: or npm
// imports, so the same code runs in Deno (pipeline-run) and in Node (tests).

export interface Box {
  type: string;
  start: number;       // offset of the box header in the file
  size: number;        // whole box, header included
  headerSize: number;  // 8, or 16 for a 64-bit size
  body: number;        // offset of the payload (start + headerSize)
  end: number;         // start + size
}

export class Mp4Error extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function dv(b: Uint8Array): DataView {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

export function fourcc(b: Uint8Array, at: number): string {
  return String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
}

export function u64(v: DataView, at: number): number {
  const n = v.getBigUint64(at);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Mp4Error('too_large', 'a 64-bit value does not fit in a JS number');
  return Number(n);
}

/** The boxes directly inside [from, to). A size-0 box runs to `to` (only legal for the last box). */
export function children(b: Uint8Array, from: number, to: number): Box[] {
  const v = dv(b);
  const out: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = v.getUint32(at);
    const type = fourcc(b, at + 4);
    let headerSize = 8;
    if (size === 1) {
      if (at + 16 > to) throw new Mp4Error('bad_box', `truncated 64-bit box header at ${at}`);
      size = u64(v, at + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < headerSize || at + size > to) throw new Mp4Error('bad_box', `box ${type} at ${at} has size ${size} past its parent`);
    out.push({ type, start: at, size, headerSize, body: at + headerSize, end: at + size });
    at += size;
  }
  return out;
}

export function find(b: Uint8Array, parent: Box, type: string): Box | null {
  return children(b, parent.body, parent.end).find((c) => c.type === type) ?? null;
}

export function need(b: Uint8Array, parent: Box, type: string): Box {
  const c = find(b, parent, type);
  if (!c) throw new Mp4Error('missing_box', `${parent.type} has no ${type}`);
  return c;
}

/** Path lookup, e.g. path(b, trak, 'mdia', 'minf', 'stbl'). */
export function path(b: Uint8Array, parent: Box, ...types: string[]): Box | null {
  let cur: Box | null = parent;
  for (const t of types) {
    if (!cur) return null;
    cur = find(b, cur, t);
  }
  return cur;
}

// ------------------------------------------------------------------ writing

/** A growable byte writer for box payloads (big-endian, as MP4 is). */
export class Writer {
  private buf: Uint8Array;
  private view: DataView;
  length = 0;
  constructor(initial = 256) {
    this.buf = new Uint8Array(initial);
    this.view = new DataView(this.buf.buffer);
  }
  private room(n: number): void {
    if (this.length + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.length + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }
  u8(x: number): this { this.room(1); this.view.setUint8(this.length, x); this.length += 1; return this; }
  u16(x: number): this { this.room(2); this.view.setUint16(this.length, x); this.length += 2; return this; }
  i16(x: number): this { this.room(2); this.view.setInt16(this.length, x); this.length += 2; return this; }
  u32(x: number): this { this.room(4); this.view.setUint32(this.length, x >>> 0); this.length += 4; return this; }
  i32(x: number): this { this.room(4); this.view.setInt32(this.length, x | 0); this.length += 4; return this; }
  u64(x: number): this { this.room(8); this.view.setBigUint64(this.length, BigInt(x)); this.length += 8; return this; }
  i64(x: number): this { this.room(8); this.view.setBigInt64(this.length, BigInt(x)); this.length += 8; return this; }
  str(s: string): this { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i) & 0xff); return this; }
  bytes(b: Uint8Array): this { this.room(b.length); this.buf.set(b, this.length); this.length += b.length; return this; }
  zeros(n: number): this { this.room(n); this.buf.fill(0, this.length, this.length + n); this.length += n; return this; }
  done(): Uint8Array { return this.buf.slice(0, this.length); }
}

export function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** A plain box around already-encoded payload parts (32-bit size; our boxes stay far below 4 GB except mdat). */
export function box(type: string, ...payload: Uint8Array[]): Uint8Array {
  let n = 8;
  for (const p of payload) n += p.length;
  const w = new Writer(n);
  w.u32(n).str(type);
  for (const p of payload) w.bytes(p);
  return w.done();
}

/** A full box: version + 24-bit flags, then the payload. */
export function fullBox(type: string, version: number, flags: number, ...payload: Uint8Array[]): Uint8Array {
  const head = new Writer(4).u8(version).u8((flags >> 16) & 0xff).u16(flags & 0xffff).done();
  return box(type, head, ...payload);
}

/** The header of an mdat holding `payloadBytes` (64-bit size when it would not fit in 32 bits). */
export function mdatHeader(payloadBytes: number): Uint8Array {
  if (payloadBytes + 8 <= 0xffffffff) return new Writer(8).u32(payloadBytes + 8).str('mdat').done();
  return new Writer(16).u32(1).str('mdat').u64(payloadBytes + 16).done();
}
