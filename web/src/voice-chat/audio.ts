// The browser parts of a conversation (plan §3.1): mic capture, playback, the socket and POST /start.
// Not unit-tested (jsdom has no audio): session.ts drives them through the SessionDeps interfaces, and
// the tests give it fakes.
import '../i18n/ns/accueil';
import { z } from '@erp/contract';
import type { ApiClient } from '../api/client';
import { ApiFailure } from '../api/errors';
import { apiBase, type Transport } from '../api/transport';
import micWorkletUrl from './mic-worklet.js?url';
import playbackWorkletUrl from './playback-worklet.js?url';
import { MIC_RATE, PLAY_RATE, START_PATH, wsUrl } from './protocol';
import { StartRefused, type Mic, type Playback, type SessionDeps, type SocketLike, type StartAnswer } from './session';

const StartBody = z.object({ sessionId: z.string().min(1), ticket: z.string().min(1), maxSeconds: z.number().int().positive() });

/**
 * POST /v1/voice-chat/start through the session's client (cookie + X-Mosaid-Web; no_session and the plan
 * refusals reach the shell as for any call). The raw code is read from the answer here: the voice codes
 * may not be in the contract list this build knows.
 */
export async function requestStart(client: ApiClient, transport: Transport): Promise<StartAnswer> {
  let raw: string | undefined;
  try {
    return await client.route(async () => {
      const a = await transport.post(START_PATH, {});
      const b = a.body;
      if (a.status >= 400 && typeof b === 'object' && b !== null && typeof (b as { code?: unknown }).code === 'string') raw = (b as { code: string }).code;
      return a;
    }, StartBody);
  } catch (e) {
    throw new StartRefused(raw ?? (e instanceof ApiFailure ? e.code : 'network'));
  }
}

type Ctor = typeof AudioContext;

function contextCtor(): Ctor {
  const w = window as unknown as { AudioContext?: Ctor; webkitAudioContext?: Ctor };
  const C = w.AudioContext ?? w.webkitAudioContext;
  if (!C) throw Object.assign(new Error('no audio'), { name: 'SetupError' });
  return C;
}

/** A context at `rate` if the browser allows it, else at its own rate (the caller resamples). */
function makeContext(rate: number): AudioContext {
  const C = contextCtor();
  try {
    return new C({ sampleRate: rate });
  } catch {
    return new C();
  }
}

const setupError = () => Object.assign(new Error('audio setup'), { name: 'SetupError' });

/** Playback, created on the tap (before any await) so the browser lets it sound. */
export function openPlayback(): Playback {
  const ctx = makeContext(PLAY_RATE);
  let node: AudioWorkletNode | null = null;
  let closed = false;
  const pending: Float32Array[] = [];
  void ctx.resume().catch(() => {});
  ctx.audioWorklet
    .addModule(playbackWorkletUrl)
    .then(() => {
      if (closed) return;
      node = new AudioWorkletNode(ctx, 'mosaid-playback', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
      node.connect(ctx.destination);
      for (const p of pending) node.port.postMessage(p, [p.buffer]);
      pending.length = 0;
    })
    .catch(() => {});
  return {
    rate: ctx.sampleRate,
    push(s) {
      if (closed) return;
      if (node) node.port.postMessage(s, [s.buffer]);
      else pending.push(s);
    },
    clear() {
      pending.length = 0;
      node?.port.postMessage('clear');
    },
    close() {
      if (closed) return;
      closed = true;
      pending.length = 0;
      try {
        node?.disconnect();
      } catch {
        /* gone */
      }
      void ctx.close().catch(() => {});
    },
  };
}

async function wireMic(ctx: AudioContext, stream: MediaStream): Promise<{ node: AudioWorkletNode; source: MediaStreamAudioSourceNode }> {
  // Firefox refuses a 16 kHz context fed by a 48 kHz mic: that throws here and the caller retries at the native rate
  const source = ctx.createMediaStreamSource(stream);
  await ctx.audioWorklet.addModule(micWorkletUrl);
  const node = new AudioWorkletNode(ctx, 'mosaid-mic', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  const mute = ctx.createGain();
  mute.gain.value = 0; // pulled by the graph, never heard
  source.connect(node);
  node.connect(mute);
  mute.connect(ctx.destination);
  void ctx.resume().catch(() => {});
  return { node, source };
}

/** The mic: rejects with the browser's DOMException when refused (NotAllowedError, NotFoundError). */
export async function openMic(): Promise<Mic> {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md?.getUserMedia) throw Object.assign(new Error('no mic'), { name: 'NotFoundError' });
  const stream = await md.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const stopTracks = () => stream.getTracks().forEach((t) => t.stop());
  let ctx: AudioContext | null = null;
  let wired: { node: AudioWorkletNode; source: MediaStreamAudioSourceNode } | null = null;
  for (const rate of [MIC_RATE, 0]) {
    try {
      ctx = rate ? makeContext(rate) : new (contextCtor())();
      wired = await wireMic(ctx, stream);
      break;
    } catch {
      void ctx?.close().catch(() => {});
      ctx = null;
    }
  }
  if (!ctx || !wired) {
    stopTracks();
    throw setupError();
  }
  const c = ctx;
  const { node, source } = wired;
  let stopped = false;
  return {
    rate: c.sampleRate,
    start(onSamples) {
      node.port.onmessage = (e: MessageEvent) => {
        if (!stopped && e.data instanceof Float32Array) onSamples(e.data);
      };
    },
    stop() {
      if (stopped) return;
      stopped = true;
      node.port.onmessage = null;
      try {
        source.disconnect();
        node.disconnect();
      } catch {
        /* gone */
      }
      stopTracks();
      void c.close().catch(() => {});
    },
  };
}

export function openSocket(): SocketLike {
  return new WebSocket(wsUrl(apiBase(), window.location));
}

/** The real deps; `audio` replaces the mic / playback (tests). */
export function browserDeps(client: ApiClient, transport: Transport, audio: Partial<Pick<SessionDeps, 'openMic' | 'openPlayback' | 'stopClips'>> = {}): SessionDeps {
  return {
    openPlayback: audio.openPlayback ?? openPlayback,
    openMic: audio.openMic ?? openMic,
    start: () => requestStart(client, transport),
    openSocket,
    ...(audio.stopClips ? { stopClips: audio.stopClips } : {}),
  };
}
