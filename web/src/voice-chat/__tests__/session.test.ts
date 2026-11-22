// One conversation (plan §3.1, §3.7) with a fake socket, mic and playback: the order of the steps, the mic
// frames on the wire, barge-in, the countdown, every way out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FRAME_BYTES, MAX_BUFFERED } from '../protocol';
import { StartRefused, VoiceChatSession, type SessionDeps, type View } from '../session';
import { endReasonMessage, MIC_MISSING, MIC_REFUSED, startErrorMessage } from '../strings';
import { fakeMic, fakePlayback, FakeSocket, micRefused, type FakeMic, type FakePlayback } from './fakes';

const ANSWER = { sessionId: '00000000-0000-4000-8000-000000000001', ticket: 'T1', maxSeconds: 300 };

function setup(over: Partial<SessionDeps> = {}) {
  const mic: FakeMic = fakeMic();
  const playback: FakePlayback = fakePlayback();
  const views: View[] = [];
  const start = vi.fn(() => Promise.resolve(ANSWER));
  const stopClips = vi.fn();
  const finished = vi.fn();
  const deps: SessionDeps = {
    openPlayback: () => playback,
    openMic: () => Promise.resolve(mic),
    start,
    openSocket: () => new FakeSocket('ws://test/v1/voice-chat/ws'),
    stopClips,
    ...over,
  };
  const s = new VoiceChatSession(deps, (v) => views.push(v), finished);
  const last = () => views[views.length - 1]!;
  return { s, mic, playback, views, last, start, stopClips, finished };
}

/** Up to the `ready` message. */
async function live(over: Partial<SessionDeps> = {}) {
  const t = setup(over);
  await t.s.begin();
  const ws = FakeSocket.last();
  ws.open();
  ws.text({ type: 'ready', maxSeconds: 300 });
  return { ...t, ws };
}

beforeEach(() => FakeSocket.reset());
afterEach(() => vi.useRealTimers());

describe('VoiceChatSession', () => {
  it('mic refused: the plain sentence, /start is never called, no socket', async () => {
    const t = setup({ openMic: micRefused });
    await t.s.begin();
    expect(t.last()).toEqual({ phase: 'idle', secondsLeft: null, weak: false, message: MIC_REFUSED });
    expect(t.start).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(t.playback.closed).toBe(true);
    expect(t.finished).toHaveBeenCalledOnce();
  });

  it('no mic on the device: its own sentence', async () => {
    const t = setup({ openMic: () => Promise.reject(Object.assign(new Error('x'), { name: 'NotFoundError' })) });
    await t.s.begin();
    expect(t.last().message).toBe(MIC_MISSING);
  });

  it.each(['voice_chat_off', 'voice_minutes_reached', 'ai_budget_exceeded', 'voice_chat_busy', 'forbidden_role', 'account_read_only', 'account_blocked', 'network'])(
    'start refused (%s): its sentence, mic stopped, no socket',
    async (code) => {
      const t = setup({ start: () => Promise.reject(new StartRefused(code)) });
      await t.s.begin();
      expect(t.last().phase).toBe('idle');
      expect(t.last().message).toBe(startErrorMessage(code));
      expect(t.mic.stopped).toBe(true);
      expect(FakeSocket.instances).toHaveLength(0);
    },
  );

  it('stops an offline clip, then goes connecting -> listening on ready; the ticket is the first message', async () => {
    const t = setup();
    const p = t.s.begin();
    expect(t.stopClips).toHaveBeenCalledOnce();
    expect(t.last().phase).toBe('connecting');
    await p;
    const ws = FakeSocket.last();
    expect(ws.binaryType).toBe('arraybuffer');
    expect(ws.sent).toHaveLength(0);
    ws.open();
    expect(ws.texts()).toEqual([{ type: 'start', ticket: 'T1' }]);
    expect(t.last().phase).toBe('connecting');
    ws.text({ type: 'ready', maxSeconds: 300 });
    expect(t.last().phase).toBe('listening');
  });

  it('no mic frame goes out before ready; after it, 40 ms frames of 1280 bytes', async () => {
    const t = setup();
    await t.s.begin();
    const ws = FakeSocket.last();
    ws.open();
    t.mic.feed(640 * 3);
    expect(ws.binaries()).toHaveLength(0);
    ws.text({ type: 'ready', maxSeconds: 300 });
    t.mic.feed(640 * 2 + 100);
    expect(ws.binaries()).toHaveLength(2);
    expect(ws.binaries().every((b) => b.byteLength === FRAME_BYTES)).toBe(true);
    expect(new DataView(ws.binaries()[0]!).getInt16(0, true)).toBe(Math.round(0.1 * 0x7fff));
  });

  it('socket backed up (> 64 KB): mic frames dropped and "connexion faible", back once it drains', async () => {
    const { ws, mic, last } = await live();
    ws.bufferedAmount = MAX_BUFFERED + 1;
    mic.feed(640 * 3);
    expect(ws.binaries()).toHaveLength(0);
    expect(last().weak).toBe(true);
    ws.bufferedAmount = 0;
    mic.feed(640);
    expect(ws.binaries()).toHaveLength(1);
    expect(last().weak).toBe(false);
  });

  it('server audio is played and shows "Mosaid IA parle"; interrupted empties the playback at once', async () => {
    const { ws, playback, last } = await live();
    ws.audio(2400);
    ws.audio(2400);
    expect(playback.queued).toBe(4800);
    expect(last().phase).toBe('speaking');
    ws.text({ type: 'interrupted' });
    // synchronous: emptied in the same tick as the message, well under 100 ms
    expect(playback.clears).toBe(1);
    expect(playback.queued).toBe(0);
    expect(last().phase).toBe('listening');
  });

  it('thinking shows "Mosaid IA cherche…"; turn_complete goes back to listening once the queued audio has played', async () => {
    vi.useFakeTimers();
    const { ws, last } = await live();
    ws.text({ type: 'thinking' });
    expect(last().phase).toBe('thinking');
    ws.audio(12_000); // 0.5 s at 24 kHz
    expect(last().phase).toBe('speaking');
    ws.text({ type: 'turn_complete' });
    expect(last().phase).toBe('speaking');
    vi.advanceTimersByTime(600);
    expect(last().phase).toBe('listening');
  });

  it('ending { secondsLeft } starts a countdown that ticks every second', async () => {
    vi.useFakeTimers();
    const { ws, last } = await live();
    expect(last().secondsLeft).toBeNull();
    ws.text({ type: 'ending', secondsLeft: 20 });
    expect(last().secondsLeft).toBe(20);
    vi.advanceTimersByTime(3000);
    expect(last().secondsLeft).toBe(17);
    vi.advanceTimersByTime(30_000);
    expect(last().secondsLeft).toBe(0);
  });

  it.each(['cap', 'idle', 'browser_closed', 'upstream_closed', 'upstream_goaway', 'upstream_error', 'setup_failed', 'session_invalid', 'shutdown', 'protocol', 'slow_network'])(
    'end { reason: %s }: its sentence, mic stopped, playback and socket closed',
    async (reason) => {
      const { ws, mic, playback, last, finished } = await live();
      ws.text({ type: 'end', reason });
      expect(last()).toEqual({ phase: 'idle', secondsLeft: null, weak: false, message: endReasonMessage(reason) });
      expect(mic.stopped).toBe(true);
      expect(playback.closed).toBe(true);
      expect(ws.closed).toBe(1000);
      expect(finished).toHaveBeenCalledOnce();
    },
  );

  it('tap on stop: sends stop, mic off at once, ends quietly on the server end (or after a short wait)', async () => {
    vi.useFakeTimers();
    const a = await live();
    a.s.stop();
    expect(a.ws.texts()).toContainEqual({ type: 'stop' });
    expect(a.mic.stopped).toBe(true);
    expect(a.last().phase).toBe('ending');
    a.ws.text({ type: 'end', reason: 'user_stop' });
    expect(a.last()).toEqual({ phase: 'idle', secondsLeft: null, weak: false, message: null });

    FakeSocket.reset();
    const b = await live();
    b.s.stop();
    vi.advanceTimersByTime(2000);
    expect(b.last().phase).toBe('idle');
    expect(b.last().message).toBeNull();
    expect(b.ws.closed).toBe(1000);
  });

  it('the socket drops without an end: "connexion coupée", once', async () => {
    const { ws, last, finished } = await live();
    ws.drop();
    expect(last().message).toBe(endReasonMessage('connection_lost'));
    ws.drop();
    expect(finished).toHaveBeenCalledOnce();
  });

  it('stop while the browser asks for the mic: the mic is released and /start is not called', async () => {
    let give: (m: FakeMic) => void = () => {};
    const mic = fakeMic();
    const t = setup({ openMic: () => new Promise((r) => (give = r)) });
    const p = t.s.begin();
    t.s.stop();
    give(mic);
    await p;
    expect(mic.stopped).toBe(true);
    expect(t.start).not.toHaveBeenCalled();
    expect(t.last().phase).toBe('idle');
  });
});
