// D86 piece A: the AudioSpecificConfig fields the cutter needs, and a silent AAC-LC frame used to fill a gap between
// two parts' audio (keeps A/V in sync at a join without re-encoding anything that was recorded).

export interface AacConfig { objectType: number; sampleRate: number; channels: number; frameSamples: number }

const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

export function parseAsc(asc: Uint8Array): AacConfig | null {
  if (asc.length < 2) return null;
  const bits = (asc[0] << 8) | asc[1];
  let objectType = bits >> 11;
  const freqIndex = (bits >> 7) & 0x0f;
  if (objectType === 31 || freqIndex === 15) return null; // escape values: never written by MediaRecorder
  const sampleRate = RATES[freqIndex];
  const channels = (bits >> 3) & 0x0f;
  const frameLengthFlag = (bits >> 2) & 1;
  if (!sampleRate) return null;
  objectType = objectType || 0;
  return { objectType, sampleRate, channels, frameSamples: frameLengthFlag ? 960 : 1024 };
}

export class BitWriter {
  bytes: number[] = [];
  private cur = 0;
  private n = 0;
  put(value: number, count: number): void {
    for (let i = count - 1; i >= 0; i--) {
      this.cur = (this.cur << 1) | ((value >> i) & 1);
      this.n += 1;
      if (this.n === 8) { this.bytes.push(this.cur); this.cur = 0; this.n = 0; }
    }
  }
  done(): Uint8Array {
    if (this.n) { this.bytes.push(this.cur << (8 - this.n)); this.cur = 0; this.n = 0; }
    return new Uint8Array(this.bytes);
  }
}

export function silentIcs(w: BitWriter): void {
  w.put(100, 8);  // global_gain (no scalefactor bands follow, so any value)
  w.put(0, 1);    // ics_reserved_bit
  w.put(0, 2);    // window_sequence ONLY_LONG
  w.put(0, 1);    // window_shape
  w.put(0, 6);    // max_sfb = 0: no sections, scalefactors or spectral data
  w.put(0, 1);    // predictor_data_present
  w.put(0, 1);    // pulse_data_present
  w.put(0, 1);    // tns_data_present
  w.put(0, 1);    // gain_control_data_present
}

/** One raw (no ADTS) AAC-LC frame of silence for mono or stereo; null for other configurations. */
export function silentAacFrame(cfg: AacConfig): Uint8Array | null {
  if (cfg.objectType !== 2 || cfg.frameSamples !== 1024) return null;
  const w = new BitWriter();
  if (cfg.channels === 1) {
    w.put(0, 3); w.put(0, 4); silentIcs(w);                 // SCE, tag 0
  } else if (cfg.channels === 2) {
    w.put(1, 3); w.put(0, 4); w.put(0, 1); silentIcs(w); silentIcs(w); // CPE, tag 0, common_window 0
  } else {
    return null;
  }
  w.put(7, 3);                                               // END
  return w.done();
}
