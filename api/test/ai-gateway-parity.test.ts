// B1 parity proof: the text chat's request to Gemini through the inference gateway is byte-identical to
// the one the text chat client sent before the gateway existed.
//
// ai-gateway-parity.golden.json was produced by the PRE-GATEWAY client (origin/main 449c62061,
// text-chat/client.ts geminiTextChatClient) with a capturing fetch, and committed before client.ts changed.
// For each scenario it holds the input, Google's scripted reply, the exact request (URL, method, headers
// with the key replaced by <KEY>, body string) and the parsed answer. This test replays every scenario
// through today's client and requires the same bytes and the same answer. No network, no key, no cost.
//
// 2026-12-18 (Mosaid IA on gemini-helium): the only edit to the fixture is the model name, in each scenario's input
// and in the request URL path (gemini-4-hydrogen -> gemini-helium). Headers and body bytes are unchanged: the model
// name is not in the body.
// 2026-12-18 (bigger answer budgets, Ali): the only other edit is generationConfig.maxOutputTokens 1024 -> 2048 in the
// four request bodies (the Basic / unknown-plan cap, routes.ts THINKING_OUTPUT_CAP.low). Every other byte is unchanged.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { geminiTextChatClient, realGeminiTextChatClient, type TextChatFetch, type TextChatModelAnswer, type TextChatModelRequest } from '../src/text-chat/client.js';

const KEY = 'AIzaGOLDEN-not-a-real-key-000';

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}
type Scenario =
  | { name: string; input: TextChatModelRequest; reply: unknown; request: Captured; answer: TextChatModelAnswer }
  | { name: string; error: string };

const golden = JSON.parse(readFileSync(new URL('./ai-gateway-parity.golden.json', import.meta.url), 'utf8')) as Scenario[];
const scenarios = golden.filter((s): s is Extract<Scenario, { input: unknown }> => 'input' in s);
const errors = golden.filter((s): s is Extract<Scenario, { error: string }> => 'error' in s);

function capture(reply: unknown): { fetchFn: TextChatFetch; seen: () => Captured | null } {
  let seen: Captured | null = null;
  const fetchFn: TextChatFetch = async (url, init) => {
    const headers = { ...init.headers };
    headers['x-goog-api-key'] = headers['x-goog-api-key'] === KEY ? '<KEY>' : 'WRONG';
    seen = { url, method: init.method, headers, body: init.body };
    return { ok: true, status: 200, json: async () => reply };
  };
  return { fetchFn, seen: () => seen };
}

describe('text chat through the gateway: same request bytes and same answer as before (golden fixture)', () => {
  it('the fixture covers tools, history, a thought signature, tool results, Arabic, a blocked prompt and both error codes', () => {
    expect(scenarios.map((s) => s.name)).toEqual(['first_round_tools_history', 'second_round_signature_and_results', 'arabic_no_tools', 'empty_candidates']);
    expect(errors.map((s) => [s.name, s.error])).toEqual([
      ['error_http_500', 'text_chat_upstream'],
      ['error_aborted', 'text_chat_timeout'],
    ]);
    expect(scenarios[1]!.request.body).toContain('"thoughtSignature":"c2lnLUE="');
  });

  it.each(scenarios.map((s) => [s.name, s] as const))('%s: identical URL, method, headers and body bytes; identical parsed answer', async (_name, s) => {
    const { fetchFn, seen } = capture(s.reply);
    const answer = await geminiTextChatClient(fetchFn, KEY).complete(s.input, new AbortController().signal);
    const req = seen();
    expect(req).not.toBeNull();
    expect(req!.url).toBe(s.request.url);
    expect(req!.method).toBe(s.request.method);
    // Same header names, same order, same values (the key compared, then masked).
    expect(Object.entries(req!.headers)).toEqual(Object.entries(s.request.headers));
    // Byte-level: the body string itself, not its parsed value.
    expect(req!.body).toBe(s.request.body);
    expect(answer).toEqual(s.answer);
  });

  it('maps errors to the same two codes as before', async () => {
    const input = scenarios.find((s) => s.name === 'arabic_no_tools')!.input;
    const http500: TextChatFetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    await expect(geminiTextChatClient(http500, KEY).complete(input, new AbortController().signal)).rejects.toThrow(errors[0]!.error);
    const ac = new AbortController();
    const aborted: TextChatFetch = async () => {
      ac.abort();
      throw new Error('aborted');
    };
    await expect(geminiTextChatClient(aborted, KEY).complete(input, ac.signal)).rejects.toThrow(errors[1]!.error);
  });

  describe('the real client (global fetch)', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('hands global fetch the same URL and the same init (no added option), with no AI_ROUTES / AI_ENDPOINTS', async () => {
      const s = scenarios[1]!;
      const calls: [string, Record<string, unknown>][] = [];
      vi.stubGlobal('fetch', async (url: string, init: Record<string, unknown>) => {
        calls.push([url, init]);
        return { ok: true, status: 200, json: async () => s.reply };
      });
      const answer = await realGeminiTextChatClient(KEY).complete(s.input, new AbortController().signal);
      expect(calls).toHaveLength(1);
      const [url, init] = calls[0]!;
      expect(url).toBe(s.request.url);
      expect(Object.keys(init)).toEqual(['method', 'headers', 'body', 'signal']);
      expect(init.body).toBe(s.request.body);
      expect(answer).toEqual(s.answer);
    });
  });
});
