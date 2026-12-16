import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamAgent, type AgentEvent } from '../AgentStream';

const threadId = '47f0d947-9ba5-4ed1-8a96-9bf06aef837c';
const id = '7538a132-38c4-4ecc-9995-4d1a6ed26cee';
const input = { messageId: '76064f21-97be-4711-93c4-1e801861990b', message: 'Crée un devis', language: 'fr' as const };
const preview = {
  title: 'مسودة عرض السعر', summary: ['أحمد'], diff: [], amounts: [{ label: 'TTC', centimes: 1200, currency: 'EUR' }],
  records: [{ type: 'quote', id: null, change: 'create', label: 'Devis', route: '/a/ventes/devis' }],
  reversible: true, needsPin: false,
};
const frame = (event: string, data: unknown) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
const status = frame('status', { threadId, state: 'planning' });
const result = frame('result', { threadId, state: 'awaiting_approval', code: 'approval_required' });
const headers = { 'Content-Type': 'text/event-stream; charset=utf-8' };
const signal = () => new AbortController().signal;

function reply(response: Response) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('streamAgent', () => {
  it('opts in with cookie headers and reads Arabic text and CRLF frames across arbitrary byte boundaries', async () => {
    const citation = { tool: 'erp.inspect_invoice', recordRefs: [{ type: 'invoice', id }], rows: [{ handoff: 'approval' }] };
    const text = ': keepalive\n\n' + status + frame('citation', citation) + frame('proposal', { id, preview }) + result;
    const bytes = new TextEncoder().encode(text.replaceAll('\n', '\r\n'));
    const fetch = reply(new Response(new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    }), { headers }));
    const page = { app: 'ventes', action: 'devis', recordId: id };
    const events: AgentEvent[] = [];
    const privatePage = { ...page, title: 'private page title' };
    await streamAgent({ ...input, page: privatePage }, signal(), e => events.push(e));
    expect(fetch).toHaveBeenCalledOnce();
    const [url, options] = fetch.mock.calls[0]!;
    expect(url).toBe('/v1/agent/message');
    expect(options).toMatchObject({
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'X-Mosaid-Web': '1', 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    });
    expect(JSON.parse(String(options?.body))).toEqual({ ...input, agentVersion: 1, page });
    expect(events).toEqual([
      { kind: 'status', threadId, state: 'planning' }, { kind: 'citation', ...citation },
      { kind: 'proposal', id, preview }, { kind: 'result', threadId, state: 'awaiting_approval', code: 'approval_required' },
    ]);
  });

  it('accepts replay without a live status, row data or result code', async () => {
    const citation = { tool: 'erp.resolve_customer', recordRefs: [{ type: 'customer', id }] };
    reply(new Response(frame('citation', citation) + frame('result', { threadId, state: 'done', replay: true }), { headers }));
    const events: AgentEvent[] = [];
    await streamAgent(input, signal(), event => events.push(event));
    expect(events).toEqual([{ kind: 'citation', ...citation }, { kind: 'result', threadId, state: 'done', replay: true }]);
  });

  it.each([
    'event: status\ndata: not-json\n\n',
    frame('status', { threadId, state: 'unknown' }),
    frame('proposal', { id, preview: { ...preview, needsPin: 'false' } }),
    frame('proposal', { id, preview: { ...preview, records: [{ ...preview.records[0], route: '//other.example' }] } }),
    frame('result', { threadId, state: 'done', code: 'ok', kind: 'status' }),
  ])('rejects malformed or unsafe events without emitting them (%#)', async text => {
    reply(new Response(text + result, { headers }));
    const emit = vi.fn();
    await expect(streamAgent(input, signal(), emit)).rejects.toMatchObject({ code: 'bad_answer' });
    expect(emit).not.toHaveBeenCalled();
  });

  it('rejects a different thread mid-turn', async () => {
    reply(new Response(status + frame('result', { threadId: id, state: 'done', code: 'read_complete' }), { headers }));
    await expect(streamAgent(input, signal(), vi.fn())).rejects.toMatchObject({ code: 'bad_answer' });
  });

  it('reports a truncated stream without retrying or accepting an unterminated result', async () => {
    const fetch = reply(new Response(status + result.trimEnd(), { headers }));
    const emit = vi.fn();
    await expect(streamAgent(input, signal(), emit)).rejects.toMatchObject({ code: 'network', detail: 'interrupted' });
    expect(emit).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('cancels the reader immediately on user cancellation', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    reply(new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode(status)); },
      cancel,
    }), { headers }));
    await expect(streamAgent(input, controller.signal, () => controller.abort()))
      .rejects.toMatchObject({ code: 'network', detail: 'cancelled' });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('surfaces only a known HTTP code, never server text or private details', async () => {
    reply(Response.json({ code: 'ai_disabled', detail: 'secret', requestId: 'secret' }, { status: 409 }));
    await expect(streamAgent(input, signal(), vi.fn()))
      .rejects.toMatchObject({ status: 409, code: 'ai_disabled', detail: undefined, requestId: undefined });
  });

  it('stops a stalled stream after the server turn window and releases the connection', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    reply(new Response(new ReadableStream({ cancel }), { headers }));
    const assertion = expect(streamAgent(input, signal(), vi.fn()))
      .rejects.toMatchObject({ code: 'network', detail: 'timeout' });
    await vi.advanceTimersByTimeAsync(75_000);
    await assertion;
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('refuses a JSON success body from an incompatible server', async () => {
    reply(Response.json({ threadId, state: 'done' }));
    await expect(streamAgent(input, signal(), vi.fn())).rejects.toMatchObject({ code: 'bad_answer' });
  });

  it('validates caller input before sending', async () => {
    const fetch = reply(new Response(result, { headers }));
    await expect(streamAgent({ ...input, messageId: 'bad' }, signal(), vi.fn())).rejects.toMatchObject({ code: 'invalid_input' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
