import { expect, it, vi } from 'vitest';
import { GOOGLE_GENERATE_BASE } from '../../src/ai/router/adapters/google.js';
import { budgeted } from './budget.js';

it('rejects other models, excessive payloads and a 151st physical call even after transport failures', async () => {
  const url = GOOGLE_GENERATE_BASE + 'gemini-4-hydrogen:generateContent';
  const input = { method: 'POST' as const, signal: new AbortController().signal, headers: {}, body: JSON.stringify({
    generationConfig: { maxOutputTokens: 2048 }, contents: [{ parts: [{ text: 'synthetic' }] }],
  }) };
  const reserve = vi.fn();
  const send = vi.fn(async () => { throw new Error('offline'); });
  const call = budgeted(send, reserve);
  await expect(call(url + 'other', input)).rejects.toThrow('evaluation_limit');
  await expect(call(url, { ...input, body: 'a'.repeat(16385) })).rejects.toThrow('evaluation_limit');
  await expect(call(url, { ...input, body: input.body.replace('2048', '2049') })).rejects.toThrow('evaluation_input');
  for (let i = 0; i < 150; i++) await expect(call(url, input)).rejects.toThrow('offline');
  await expect(call(url, input)).rejects.toThrow('evaluation_limit');
  expect(reserve).toHaveBeenCalledTimes(150);
  expect(send).toHaveBeenCalledTimes(150);
});
