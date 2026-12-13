"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** One cycle of the alarm: two tones, then a pause (seconds). */
export const ALARM_TONES = [
  { freq: 880, start: 0, length: 0.28 },
  { freq: 660, start: 0.32, length: 0.28 },
] as const;
export const ALARM_PERIOD_MS = 1200;

type Ctor = typeof AudioContext;
function audioCtor(): Ctor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: Ctor; webkitAudioContext?: Ctor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * Looping two-tone alarm with Web Audio (no audio file) while `active`. Browsers keep an AudioContext suspended
 * until the user has interacted with the page: `soundOn` is false until it runs, `enable()` resumes it (call it from
 * a click) and the first click / key press anywhere on the page does the same.
 */
export function useAlarm(active: boolean): { soundOn: boolean; supported: boolean; enable: () => void } {
  const ctxRef = useRef<AudioContext | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  const supported = audioCtor() !== null;

  const enable = useCallback(() => {
    const ctx = ctxRef.current;
    if (ctx && ctx.state !== "running") void ctx.resume().catch(() => {});
  }, []);

  useEffect(() => {
    const Ctx = audioCtor();
    if (!active || !Ctx) return;
    let ctx: AudioContext;
    try {
      ctx = new Ctx();
    } catch {
      return;
    }
    ctxRef.current = ctx;
    const sync = () => setSoundOn(ctx.state === "running");
    ctx.addEventListener("statechange", sync);
    void ctx.resume().catch(() => {});
    sync();

    const beep = () => {
      if (ctx.state !== "running") return;
      const t0 = ctx.currentTime;
      for (const t of ALARM_TONES) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "square";
        osc.frequency.value = t.freq;
        gain.gain.setValueAtTime(0.0001, t0 + t.start);
        gain.gain.exponentialRampToValueAtTime(0.18, t0 + t.start + 0.02);
        gain.gain.setValueAtTime(0.18, t0 + t.start + t.length - 0.04);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + t.start + t.length);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0 + t.start);
        osc.stop(t0 + t.start + t.length + 0.02);
      }
    };
    beep();
    const timer = window.setInterval(beep, ALARM_PERIOD_MS);
    const gesture = () => void ctx.resume().catch(() => {});
    window.addEventListener("pointerdown", gesture);
    window.addEventListener("keydown", gesture);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", gesture);
      window.removeEventListener("keydown", gesture);
      ctx.removeEventListener("statechange", sync);
      ctxRef.current = null;
      void ctx.close().catch(() => {});
      setSoundOn(false);
    };
  }, [active]);

  return { soundOn, supported, enable };
}
