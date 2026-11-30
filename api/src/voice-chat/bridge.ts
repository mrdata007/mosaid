// One conversation: browser <-> our API <-> Gemini Live (plan §3.1, §3.3, §3.7). No transport here:
// the route gives a BrowserLink (the browser socket) and a LiveClient (real or fake), so every rule is
// tested without a network. The bridge never resamples: 16 kHz PCM in from the browser, 24 kHz PCM out
// from Google, passed as they are.
//
// Every way a conversation ends goes through end(): it closes both sides and calls deps.finish EXACTLY
// ONCE with the seconds and the tokens Google reported (summed per generation step, see live.ts). When
// Google reported nothing (crash, cut before any answer) the cost is ESTIMATED, never zero.
//
// Logs: ids, codes, seconds and token counts only. Never audio, text, tool answers or the key.
import { addUsage, NO_LIVE_USAGE, type LiveClient, type LiveSession, type LiveSetup, type LiveToolCall, type LiveUsage } from './live.js';
import { aiChannel } from '../ai/channel.js';

export interface BrowserLink {
  sendAudio(pcm24k: Buffer): void;
  sendJson(msg: Record<string, unknown>): void;
  /** Bytes queued towards the browser. */
  buffered(): number;
  close(code: number, reason: string): void;
}

export type EndReason =
  | 'user_stop'
  | 'cap'
  | 'idle'
  | 'browser_closed'
  | 'upstream_closed'
  | 'upstream_goaway'
  | 'upstream_error'
  | 'setup_failed'
  | 'session_invalid'
  | 'shutdown'
  | 'protocol'
  | 'slow_network'
  | 'voice_chat_off'
  | 'forbidden_role';

export interface FinishInfo {
  seconds: number;
  usage: LiveUsage;
  /** false = Google never reported usage: `usage` is the estimate. */
  reported: boolean;
  reason: EndReason;
  toolCalls: number;
}

export interface BridgeDeps {
  live: LiveClient;
  setup: LiveSetup;
  /** Runs one read tool for the model; never throws (a refusal is an answer object). */
  runTool(call: LiveToolCall, signal: AbortSignal): Promise<Record<string, unknown>>;
  finish(info: FinishInfo): Promise<void>;
  maxSeconds: number;
  /**
   * May the conversation go on? Asked every LIMITS.recheckSeconds (security review 2026-11-21): the web
   * session, the owner role, the device and the company switch. An end reason = end now. Never throws
   * (a failed check answers 'session_invalid': fail closed).
   */
  check?: () => Promise<EndReason | null>;
  now?: () => number;
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

/** Limits on what the browser may send (plan §3.1 back-pressure). */
export const LIMITS = {
  frameBytes: 8192,
  textBytes: 1024,
  micBytesPerSecond: 48_000, // 1.5 x real time at 16 kHz 16-bit
  toGoogleBuffered: 256 * 1024,
  toBrowserBuffered: 1024 * 1024,
  idleSeconds: 30,
  warnSeconds: 20,
  toolCallsPerConversation: 40,
  recheckSeconds: 10,
  checkTimeoutMs: 5_000,
};

const MIC_BYTES_PER_S = 32_000;
const OUT_BYTES_PER_S = 48_000;
/** Tokens per second of audio (Google bills 25 / s). */
const AUDIO_TOKENS_PER_S = 25;

export class VoiceBridge {
  private session: LiveSession | null = null;
  private readonly abort = new AbortController();
  private ended = false;
  private startedAt = 0;
  private usage: LiveUsage = NO_LIVE_USAGE;
  private reported = false;
  private micBytes = 0;
  private outBytes = 0;
  private toolChars = 0;
  private toolCalls = 0;
  private windowStart = 0;
  private windowBytes = 0;
  private lastActivity = 0;
  private warned = false;
  private readonly cancelled = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastCheck = 0;
  private checking = false;
  private readonly now: () => number;

  constructor(
    private readonly browser: BrowserLink,
    private readonly deps: BridgeDeps,
  ) {
    this.now = deps.now ?? Date.now;
  }

  get isEnded(): boolean {
    return this.ended;
  }

  /** Opens Google. false = it refused (the conversation is already ended and finished). */
  async start(): Promise<boolean> {
    this.startedAt = this.now();
    this.lastActivity = this.startedAt;
    try {
      this.session = await this.deps.live.open(this.deps.setup, {
        onAudio: (pcm) => this.fromGoogleAudio(pcm),
        onInterrupted: () => this.browser.sendJson({ type: 'interrupted' }),
        onToolCalls: aiChannel((calls) => void this.tools(calls)),
        onToolCancel: (ids) => ids.forEach((id) => this.cancelled.add(id)),
        onUsage: (u) => {
          this.usage = addUsage(this.usage, u);
          this.reported = true;
        },
        onTurnComplete: () => {
          this.lastActivity = this.now();
          this.browser.sendJson({ type: 'turn_complete' });
        },
        onClosed: aiChannel((reason) => void this.end(reason)),
      }, this.abort.signal);
    } catch {
      await this.end('setup_failed');
      return false;
    }
    if (this.ended) {
      this.session.close();
      return false;
    }
    this.browser.sendJson({ type: 'ready', maxSeconds: this.deps.maxSeconds });
    this.timer = setInterval(() => this.tick(), 1000);
    return true;
  }

  /** One binary frame from the browser: 16 kHz 16-bit mono PCM. */
  micFrame(frame: Buffer): void {
    if (this.ended || !this.session) return;
    if (frame.length === 0 || frame.length > LIMITS.frameBytes || frame.length % 2 !== 0) return void this.end('protocol');
    const t = this.now();
    if (t - this.windowStart >= 1000) {
      this.windowStart = t;
      this.windowBytes = 0;
    }
    this.windowBytes += frame.length;
    if (this.windowBytes > LIMITS.micBytesPerSecond) return void this.end('protocol');
    this.micBytes += frame.length;
    if (hasSound(frame)) this.lastActivity = t;
    // Google is slow to read: drop mic audio rather than queue it (the user hears Said stall, not lag).
    if (this.session.buffered() > LIMITS.toGoogleBuffered) return;
    this.session.sendAudio(frame);
  }

  /** One text frame from the browser. */
  control(text: string): void {
    if (this.ended) return;
    if (text.length > LIMITS.textBytes) return void this.end('protocol');
    let m: { type?: unknown };
    try {
      m = JSON.parse(text) as { type?: unknown };
    } catch {
      return void this.end('protocol');
    }
    if (m.type === 'stop') return void this.end('user_stop');
    if (m.type === 'mute') return void this.session?.sendAudioEnd();
    // Anything else is ignored (a newer browser build may send more).
  }

  browserClosed(): void {
    void this.end('browser_closed');
  }

  /** Ends both sides and books the cost once. Safe to call many times. */
  async end(reason: EndReason): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    if (this.timer) clearInterval(this.timer);
    this.abort.abort();
    try {
      this.session?.close();
    } catch {
      /* already closed */
    }
    const seconds = this.startedAt === 0 ? 0 : Math.min(this.deps.maxSeconds, Math.ceil((this.now() - this.startedAt) / 1000));
    const usage = this.reported ? this.usage : this.estimate();
    try {
      this.browser.sendJson({ type: 'end', reason });
      this.browser.close(reason === 'protocol' ? 1008 : 1000, reason);
    } catch {
      /* browser gone */
    }
    this.deps.log?.('voice_chat_end', { reason, seconds, toolCalls: this.toolCalls, reported: this.reported, ...usage });
    await this.deps.finish({ seconds, usage, reported: this.reported, reason, toolCalls: this.toolCalls });
  }

  private estimate(): LiveUsage {
    if (!this.session) return NO_LIVE_USAGE; // Google never accepted the setup: nothing billed
    const setupChars = this.deps.setup.systemText.length + JSON.stringify(this.deps.setup.tools).length;
    return {
      textIn: Math.ceil((setupChars + this.toolChars) / 3),
      audioIn: Math.ceil((this.micBytes / MIC_BYTES_PER_S) * AUDIO_TOKENS_PER_S),
      textOut: 0,
      audioOut: Math.ceil((this.outBytes / OUT_BYTES_PER_S) * AUDIO_TOKENS_PER_S),
    };
  }

  private fromGoogleAudio(pcm: Buffer): void {
    if (this.ended) return;
    this.outBytes += pcm.length;
    this.lastActivity = this.now();
    if (this.browser.buffered() > LIMITS.toBrowserBuffered) return void this.end('slow_network');
    this.browser.sendAudio(pcm);
  }

  private async tools(calls: LiveToolCall[]): Promise<void> {
    this.browser.sendJson({ type: 'thinking' });
    const responses: { id: string; name: string; response: Record<string, unknown> }[] = [];
    for (const call of calls) {
      if (this.ended) return;
      let result: Record<string, unknown>;
      if (++this.toolCalls > LIMITS.toolCallsPerConversation) result = { erreur: 'Trop de questions dans cette conversation.' };
      else result = await this.deps.runTool(call, this.abort.signal);
      if (this.cancelled.has(call.id)) continue;
      this.toolChars += JSON.stringify(result).length;
      responses.push({ id: call.id, name: call.name, response: { result } });
    }
    this.lastActivity = this.now();
    if (!this.ended && responses.length > 0) this.session?.sendToolResponses(responses);
  }

  private tick(): void {
    if (this.ended) return;
    const t = this.now();
    const elapsed = (t - this.startedAt) / 1000;
    const left = this.deps.maxSeconds - elapsed;
    if (left <= 0) return void this.end('cap');
    if (!this.warned && left <= LIMITS.warnSeconds) {
      this.warned = true;
      this.browser.sendJson({ type: 'ending', secondsLeft: Math.ceil(left) });
    }
    if ((t - this.lastActivity) / 1000 >= LIMITS.idleSeconds) return void this.end('idle');
    if (this.deps.check && !this.checking && (t - (this.lastCheck || this.startedAt)) / 1000 >= LIMITS.recheckSeconds) {
      this.lastCheck = t;
      this.checking = true;
      // A hung check (database stuck) must not stop the next ones: past LIMITS.checkTimeoutMs it counts
      // as 'session_invalid' and the conversation ends (fail closed; re-review 2026-11-21).
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<EndReason>((resolve) => {
        timer = setTimeout(() => resolve('session_invalid'), LIMITS.checkTimeoutMs);
      });
      void Promise.race([this.deps.check().catch((): EndReason => 'session_invalid'), timeout]).then((reason) => {
        clearTimeout(timer);
        this.checking = false;
        if (reason) void this.end(reason);
      });
    }
  }
}

/** True when a frame is louder than near-silence (idle detection only, not voice detection). */
function hasSound(frame: Buffer): boolean {
  for (let i = 0; i + 1 < frame.length; i += 32) if (Math.abs(frame.readInt16LE(i)) > 600) return true;
  return false;
}
