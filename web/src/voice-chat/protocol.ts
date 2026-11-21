// The browser side of the voice-chat socket (plan §3.1). Pure functions only (tested without a browser):
// the server's text messages, the socket address, and the audio maths (mic -> 16 kHz Int16 LE frames of
// 40 ms; the server's 24 kHz Int16 LE -> Float32 for the playback worklet).

export const MIC_RATE = 16_000;
export const FRAME_SAMPLES = 640; // 40 ms at 16 kHz
export const FRAME_BYTES = FRAME_SAMPLES * 2;
export const PLAY_RATE = 24_000;
/** Above this many bytes waiting in the socket (2 s of mic), new mic frames are dropped: "connexion faible". */
export const MAX_BUFFERED = 64 * 1024;
/** The server wants the ticket within 5 s of the socket opening. */
export const START_PATH = '/v1/voice-chat/start';
export const WS_PATH = '/v1/voice-chat/ws';

export type ServerMessage =
  | { type: 'ready'; maxSeconds: number }
  | { type: 'thinking' }
  | { type: 'interrupted' }
  | { type: 'turn_complete' }
  | { type: 'ending'; secondsLeft: number }
  | { type: 'end'; reason: string };

/** One text frame from the server; anything unknown or malformed -> null (ignored). */
export function parseServerText(text: string): ServerMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const m = v as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : null);
  switch (m.type) {
    case 'ready': {
      const s = num(m.maxSeconds);
      return s === null ? null : { type: 'ready', maxSeconds: s };
    }
    case 'thinking':
    case 'interrupted':
    case 'turn_complete':
      return { type: m.type };
    case 'ending': {
      const s = num(m.secondsLeft);
      return s === null ? null : { type: 'ending', secondsLeft: s };
    }
    case 'end':
      return { type: 'end', reason: typeof m.reason === 'string' ? m.reason : 'unknown' };
    default:
      return null;
  }
}

export const startMessage = (ticket: string) => JSON.stringify({ type: 'start', ticket });
export const STOP_MESSAGE = JSON.stringify({ type: 'stop' });
export const MUTE_MESSAGE = JSON.stringify({ type: 'mute' });

/**
 * The socket address: the API origin with ws / wss. `base` is apiBase() ('' = same origin as the page;
 * the phone build sets an absolute https URL).
 */
export function wsUrl(base: string, page: { protocol: string; host: string }): string {
  if (base) {
    const u = new URL(base);
    u.protocol = u.protocol === 'http:' ? 'ws:' : 'wss:';
    u.pathname = WS_PATH;
    u.search = '';
    u.hash = '';
    return u.toString();
  }
  return `${page.protocol === 'http:' ? 'ws:' : 'wss:'}//${page.host}${WS_PATH}`;
}

/** One Float32 sample (-1..1) to Int16. */
export function toInt16(x: number): number {
  const c = x > 1 ? 1 : x < -1 ? -1 : Number.isNaN(x) ? 0 : x;
  return c < 0 ? Math.round(c * 0x8000) : Math.round(c * 0x7fff);
}

/**
 * Mic samples at the context's rate -> 16 kHz mono Int16 LE frames of 640 samples (1280 bytes).
 * Downsampling: average of the input samples falling in each output slot, then decimate (plan §3.1:
 * used when the browser refuses a 16 kHz context; at 16 kHz every sample passes as is).
 */
export class MicFramer {
  private readonly ratio: number;
  private phase = 0;
  private acc = 0;
  private count = 0;
  private last = 0;
  private frame = new DataView(new ArrayBuffer(FRAME_BYTES));
  private filled = 0;

  constructor(
    inputRate: number,
    private readonly onFrame: (frame: ArrayBuffer) => void,
  ) {
    this.ratio = inputRate > 0 ? inputRate / MIC_RATE : 1;
  }

  push(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i++) {
      this.acc += samples[i]!;
      this.count++;
      this.phase += 1;
      while (this.phase >= this.ratio) {
        const v = this.count > 0 ? this.acc / this.count : this.last;
        this.last = v;
        this.acc = 0;
        this.count = 0;
        this.phase -= this.ratio;
        this.emit(v);
      }
    }
  }

  private emit(v: number): void {
    this.frame.setInt16(this.filled * 2, toInt16(v), true);
    this.filled++;
    if (this.filled === FRAME_SAMPLES) {
      const out = this.frame.buffer;
      this.frame = new DataView(new ArrayBuffer(FRAME_BYTES));
      this.filled = 0;
      this.onFrame(out as ArrayBuffer);
    }
  }
}

/** Server audio (Int16 LE) -> Float32 samples. An odd last byte is ignored. */
export function pcm16ToFloat(buf: ArrayBuffer): Float32Array {
  const view = new DataView(buf);
  const n = Math.floor(buf.byteLength / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = view.getInt16(i * 2, true);
    out[i] = s < 0 ? s / 0x8000 : s / 0x7fff;
  }
  return out;
}

/** Linear resampling (playback when the browser gave a context at another rate than 24 kHz). */
export function resampleLinear(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to || input.length === 0) return input;
  const n = Math.max(1, Math.round((input.length * to) / from));
  const out = new Float32Array(n);
  const step = from / to;
  for (let i = 0; i < n; i++) {
    const pos = i * step;
    const j = Math.floor(pos);
    const a = input[Math.min(j, input.length - 1)]!;
    const b = input[Math.min(j + 1, input.length - 1)]!;
    out[i] = a + (b - a) * (pos - j);
  }
  return out;
}
