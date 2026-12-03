// What the person hears and feels after a scan (people who read little: the sound says it). A short high beep and
// one buzz for a good scan; two low tones and a double buzz for an unknown code or a refusal. WebAudio only (no
// sound file to download); the audio context is made on the tap that opens the scanner (browsers allow sound
// only after a tap). Silent where the phone has no WebAudio or no vibration.

type Ctor = typeof AudioContext;
let ctx: AudioContext | null = null;

function audioCtor(): Ctor | null {
  const w = globalThis as unknown as { AudioContext?: Ctor; webkitAudioContext?: Ctor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/** Called on the tap that opens the scanner: the audio context exists (and may play) from then on. */
export function primeScanSound(): void {
  if (ctx) {
    void ctx.resume?.().catch(() => undefined);
    return;
  }
  const C = audioCtor();
  if (!C) return;
  try {
    ctx = new C();
  } catch {
    ctx = null;
  }
}

function tone(c: AudioContext, freq: number, start: number, length: number) {
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = 'square';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(0.2, start + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(gain).connect(c.destination);
  osc.start(start);
  osc.stop(start + length + 0.02);
}

export type ScanSignal = 'ok' | 'bad';

/** Beep + vibrate. Never throws (a phone without sound still scans). */
export function scanSignal(kind: ScanSignal): void {
  try {
    if (ctx) {
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      const t = ctx.currentTime;
      if (kind === 'ok') tone(ctx, 1760, t, 0.09);
      else {
        tone(ctx, 330, t, 0.14);
        tone(ctx, 247, t + 0.18, 0.2);
      }
    }
  } catch {
    // no sound: the words on screen still say it
  }
  try {
    const nav = globalThis.navigator as Navigator & { vibrate?: (p: number | number[]) => boolean };
    nav?.vibrate?.(kind === 'ok' ? 60 : [90, 60, 90]);
  } catch {
    // no vibration
  }
}
