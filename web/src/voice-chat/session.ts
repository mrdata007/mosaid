// One conversation with Said (plan §3.1, §3.7). Order: playback opened on the tap (so the browser lets it
// play), then the mic (refused -> plain message, /start is NOT called), then POST /v1/voice-chat/start,
// then the socket: ticket first, mic frames only after `ready`. Every way out runs `finish` once: mic tracks
// stopped, playback closed, socket closed. The audio parts and the start call come in as deps (tests fake
// them; audio.ts has the browser ones).
import '../i18n/ns/accueil';
import { MAX_BUFFERED, MicFramer, pcm16ToFloat, resampleLinear, PLAY_RATE, parseServerText, startMessage, STOP_MESSAGE, type ServerMessage } from './protocol';
import { i18n } from '../i18n';
import { endReasonMessage, startErrorMessage } from './strings';

export type Phase = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'ending';

export interface View {
  phase: Phase;
  /** Seconds before the server cuts (from `ending`), null otherwise. */
  secondsLeft: number | null;
  /** Mic frames are being dropped (socket backed up). */
  weak: boolean;
  /** The last plain sentence for the screen (why it ended / could not start), null = nothing to say. */
  message: string | null;
}

export const IDLE: View = { phase: 'idle', secondsLeft: null, weak: false, message: null };

export interface Mic {
  /** The capture context's sample rate (16 000 when the browser allowed it). */
  readonly rate: number;
  /** Starts handing over Float32 mono samples. */
  start(onSamples: (s: Float32Array) => void): void;
  /** Stops the tracks and closes the context. */
  stop(): void;
}

export interface Playback {
  readonly rate: number;
  push(samples: Float32Array): void;
  /** Empties the queue at once (barge-in). */
  clear(): void;
  close(): void;
}

export interface SocketLike {
  binaryType: BinaryType;
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: Event) => unknown) | null;
  onmessage: ((ev: MessageEvent) => unknown) | null;
  onclose: ((ev: CloseEvent) => unknown) | null;
  onerror: ((ev: Event) => unknown) | null;
}

export interface StartAnswer {
  sessionId: string;
  ticket: string;
  maxSeconds: number;
}

/** POST /start refused: `code` is the server's code (or `network`). */
export class StartRefused extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'StartRefused';
  }
}

export interface SessionDeps {
  /** Called on the tap, before any await. */
  openPlayback(): Playback;
  /** Rejects when the browser refuses the mic (DOMException NotAllowedError / NotFoundError ...). */
  openMic(): Promise<Mic>;
  /** Rejects with StartRefused. */
  start(): Promise<StartAnswer>;
  openSocket(): SocketLike;
  /** Stops an offline clip playing (optional: no public API for it yet). */
  stopClips?(): void;
}

const OPEN = 1;
/** After a tap on stop: how long we wait for the server's `end` before closing ourselves. */
const STOP_GRACE_MS = 1500;

function micMessage(e: unknown): string {
  const name = typeof e === 'object' && e !== null && 'name' in e ? String((e as { name: unknown }).name) : '';
  if (name === 'SetupError') return endReasonMessage('setup_failed') ?? i18n.t('accueil:voice.error.refused'); // no audio worklet in this browser
  return name === 'NotFoundError' || name === 'OverconstrainedError' ? i18n.t('accueil:voice.error.missing') : i18n.t('accueil:voice.error.refused');
}

export class VoiceChatSession {
  private view: View = { ...IDLE, phase: 'connecting' };
  private done = false;
  private ready = false;
  private userStopped = false;
  private mic: Mic | null = null;
  private playback: Playback | null = null;
  private socket: SocketLike | null = null;
  private countdown: ReturnType<typeof setInterval> | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private turnTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the queued playback runs out (ms, Date.now clock). */
  private playEndsAt = 0;

  constructor(
    private readonly deps: SessionDeps,
    private readonly onView: (v: View) => void,
    private readonly onFinished: (message?: string | null) => void = () => {},
    private readonly onTurnComplete: () => void = () => {},
  ) {}

  get active(): boolean {
    return !this.done;
  }

  private set(patch: Partial<View>): void {
    if (this.done && patch.phase !== 'idle') return;
    this.view = { ...this.view, ...patch };
    this.onView(this.view);
  }

  async begin(): Promise<void> {
    this.set({ phase: 'connecting', message: null });
    try {
      this.deps.stopClips?.();
    } catch {
      /* never block the conversation on the speaker */
    }
    try {
      this.playback = this.deps.openPlayback();
    } catch {
      this.finish(endReasonMessage('setup_failed'));
      return;
    }
    try {
      this.mic = await this.deps.openMic();
    } catch (e) {
      this.finish(micMessage(e));
      return;
    }
    if (this.done) {
      this.mic.stop(); // stopped while the browser asked for the mic
      return;
    }
    let answer: StartAnswer;
    try {
      answer = await this.deps.start();
    } catch (e) {
      this.finish(startErrorMessage(e instanceof StartRefused ? e.code : 'network'));
      return;
    }
    if (this.done) return;
    let ws: SocketLike;
    try {
      ws = this.deps.openSocket();
    } catch {
      this.finish(endReasonMessage('connection_lost'));
      return;
    }
    this.socket = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      try {
        ws.send(startMessage(answer.ticket));
      } catch {
        this.finish(endReasonMessage('connection_lost'));
      }
    };
    ws.onmessage = (ev) => this.onMessage(ev.data);
    ws.onerror = () => {};
    ws.onclose = () => this.finish(this.userStopped ? null : endReasonMessage('connection_lost'));

    const framer = new MicFramer(this.mic.rate, (frame) => this.sendFrame(frame));
    this.mic.start((s) => {
      if (this.ready && !this.done && !this.userStopped) framer.push(s);
    });
  }

  private sendFrame(frame: ArrayBuffer): void {
    const ws = this.socket;
    if (!ws || ws.readyState !== OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFERED) {
      if (!this.view.weak) this.set({ weak: true });
      return; // dropped: the server would only hear it late
    }
    if (this.view.weak && ws.bufferedAmount <= MAX_BUFFERED / 2) this.set({ weak: false });
    try {
      ws.send(frame);
    } catch {
      /* the close event follows */
    }
  }

  private onMessage(data: unknown): void {
    if (this.done) return;
    if (data instanceof ArrayBuffer) {
      this.play(data);
      return;
    }
    if (typeof data !== 'string') return;
    const m = parseServerText(data);
    if (m) this.onControl(m);
  }

  private play(buf: ArrayBuffer): void {
    const p = this.playback;
    if (!p || this.userStopped) return;
    const samples = resampleLinear(pcm16ToFloat(buf), PLAY_RATE, p.rate);
    p.push(samples);
    const now = Date.now();
    this.playEndsAt = Math.max(now, this.playEndsAt) + (samples.length / p.rate) * 1000;
    if (this.turnTimer) {
      clearTimeout(this.turnTimer);
      this.turnTimer = null;
    }
    if (this.view.phase !== 'speaking' && this.view.phase !== 'ending') this.set({ phase: 'speaking' });
  }

  private onControl(m: ServerMessage): void {
    switch (m.type) {
      case 'ready':
        this.ready = true;
        this.set({ phase: 'listening' });
        return;
      case 'thinking':
        if (this.view.phase !== 'ending') this.set({ phase: 'thinking' });
        return;
      case 'interrupted':
        // barge-in: what Said was saying goes at once
        this.playback?.clear();
        this.playEndsAt = 0;
        if (this.turnTimer) clearTimeout(this.turnTimer);
        this.turnTimer = null;
        if (this.view.phase !== 'ending') this.set({ phase: 'listening' });
        return;
      case 'turn_complete': {
        // Said finished generating; he is still "speaking" until the queued audio has played
        const left = this.playEndsAt - Date.now();
        if (this.turnTimer) clearTimeout(this.turnTimer);
        const back = () => {
          this.turnTimer = null;
          if (this.view.phase === 'speaking' || this.view.phase === 'thinking') this.set({ phase: 'listening' });
          this.onTurnComplete();
        };
        if (left <= 0) back();
        else this.turnTimer = setTimeout(back, left);
        return;
      }
      case 'ending':
        this.startCountdown(m.secondsLeft);
        return;
      case 'end':
        this.finish(endReasonMessage(m.reason));
        return;
    }
  }

  private startCountdown(seconds: number): void {
    if (this.countdown) clearInterval(this.countdown);
    this.set({ secondsLeft: seconds });
    this.countdown = setInterval(() => {
      const s = (this.view.secondsLeft ?? 0) - 1;
      this.set({ secondsLeft: Math.max(0, s) });
      if (s <= 0 && this.countdown) {
        clearInterval(this.countdown);
        this.countdown = null;
      }
    }, 1000);
  }

  /** The tap on stop, the tab hidden, the page left. */
  stop(): void {
    if (this.done || this.userStopped) return;
    this.userStopped = true;
    this.mic?.stop();
    this.playback?.clear();
    const ws = this.socket;
    if (!ws || ws.readyState !== OPEN) {
      this.finish(null);
      return;
    }
    this.set({ phase: 'ending' });
    try {
      ws.send(STOP_MESSAGE);
    } catch {
      /* closing anyway */
    }
    this.stopTimer = setTimeout(() => this.finish(null), STOP_GRACE_MS);
  }

  /** Every end: once. */
  private finish(message: string | null): void {
    if (this.done) return;
    this.done = true;
    for (const t of [this.stopTimer, this.turnTimer]) if (t) clearTimeout(t);
    if (this.countdown) clearInterval(this.countdown);
    try {
      this.mic?.stop();
    } catch {
      /* already stopped */
    }
    try {
      this.playback?.close();
    } catch {
      /* already closed */
    }
    const ws = this.socket;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      ws.onopen = null;
      try {
        ws.close(1000);
      } catch {
        /* already closed */
      }
    }
    this.view = { phase: 'idle', secondsLeft: null, weak: false, message };
    this.onView(this.view);
    this.onFinished(message);
  }
}
