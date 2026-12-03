// Plan §3.1 wire format: server text messages, the socket address, mic framing (16 kHz Int16 LE, 640 samples
// = 1280 bytes), downsampling when the context is not at 16 kHz, server audio decoding.
import { describe, expect, it } from 'vitest';
import { FRAME_BYTES, FRAME_SAMPLES, MicFramer, parseServerText, pcm16ToFloat, resampleLinear, startMessage, STOP_MESSAGE, toInt16, wsUrl } from '../protocol';
import { endReasonMessage, startErrorMessage } from '../strings';

function frames(rate: number, samples: Float32Array): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  const f = new MicFramer(rate, (b) => out.push(b));
  f.push(samples);
  return out;
}

describe('voice-chat protocol', () => {
  it('parses the server control messages, ignores the rest', () => {
    expect(parseServerText('{"type":"ready","maxSeconds":300}')).toEqual({ type: 'ready', maxSeconds: 300 });
    expect(parseServerText('{"type":"thinking"}')).toEqual({ type: 'thinking' });
    expect(parseServerText('{"type":"interrupted"}')).toEqual({ type: 'interrupted' });
    expect(parseServerText('{"type":"turn_complete"}')).toEqual({ type: 'turn_complete' });
    expect(parseServerText('{"type":"ending","secondsLeft":20}')).toEqual({ type: 'ending', secondsLeft: 20 });
    expect(parseServerText('{"type":"end","reason":"cap"}')).toEqual({ type: 'end', reason: 'cap' });
    expect(parseServerText('{"type":"end"}')).toEqual({ type: 'end', reason: 'unknown' });
    expect(parseServerText('{"type":"ending","secondsLeft":-1}')).toBeNull();
    expect(parseServerText('{"type":"other"}')).toBeNull();
    expect(parseServerText('not json')).toBeNull();
    expect(parseServerText('null')).toBeNull();
  });

  it('client messages: ticket in the first text frame (never in the URL), stop', () => {
    expect(JSON.parse(startMessage('abc'))).toEqual({ type: 'start', ticket: 'abc' });
    expect(JSON.parse(STOP_MESSAGE)).toEqual({ type: 'stop' });
  });

  it('socket address: the API origin with ws / wss, path /v1/voice-chat/ws', () => {
    expect(wsUrl('', { protocol: 'https:', host: 'app.mosaid.ma' })).toBe('wss://app.mosaid.ma/v1/voice-chat/ws');
    expect(wsUrl('', { protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/v1/voice-chat/ws');
    expect(wsUrl('https://api.mosaid.ma', { protocol: 'capacitor:', host: 'localhost' })).toBe('wss://api.mosaid.ma/v1/voice-chat/ws');
    expect(wsUrl('http://127.0.0.1:8080/', { protocol: 'http:', host: 'x' })).toBe('ws://127.0.0.1:8080/v1/voice-chat/ws');
  });

  it('Float32 -> Int16: clamped, full scale both ways', () => {
    expect(toInt16(0)).toBe(0);
    expect(toInt16(1)).toBe(32767);
    expect(toInt16(-1)).toBe(-32768);
    expect(toInt16(2)).toBe(32767);
    expect(toInt16(-3)).toBe(-32768);
    expect(toInt16(Number.NaN)).toBe(0);
  });

  it('at 16 kHz: 640 samples make one frame of 1280 bytes, Int16 little-endian, nothing before', () => {
    const s = new Float32Array(FRAME_SAMPLES + 10);
    s[0] = 0.5;
    s[1] = -1;
    s[639] = 1;
    expect(frames(16_000, s.subarray(0, 639))).toHaveLength(0);
    const out = frames(16_000, s);
    expect(out).toHaveLength(1);
    expect(out[0]!.byteLength).toBe(FRAME_BYTES);
    const v = new DataView(out[0]!);
    expect(v.getInt16(0, true)).toBe(toInt16(0.5));
    expect(v.getInt16(2, true)).toBe(-32768);
    expect(v.getInt16(639 * 2, true)).toBe(32767);
    // bytes really little-endian: 0.5 -> 16384 = 0x4000 -> 00 40
    expect([...new Uint8Array(out[0]!, 0, 2)]).toEqual([0x00, 0x40]);
  });

  it('frames keep coming across pushes (40 ms each)', () => {
    const out: ArrayBuffer[] = [];
    const f = new MicFramer(16_000, (b) => out.push(b));
    for (let i = 0; i < 25; i++) f.push(new Float32Array(128)); // 3200 samples = 5 frames
    expect(out).toHaveLength(5);
  });

  it('at 48 kHz: averages 3 samples per output sample (1920 in -> one frame)', () => {
    const s = new Float32Array(1920);
    for (let i = 0; i < s.length; i++) s[i] = i % 3 === 0 ? 0.3 : 0; // each group of 3 averages to 0.1
    const out = frames(48_000, s);
    expect(out).toHaveLength(1);
    const v = new DataView(out[0]!);
    expect(v.getInt16(0, true)).toBe(toInt16(0.1));
    expect(v.getInt16(1278, true)).toBe(toInt16(0.1));
  });

  it('at 44.1 kHz: one frame per 1764 samples (non-integer ratio)', () => {
    const out = frames(44_100, new Float32Array(1764 * 10 + 4).fill(0.25));
    expect(out).toHaveLength(10);
    expect(new DataView(out[9]!).getInt16(100, true)).toBe(toInt16(0.25));
  });

  it('server audio: Int16 LE -> Float32; an odd byte is ignored', () => {
    const b = new ArrayBuffer(5);
    const v = new DataView(b);
    v.setInt16(0, 32767, true);
    v.setInt16(2, -32768, true);
    const f = pcm16ToFloat(b);
    expect(f).toHaveLength(2);
    expect(f[0]).toBeCloseTo(1);
    expect(f[1]).toBeCloseTo(-1);
  });

  it('resampling: same rate untouched; 24 -> 48 kHz doubles the length', () => {
    const s = new Float32Array([0, 1, 0, -1]);
    expect(resampleLinear(s, 24_000, 24_000)).toBe(s);
    const up = resampleLinear(s, 24_000, 48_000);
    expect(up).toHaveLength(8);
    expect(up[1]).toBeCloseTo(0.5);
  });

  it('every start refusal and end reason has a plain French sentence', () => {
    expect(startErrorMessage('ai_budget_exceeded')).toBe('Budget IA du mois atteint.');
    // 1131: the AI data wall says where the owner accepts
    expect(startErrorMessage('ai_data_not_accepted')).toBe('IA coupée : le propriétaire doit accepter le document « Données et IA » dans Paramètres › Documents acceptés.');
    expect(startErrorMessage('voice_minutes_reached')).toBe('Les minutes de conversation du mois (ou du jour) sont épuisées.');
    for (const code of ['voice_chat_off', 'voice_chat_busy', 'forbidden_role', 'account_read_only', 'account_blocked']) {
      expect(startErrorMessage(code)).not.toBe(startErrorMessage('something_else'));
    }
    expect(startErrorMessage('constructor')).toBe('Mosaid IA ne peut pas parler pour le moment. Réessayez.');
    expect(endReasonMessage('user_stop')).toBeNull();
    for (const r of ['cap', 'idle', 'browser_closed', 'upstream_closed', 'upstream_goaway', 'upstream_error', 'setup_failed', 'session_invalid', 'shutdown', 'protocol', 'slow_network', 'voice_chat_off', 'forbidden_role']) {
      expect(endReasonMessage(r)).toMatch(/\S/);
    }
    expect(endReasonMessage('upstream_goaway')).toBe('Mosaid IA ne peut pas parler pour le moment. Réessayez.');
    expect(endReasonMessage('toString')).toBe('Mosaid IA ne peut pas parler pour le moment. Réessayez.');
  });
});
