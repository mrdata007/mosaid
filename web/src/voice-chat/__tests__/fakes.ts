// Test stand-ins for the browser parts of a conversation: a WebSocket, the mic, the playback. No network, no audio.
import type { Mic, Playback } from '../session';

export class FakeSocket {
  static instances: FakeSocket[] = [];
  static reset(): void {
    FakeSocket.instances = [];
  }
  static last(): FakeSocket {
    const s = FakeSocket.instances[FakeSocket.instances.length - 1];
    if (!s) throw new Error('no socket opened');
    return s;
  }

  binaryType: BinaryType = 'blob';
  readyState = 0;
  bufferedAmount = 0;
  sent: (string | ArrayBuffer)[] = [];
  closed: number | null = null;
  onopen: ((ev: Event) => unknown) | null = null;
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  onclose: ((ev: CloseEvent) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;

  constructor(readonly url = '') {
    FakeSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer): void {
    if (this.readyState !== 1) throw new Error('not open');
    this.sent.push(data);
  }

  close(code = 1000): void {
    this.closed = code;
    this.readyState = 3;
  }

  // ---- driven by the test ----
  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }
  text(msg: object): void {
    this.onmessage?.({ data: JSON.stringify(msg) } as MessageEvent);
  }
  audio(samples: number): void {
    this.onmessage?.({ data: new ArrayBuffer(samples * 2) } as MessageEvent);
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006 } as CloseEvent);
  }
  texts(): unknown[] {
    return this.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as unknown);
  }
  binaries(): ArrayBuffer[] {
    return this.sent.filter((d): d is ArrayBuffer => d instanceof ArrayBuffer);
  }
}

export interface FakeMic extends Mic {
  feed(samples: number): void;
  stopped: boolean;
}

export function fakeMic(rate = 16_000): FakeMic {
  let cb: ((s: Float32Array) => void) | null = null;
  const m: FakeMic = {
    rate,
    stopped: false,
    start(onSamples) {
      cb = onSamples;
    },
    stop() {
      m.stopped = true;
    },
    feed(samples) {
      cb?.(new Float32Array(samples).fill(0.1));
    },
  };
  return m;
}

export interface FakePlayback extends Playback {
  queued: number;
  clears: number;
  closed: boolean;
}

export function fakePlayback(rate = 24_000): FakePlayback {
  const p: FakePlayback = {
    rate,
    queued: 0,
    clears: 0,
    closed: false,
    push(s) {
      p.queued += s.length;
    },
    clear() {
      p.queued = 0;
      p.clears++;
    },
    close() {
      p.closed = true;
    },
  };
  return p;
}

export const micRefused = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
