// Voice chat bridge (plan 2026-11-21-voice-chat-gemini-live.md §3.1, §3.7, §5 "Bridge"). FAKE Gemini and
// FAKE browser socket: no network, no key, no cost. Checks: setup and audio pass through untouched;
// tool calls answered and cancellations honoured; every end path books the cost exactly once; usage is
// summed per generation step; no usage -> an estimate, not zero; limits on what the browser may send;
// the cap timer warns then ends; the real client puts the key in a header only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAiChannel } from '../src/ai/channel.js';
import { LIMITS, VoiceBridge, type BrowserLink, type EndReason, type FinishInfo } from '../src/voice-chat/bridge.js';
import { END_OF_SPEECH_MS, fakeLiveClient, liveClient, LIVE_URL, parseUsage, setupMessage, type LiveSetup, type WsLike } from '../src/voice-chat/live.js';

const SETUP: LiveSetup = { model: 'gemini-3.8-live', voiceName: 'Orus', systemText: 'Tu es Mosaid IA.', tools: [{ name: 'caisses', description: 'Caisses', parameters: { type: 'object', properties: {} } }] };

function browser(): BrowserLink & { audio: Buffer[]; json: Record<string, unknown>[]; closed: [number, string] | null; queued: number } {
  const b = {
    audio: [] as Buffer[],
    json: [] as Record<string, unknown>[],
    closed: null as [number, string] | null,
    queued: 0,
    sendAudio(p: Buffer) {
      b.audio.push(p);
    },
    sendJson(m: Record<string, unknown>) {
      b.json.push(m);
    },
    buffered: () => b.queued,
    close(code: number, reason: string) {
      b.closed = [code, reason];
    },
  };
  return b;
}

const speech = (ms: number): Buffer => {
  const b = Buffer.alloc(Math.round(16 * ms) * 2);
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(i % 2 ? 3000 : -3000, i * 2);
  return b;
};

function make(live = fakeLiveClient(), maxSeconds = 300, runTool: ReturnType<typeof vi.fn<(c: { name: string; args: Record<string, unknown> }) => Promise<Record<string, unknown>>>> = vi.fn(async (_c: { name: string; args: Record<string, unknown> }) => ({ total_dh: 18450 }) as Record<string, unknown>)) {
  const b = browser();
  const finishes: FinishInfo[] = [];
  const bridge = new VoiceBridge(b, { live, setup: SETUP, runTool, finish: async (f) => void finishes.push(f), maxSeconds });
  return { b, bridge, finishes, live, runTool };
}

/** Feed `ms` of speech in 100 ms frames, advancing the fake clock so the rate limit holds. */
async function talk(bridge: VoiceBridge, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 100) {
    bridge.micFrame(speech(100));
    await vi.advanceTimersByTimeAsync(100);
  }
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('voice chat bridge', () => {
  it('opens Google with the setup, passes mic audio and answer audio through, books once', async () => {
    const { b, bridge, finishes, live } = make();
    expect(await bridge.start()).toBe(true);
    expect(live.opened[0]).toEqual(SETUP);
    expect(b.json[0]).toEqual({ type: 'ready', maxSeconds: 300 });
    await talk(bridge, 1100);
    expect(live.mic).toBe(1100 * 32);
    expect(b.audio.length).toBe(1);
    expect(b.audio[0]!.length).toBe(Math.round(24 * 600) * 2);
    expect(b.json.map((m) => m.type)).toContain('turn_complete');
    bridge.control(JSON.stringify({ type: 'stop' }));
    await vi.advanceTimersByTimeAsync(0);
    bridge.browserClosed();
    await bridge.end('cap');
    expect(finishes).toHaveLength(1);
    expect(finishes[0]).toMatchObject({ reason: 'user_stop', reported: true, usage: { textIn: 1200, audioIn: 30, textOut: 20, audioOut: 15 } });
    expect(b.closed).toEqual([1000, 'user_stop']);
  });

  it('answers a tool call with the read tool result, tells the browser the assistant is looking', async () => {
    const live = fakeLiveClient({ tool: { name: 'caisses', args: { q: 'x' } } });
    const { b, bridge, runTool } = make(live);
    await bridge.start();
    await talk(bridge, 1100);
    expect(runTool).toHaveBeenCalledTimes(1);
    expect(runTool.mock.calls[0]![0]).toMatchObject({ name: 'caisses', args: { q: 'x' } });
    expect(live.toolAnswers).toEqual([{ id: 'call-1', name: 'caisses', response: { result: { total_dh: 18450 } } }]);
    expect(b.json.map((m) => m.type)).toContain('thinking');
  });

  it('a cancelled tool call gets no answer', async () => {
    let cancel: (ids: string[]) => void = () => {};
    const live = fakeLiveClient({ tool: { name: 'caisses', args: {} } });
    const open = live.open.bind(live);
    live.open = async (s, h, sig) => {
      cancel = h.onToolCancel;
      return open(s, h, sig);
    };
    const slow = vi.fn(async (_c: { name: string; args: Record<string, unknown> }): Promise<Record<string, unknown>> => {
      cancel(['call-1']);
      return { ok: 1 };
    });
    const { bridge } = make(live, 300, slow);
    await bridge.start();
    await talk(bridge, 1100);
    expect(slow).toHaveBeenCalled();
    expect(live.toolAnswers).toEqual([]);
  });

  it('stops answering after the per-conversation tool limit', async () => {
    const script = Array.from({ length: LIMITS.toolCallsPerConversation + 1 }, () => ({ afterMicBytes: 3200, toolCall: { name: 'caisses', args: {} } }));
    const live = fakeLiveClient({ script });
    const { bridge, runTool } = make(live);
    await bridge.start();
    await talk(bridge, 100);
    await vi.advanceTimersByTimeAsync(0);
    expect(runTool).toHaveBeenCalledTimes(LIMITS.toolCallsPerConversation);
    expect(live.toolAnswers).toHaveLength(LIMITS.toolCallsPerConversation + 1);
    expect(live.toolAnswers.filter((a) => JSON.stringify(a).includes('erreur'))).toHaveLength(1);
  });

  it('sums usage over generation steps', async () => {
    const live = fakeLiveClient({
      script: [
        { usage: { textIn: 1000, audioIn: 100, textOut: 10, audioOut: 0 } },
        { usage: { textIn: 1100, audioIn: 100, textOut: 5, audioOut: 80 }, turnComplete: true },
      ],
    });
    const { bridge, finishes } = make(live);
    await bridge.start();
    await vi.advanceTimersByTimeAsync(0);
    await bridge.end('user_stop');
    expect(finishes[0]!.usage).toEqual({ textIn: 2100, audioIn: 200, textOut: 15, audioOut: 80 });
  });

  it('no usage reported -> an estimate, never zero', async () => {
    const live = fakeLiveClient({ script: [{ afterMicBytes: 32_000, audio: 1000 }, { afterMicBytes: 64_000, drop: true }] });
    const { bridge, finishes } = make(live);
    await bridge.start();
    await talk(bridge, 2100);
    expect(finishes).toHaveLength(1);
    const f = finishes[0]!;
    expect(f.reason).toBe('upstream_closed');
    expect(f.reported).toBe(false);
    expect(f.usage.audioIn).toBeGreaterThanOrEqual(50); // 2 s x 25
    expect(f.usage.audioOut).toBe(25); // 1 s x 25
    expect(f.usage.textIn).toBeGreaterThan(0);
  });

  it('Google refuses the setup: ended, nothing estimated (nothing was billed)', async () => {
    const { b, bridge, finishes } = make(fakeLiveClient({ failSetup: true }));
    expect(await bridge.start()).toBe(false);
    expect(finishes).toEqual([{ seconds: 0, usage: { textIn: 0, audioIn: 0, textOut: 0, audioOut: 0 }, reported: false, reason: 'setup_failed', toolCalls: 0 }]);
    expect(b.json.at(-1)).toEqual({ type: 'end', reason: 'setup_failed' });
  });

  it('closes on oversize, odd-sized or too-fast mic frames, and on bad control text', async () => {
    for (const bad of [Buffer.alloc(LIMITS.frameBytes + 2), Buffer.alloc(3), Buffer.alloc(0)]) {
      const { b, bridge, finishes } = make();
      await bridge.start();
      bridge.micFrame(bad);
      await vi.advanceTimersByTimeAsync(0);
      expect(finishes[0]!.reason).toBe('protocol');
      expect(b.closed![0]).toBe(1008);
    }
    const fast = make();
    await fast.bridge.start();
    for (let i = 0; i < 8; i++) fast.bridge.micFrame(Buffer.alloc(8000)); // 64 KB in the same second
    await vi.advanceTimersByTimeAsync(0);
    expect(fast.finishes[0]!.reason).toBe('protocol');
    for (const text of ['not json', 'x'.repeat(LIMITS.textBytes + 1)]) {
      const c = make();
      await c.bridge.start();
      c.bridge.control(text);
      await vi.advanceTimersByTimeAsync(0);
      expect(c.finishes[0]!.reason).toBe('protocol');
    }
  });

  it('warns 20 s before the cap, then ends at the cap with the capped seconds', async () => {
    const live = fakeLiveClient({ script: [] });
    const { b, bridge, finishes } = make(live, 40);
    await bridge.start();
    for (let s = 0; s < 45 && finishes.length === 0; s++) await talk(bridge, 1000);
    const ending = b.json.find((m) => m.type === 'ending');
    expect(ending).toEqual({ type: 'ending', secondsLeft: 20 });
    expect(finishes).toHaveLength(1);
    expect(finishes[0]).toMatchObject({ reason: 'cap', seconds: 40 });
  });

  it('ends after 30 s of silence on both sides', async () => {
    const { bridge, finishes } = make(fakeLiveClient({ script: [] }));
    await bridge.start();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(finishes[0]!.reason).toBe('idle');
  });

  it('a slow browser ends the conversation instead of queueing audio forever', async () => {
    const { b, bridge, finishes } = make();
    await bridge.start();
    b.queued = LIMITS.toBrowserBuffered + 1;
    await talk(bridge, 1100);
    expect(finishes[0]!.reason).toBe('slow_network');
  });
});

describe('live client', () => {
  it('parses usage per modality; thinking is text out', () => {
    expect(
      parseUsage({
        promptTokenCount: 1423,
        responseTokenCount: 73,
        thoughtsTokenCount: 124,
        promptTokensDetails: [{ modality: 'TEXT', tokenCount: 908 }, { modality: 'AUDIO', tokenCount: 269 }],
        responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 73 }],
      }),
    ).toEqual({ textIn: 1154, audioIn: 269, textOut: 124, audioOut: 73 });
    expect(parseUsage({ promptTokenCount: 'x', responseTokenCount: -3 })).toEqual({ textIn: 0, audioIn: 0, textOut: 0, audioOut: 0 });
  });

  it('setup asks for audio only, no transcripts unless asked', () => {
    const m = setupMessage(SETUP) as { setup: Record<string, unknown> };
    expect(m.setup.model).toBe('models/gemini-3.8-live');
    expect(m.setup).not.toHaveProperty('inputAudioTranscription');
    expect(m.setup).not.toHaveProperty('outputAudioTranscription');
    expect(JSON.stringify(m)).toContain('"responseModalities":["AUDIO"]');
    // gate round 3: 600 ms end-of-speech wait (500 ms clipped one Darija question)
    expect(END_OF_SPEECH_MS).toBe(600);
    expect(m.setup.realtimeInputConfig).toEqual({ automaticActivityDetection: { silenceDurationMs: 600, prefixPaddingMs: 100 } });
  });

  it('sends the key only in the header of the fixed host; maps server messages', async () => {
    vi.useRealTimers();
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const sent: string[] = [];
    let ws!: WsLike;
    const factory = (url: string, headers: Record<string, string>): WsLike => {
      seen.push({ url, headers });
      ws = { readyState: 1, bufferedAmount: 0, send: (d: string) => void sent.push(d), close: () => {}, onopen: null, onmessage: null, onerror: null, onclose: null };
      queueMicrotask(() => ws.onopen?.());
      return ws;
    };
    const events: string[] = [];
    const client = liveClient(factory, 'SECRET-KEY');
    const p = client.open(
      SETUP,
      {
        onAudio: (b) => events.push(`audio:${b.length}`),
        onInterrupted: () => events.push('interrupted'),
        onToolCalls: (c) => {
          expect(isAiChannel()).toBe(true);
          events.push(`tool:${c[0]!.name}`);
        },
        onToolCancel: (ids) => events.push(`cancel:${ids.join()}`),
        onUsage: (u) => events.push(`usage:${u.audioOut}`),
        onTurnComplete: () => events.push('turn'),
        onClosed: (r) => events.push(`closed:${r}`),
      },
      new AbortController().signal,
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([{ url: LIVE_URL, headers: { 'x-goog-api-key': 'SECRET-KEY' } }]);
    expect(seen[0]!.url).not.toContain('SECRET');
    expect(JSON.parse(sent[0]!).setup).toMatchObject({
      model: 'models/gemini-3.8-live',
      systemInstruction: { parts: [{ text: SETUP.systemText }] },
    });
    const msg = (o: unknown) => ws.onmessage?.({ data: JSON.stringify(o) });
    expect(isAiChannel()).toBe(false);
    msg({ setupComplete: {} });
    const session = await p;
    msg({ serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(10).toString('base64') } }] } } });
    msg({ toolCall: { functionCalls: [{ id: 'a', name: 'caisses', args: {} }, { name: 'no-id' }] } });
    msg({ toolCallCancellation: { ids: ['a'] } });
    msg({ serverContent: { interrupted: true } });
    msg({ usageMetadata: { responseTokenCount: 5, responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 5 }] } });
    msg({ serverContent: { turnComplete: true } });
    msg({ goAway: { timeLeft: '5s' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual(['audio:10', 'tool:caisses', 'cancel:a', 'interrupted', 'usage:5', 'turn', 'closed:upstream_goaway']);
    session.sendAudio(Buffer.alloc(4));
    expect(sent).toHaveLength(1); // closed: nothing more is sent
    expect(sent.join('')).not.toContain('SECRET');
  });

  it('setup never completes -> rejects, nothing to bill', async () => {
    vi.useRealTimers();
    const factory = (): WsLike => ({ readyState: 1, bufferedAmount: 0, send: () => {}, close: () => {}, onopen: null, onmessage: null, onerror: null, onclose: null });
    await expect(liveClient(factory, 'k', 20).open(SETUP, {} as never, new AbortController().signal)).rejects.toThrow('live_setup_failed');
  });
});

describe('security review fixes (2026-11-21)', () => {
  it('re-checks every 10 s and ends with the reason the check gives; a failing check ends it (fail closed)', async () => {
    for (const [answers, want] of [
      [[null, 'forbidden_role'], 'forbidden_role'],
      [[null, 'voice_chat_off'], 'voice_chat_off'],
      [['throw'], 'session_invalid'],
    ] as const) {
      const b = browser();
      const finishes: FinishInfo[] = [];
      let n = 0;
      const check = vi.fn(async (): Promise<EndReason | null> => {
        const a = answers[Math.min(n++, answers.length - 1)];
        if (a === 'throw') throw new Error('db down');
        return a ?? null;
      });
      const bridge = new VoiceBridge(b, { live: fakeLiveClient({ script: [] }), setup: SETUP, runTool: async () => ({}), finish: async (f) => void finishes.push(f), maxSeconds: 300, check });
      await bridge.start();
      await talk(bridge, 9_000);
      expect(check).not.toHaveBeenCalled(); // not before 10 s
      for (let s = 0; s < 25 && finishes.length === 0; s++) await talk(bridge, 1000);
      expect(finishes).toHaveLength(1);
      expect(finishes[0]!.reason).toBe(want);
      expect(b.json.at(-1)).toEqual({ type: 'end', reason: want });
    }
  });

  it('Google messages are handled in arrival order even when one arrives as a Blob (no audio reordering)', async () => {
    vi.useRealTimers();
    let ws!: WsLike;
    const factory = (): WsLike => {
      ws = { readyState: 1, bufferedAmount: 0, send: () => {}, close: () => {}, onopen: null, onmessage: null, onerror: null, onclose: null };
      queueMicrotask(() => ws.onopen?.());
      return ws;
    };
    const order: number[] = [];
    const p = liveClient(factory, 'k').open(
      SETUP,
      { onAudio: (b) => order.push(b[0]!), onInterrupted() {}, onToolCalls() {}, onToolCancel() {}, onUsage() {}, onTurnComplete() {}, onClosed() {} },
      new AbortController().signal,
    );
    await new Promise((r) => setTimeout(r, 0));
    ws.onmessage?.({ data: JSON.stringify({ setupComplete: {} }) });
    await p;
    const audio = (byte: number) => JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.from([byte, 0]).toString('base64') } }] } } });
    ws.onmessage?.({ data: new Blob([audio(1)]) }); // read asynchronously
    ws.onmessage?.({ data: audio(2) }); // a plain string, ready at once
    ws.onmessage?.({ data: new Blob([audio(3)]) });
    await new Promise((r) => setTimeout(r, 50));
    expect(order).toEqual([1, 2, 3]);
  });
});

describe('re-review fix (2026-11-21): a hung check ends the conversation', () => {
  it('a check that never answers counts as session_invalid after 5 s', async () => {
    const b = browser();
    const finishes: FinishInfo[] = [];
    const check = vi.fn((): Promise<EndReason | null> => new Promise(() => {})); // hangs forever
    const bridge = new VoiceBridge(b, { live: fakeLiveClient({ script: [] }), setup: SETUP, runTool: async () => ({}), finish: async (f) => void finishes.push(f), maxSeconds: 300, check });
    await bridge.start();
    await talk(bridge, 10_000); // the check starts at 10 s
    expect(check).toHaveBeenCalledTimes(1);
    await talk(bridge, 4_000);
    expect(finishes).toHaveLength(0); // still waiting under 5 s
    await talk(bridge, 2_000);
    expect(finishes).toHaveLength(1);
    expect(finishes[0]!.reason).toBe('session_invalid');
    expect(b.json.at(-1)).toEqual({ type: 'end', reason: 'session_invalid' });
  });
});
