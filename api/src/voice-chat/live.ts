// Gemini Live, seen as one small interface (plan 2026-11-21-voice-chat-gemini-live.md §3.1). The real
// client opens a WebSocket to Google and COSTS MONEY: built only in main.ts when VOICE_CHAT=gemini and
// GEMINI_API_KEY is set, never in tests (tests and VOICE_CHAT=fake use fakeLiveClient).
//
// Fixed host: no environment variable can send the key elsewhere. The key goes only in the
// x-goog-api-key header of the upgrade (Node's built-in WebSocket accepts headers: checked 2026-11-21),
// never in the URL, a log or an error. No reconnect, no session resumption (a second socket would be a
// second bill: the bridge ends the conversation instead).
//
// Wire facts (aistudio.google.com/api-reference/live, read 2026-11-21; checked by the gate harness
// tools/gate-tests/src/voice-chat): first message `setup`, wait for `setupComplete`; mic audio as
// `realtimeInput.audio` 16 kHz 16-bit PCM base64; answers in `serverContent.modelTurn.parts[].inlineData`
// (24 kHz PCM base64); `toolCall.functionCalls[]` answered by `toolResponse.functionResponses[]` (matched
// by id); `usageMetadata` arrives once per generation step and each one is billed (the prompt is read
// again at every step), so the bridge SUMS them.

import { aiChannel } from '../ai/channel.js';

export const LIVE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
export const LIVE_MODEL = 'gemini-3.8-live';

export interface FunctionDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LiveSetup {
  model: string;
  voiceName: string;
  systemText: string;
  tools: FunctionDeclaration[];
  /** Gate harness only: production never asks Google for transcripts (plan §3.4). */
  transcripts?: boolean;
}

export interface LiveToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/** Tokens of one generation step, split the way they are priced. */
export interface LiveUsage {
  textIn: number;
  audioIn: number;
  textOut: number;
  audioOut: number;
}

export const NO_LIVE_USAGE: LiveUsage = { textIn: 0, audioIn: 0, textOut: 0, audioOut: 0 };

export interface LiveHandlers {
  onAudio(pcm24k: Buffer): void;
  onInterrupted(): void;
  onToolCalls(calls: LiveToolCall[]): void;
  onToolCancel(ids: string[]): void;
  onUsage(u: LiveUsage): void;
  onTurnComplete(): void;
  /** Google ends the connection soon (goAway) or closed it. Called once. */
  onClosed(reason: 'upstream_closed' | 'upstream_goaway' | 'upstream_error'): void;
}

export interface LiveSession {
  sendAudio(pcm16k: Buffer): void;
  /** The mic stopped (mute): lets Google's voice detection close the turn. */
  sendAudioEnd(): void;
  sendToolResponses(responses: { id: string; name: string; response: Record<string, unknown> }[]): void;
  /** Bytes queued towards Google (back-pressure). */
  buffered(): number;
  close(): void;
}

export interface LiveClient {
  /** Resolves once Google answered setupComplete; rejects (nothing billed) if it never does. */
  open(setup: LiveSetup, handlers: LiveHandlers, signal: AbortSignal): Promise<LiveSession>;
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.ceil(v) : 0);
type Detail = { modality?: unknown; tokenCount?: unknown }[] | undefined;
const byModality = (list: Detail, m: string): number => (Array.isArray(list) ? list : []).filter((d) => d?.modality === m).reduce((s, d) => s + n(d?.tokenCount), 0);

/**
 * One usageMetadata message -> priced token counts. Input text = everything in the prompt that is not
 * audio (system text, tools, tool answers, and any count Google does not split out: priced as text).
 * Thinking is billed as text output.
 */
export function parseUsage(u: Record<string, unknown>): LiveUsage {
  const promptAudio = byModality(u.promptTokensDetails as Detail, 'AUDIO') + byModality(u.toolUsePromptTokensDetails as Detail, 'AUDIO');
  const promptAll = n(u.promptTokenCount) + n(u.toolUsePromptTokenCount);
  const respAudio = byModality(u.responseTokensDetails as Detail, 'AUDIO');
  const respAll = n(u.responseTokenCount);
  return {
    textIn: Math.max(0, promptAll - promptAudio),
    audioIn: promptAudio,
    textOut: Math.max(0, respAll - respAudio) + n(u.thoughtsTokenCount),
    audioOut: Math.min(respAudio, respAll === 0 ? respAudio : respAll),
  };
}

export function addUsage(a: LiveUsage, b: LiveUsage): LiveUsage {
  return { textIn: a.textIn + b.textIn, audioIn: a.audioIn + b.audioIn, textOut: a.textOut + b.textOut, audioOut: a.audioOut + b.audioOut };
}

/**
 * Google's end-of-speech wait (automaticActivityDetection.silenceDurationMs; Google's default is about
 * 800 ms). Gate round 3: 500 ms met the latency bars but clipped the middle of one Darija question (an
 * owner pausing mid-sentence), so 600 ms. To settle with round 3b (Ali's human recordings).
 */
export const END_OF_SPEECH_MS = 600;
/** Audio kept before the detected start of speech. */
export const SPEECH_PREFIX_MS = 100;

export function setupMessage(s: LiveSetup): Record<string, unknown> {
  return {
    setup: {
      model: `models/${s.model}`,
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: s.voiceName } } } },
      systemInstruction: { parts: [{ text: s.systemText }] },
      tools: s.tools.length > 0 ? [{ functionDeclarations: s.tools }] : [],
      realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: END_OF_SPEECH_MS, prefixPaddingMs: SPEECH_PREFIX_MS } },
      ...(s.transcripts ? { inputAudioTranscription: {}, outputAudioTranscription: {} } : {}),
    },
  };
}

/** What the real client needs from a WebSocket (Node's built-in one; tests pass a fake). */
export interface WsLike {
  readyState: number;
  bufferedAmount: number;
  send(data: string): void;
  close(code?: number): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
}
export type WsFactory = (url: string, headers: Record<string, string>) => WsLike;

const OPEN = 1;

async function textOf(data: unknown): Promise<string | null> {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
  if (typeof Blob !== 'undefined' && data instanceof Blob) return Buffer.from(await data.arrayBuffer()).toString('utf8');
  return null;
}

export function liveClient(factory: WsFactory, apiKey: string, setupTimeoutMs = 10_000): LiveClient {
  return {
    open: aiChannel((setup, h, signal) => {
      return new Promise<LiveSession>((resolve, reject) => {
        let ready = false;
        let closed = false;
        const ws = factory(LIVE_URL, { 'x-goog-api-key': apiKey });
        const closeOnce = (reason: 'upstream_closed' | 'upstream_goaway' | 'upstream_error'): void => {
          if (closed) return;
          closed = true;
          clearTimeout(timer);
          try {
            ws.close(1000);
          } catch {
            /* already closed */
          }
          if (ready) h.onClosed(reason);
          else reject(new Error('live_setup_failed'));
        };
        const timer = setTimeout(() => closeOnce('upstream_error'), setupTimeoutMs);
        signal.addEventListener('abort', () => closeOnce('upstream_closed'), { once: true });
        const session: LiveSession = {
          sendAudio(pcm) {
            if (!closed && ws.readyState === OPEN) ws.send(JSON.stringify({ realtimeInput: { audio: { data: pcm.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } }));
          },
          sendAudioEnd() {
            if (!closed && ws.readyState === OPEN) ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
          },
          sendToolResponses(responses) {
            if (!closed && ws.readyState === OPEN) ws.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
          },
          buffered: () => ws.bufferedAmount,
          close: () => closeOnce('upstream_closed'),
        };
        ws.onopen = () => ws.send(JSON.stringify(setupMessage(setup)));
        ws.onerror = () => closeOnce('upstream_error');
        ws.onclose = () => closeOnce('upstream_closed');
        // One queue, in arrival order (security review 2026-11-21): a Blob message is read asynchronously,
        // so handling each on its own promise could play audio chunks out of order.
        let queue: Promise<void> = Promise.resolve();
        ws.onmessage = aiChannel((ev) => {
          queue = queue.then(() => textOf(ev.data)).catch(() => null).then((raw) => {
            if (raw === null || closed) return;
            let m: Record<string, any>;
            try {
              m = JSON.parse(raw) as Record<string, any>;
            } catch {
              return;
            }
            if (m.setupComplete && !ready) {
              ready = true;
              clearTimeout(timer);
              resolve(session);
            }
            if (!ready) return;
            if (m.usageMetadata && typeof m.usageMetadata === 'object') h.onUsage(parseUsage(m.usageMetadata));
            if (Array.isArray(m.toolCall?.functionCalls)) {
              const calls: LiveToolCall[] = m.toolCall.functionCalls
                .filter((c: any) => typeof c?.id === 'string' && typeof c?.name === 'string')
                .map((c: any) => ({ id: c.id, name: c.name, args: c.args && typeof c.args === 'object' ? c.args : {} }));
              if (calls.length > 0) h.onToolCalls(calls);
            }
            if (Array.isArray(m.toolCallCancellation?.ids)) h.onToolCancel(m.toolCallCancellation.ids.filter((x: unknown) => typeof x === 'string'));
            const sc = m.serverContent;
            if (sc && typeof sc === 'object') {
              if (sc.interrupted) h.onInterrupted();
              for (const p of Array.isArray(sc.modelTurn?.parts) ? sc.modelTurn.parts : []) {
                if (typeof p?.inlineData?.data === 'string') h.onAudio(Buffer.from(p.inlineData.data, 'base64'));
              }
              if (sc.turnComplete) h.onTurnComplete();
            }
            if (m.goAway) closeOnce('upstream_goaway');
          }).catch(() => {}); // a throwing handler must not stop the queue
        });
      });
    }),
  };
}

/** The real client (Node's built-in WebSocket). The key is passed explicitly, never read here. */
export function realLiveClient(apiKey: string): LiveClient {
  return liveClient((url, headers) => new WebSocket(url, { headers } as unknown as string[]) as unknown as WsLike, apiKey);
}

// ---- fake (VOICE_CHAT=fake and tests): no network, no cost -------------------------------------------

export interface FakeScriptStep {
  /** Run when the bridge has sent this many mic bytes in total (0 = right after setup). */
  afterMicBytes?: number;
  audio?: number; // ms of 24 kHz tone
  toolCall?: { name: string; args: Record<string, unknown> };
  interrupted?: boolean;
  usage?: LiveUsage;
  turnComplete?: boolean;
  drop?: boolean;
}

/**
 * A scripted Gemini: by default, once ~1 s of mic audio arrived, it asks for one tool if `tool` is set,
 * then speaks 600 ms of tone, reports usage and completes the turn. Tests pass their own script.
 */
export function fakeLiveClient(opts: { script?: FakeScriptStep[]; failSetup?: boolean; tool?: { name: string; args: Record<string, unknown> } } = {}): LiveClient & { opened: LiveSetup[]; mic: number; toolAnswers: unknown[] } {
  const state = { opened: [] as LiveSetup[], mic: 0, toolAnswers: [] as unknown[] };
  const script: FakeScriptStep[] = opts.script ?? [
    ...(opts.tool ? [{ afterMicBytes: 32_000, toolCall: opts.tool }] : []),
    { afterMicBytes: 32_000, audio: 600, usage: { textIn: 1200, audioIn: 30, textOut: 20, audioOut: 15 }, turnComplete: true },
  ];
  const tone = (ms: number): Buffer => {
    const len = Math.round((24_000 * ms) / 1000);
    const b = Buffer.alloc(len * 2);
    for (let i = 0; i < len; i++) b.writeInt16LE(Math.round(4000 * Math.sin((2 * Math.PI * 440 * i) / 24_000)), i * 2);
    return b;
  };
  return Object.assign(state, {
    async open(setup: LiveSetup, h: LiveHandlers, signal: AbortSignal): Promise<LiveSession> {
      if (opts.failSetup) throw new Error('live_setup_failed');
      state.opened.push(setup);
      let closed = false;
      let next = 0;
      let callNo = 0;
      const run = (): void => {
        while (!closed && next < script.length && (script[next]!.afterMicBytes ?? 0) <= state.mic) {
          const s = script[next++]!;
          if (s.toolCall) h.onToolCalls([{ id: `call-${++callNo}`, ...s.toolCall }]);
          if (s.interrupted) h.onInterrupted();
          if (s.audio) h.onAudio(tone(s.audio));
          if (s.usage) h.onUsage(s.usage);
          if (s.turnComplete) h.onTurnComplete();
          if (s.drop) {
            closed = true;
            h.onClosed('upstream_closed');
          }
        }
      };
      signal.addEventListener('abort', () => (closed = true), { once: true });
      queueMicrotask(run);
      return {
        sendAudio(pcm) {
          if (closed) return;
          state.mic += pcm.length;
          run();
        },
        sendAudioEnd() {},
        sendToolResponses(r) {
          state.toolAnswers.push(...r);
        },
        buffered: () => 0,
        close() {
          closed = true;
        },
      };
    },
  });
}
