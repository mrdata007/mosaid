import {
  AgentPreview, AgentRecordRef, AgentRunStateSchema, AgentToken, TEXT_CHAT_MAX_MESSAGE, TextChatPage, z,
} from '@erp/contract';
import { ApiFailure, failureFromAnswer } from '../api/errors';
import { apiBase } from '../api/transport';
import { isStandalone } from '../pwa/platform';
import type { AssistantPage } from './page-context';

const request = z.strictObject({
  agentVersion: z.literal(1), messageId: z.uuid(), message: z.string().trim().min(1).max(TEXT_CHAT_MAX_MESSAGE),
  language: z.enum(['fr', 'ar']), page: TextChatPage.optional(),
});
const thread = { threadId: z.uuid(), state: AgentRunStateSchema };
const eventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('status'), ...thread }),
  z.strictObject({ kind: z.literal('proposal'), id: z.uuid(), preview: AgentPreview }),
  z.strictObject({
    kind: z.literal('citation'), tool: AgentToken.nullable(), recordRefs: z.array(AgentRecordRef).max(50),
    // Replay only carries references. Never render arbitrary server row contents as instructions or links.
    rows: z.array(z.object({
      handoff: z.enum(['approval', 'invoice_post']).optional(),
      totalCentimes: z.int().nonnegative().nullable().optional(),
      vatCentimes: z.int().nonnegative().nullable().optional(),
      arithmetic: z.object({ status: z.enum(['valid', 'incomplete', 'mismatch']) }).optional(),
    })).optional(),
  }),
  z.strictObject({ kind: z.literal('result'), ...thread, code: AgentToken.optional(), replay: z.boolean().optional() }),
]);

export type AgentEvent = z.output<typeof eventSchema>;

function badAnswer(): never { throw new ApiFailure(200, 'bad_answer'); }

function parseFrame(frame: string): AgentEvent | undefined {
  let kind = '';
  const data: string[] = [];
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith('event:')) kind = line.slice(6).trim();
    if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  if (!data.length && !kind) return; // SSE comments and heartbeats
  let raw: unknown;
  try { raw = JSON.parse(data.join('\n')); } catch { return badAnswer(); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || 'kind' in raw) return badAnswer();
  const event = eventSchema.safeParse({ kind, ...raw });
  if (!event.success) return badAnswer();
  const value = event.data;
  if (value.kind === 'result' && !value.code && !value.replay) return badAnswer();
  if (value.kind === 'proposal' && value.preview.records.some(r => !r.route.startsWith('/a/'))) return badAnswer();
  return value;
}

// POST streams cannot use EventSource. The browser supplies the httpOnly cookie.
// Never retry a partial turn here. A retry must reuse its original messageId.
export async function streamAgent(
  input: { messageId: string; message: string; language: 'fr' | 'ar'; page?: AssistantPage },
  signal: AbortSignal,
  onEvent: (event: AgentEvent) => void,
): Promise<void> {
  const { messageId, message, language, page } = input;
  const body = request.safeParse({
    agentVersion: 1, messageId, message, language,
    ...(page && { page: { app: page.app, action: page.action, recordId: page.recordId } }),
  });
  if (!body.success) throw new ApiFailure(0, 'invalid_input');
  const controller = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const cancel = () => {
    controller.abort();
    void reader?.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 75_000); // server turn budget is 60 seconds
  try {
    signal.throwIfAborted();
    const res = await fetch(apiBase() + '/v1/agent/message', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
      headers: {
        Accept: 'text/event-stream', 'Content-Type': 'application/json', 'X-Mosaid-Web': '1',
        ...(isStandalone() && { 'X-Mosaid-Display': 'standalone' }),
      },
      body: JSON.stringify(body.data),
    });
    if (!res.ok) {
      const failure = failureFromAnswer(res.status, await res.json().catch(() => null));
      throw new ApiFailure(failure.status, failure.code);
    }
    if (!res.body || res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'text/event-stream') badAnswer();
    reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '';
    let bytes = 0;
    let threadId: string | undefined;
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new ApiFailure(0, 'network', undefined, 'interrupted');
      bytes += value.byteLength;
      if (bytes > 1024 * 1024) badAnswer();
      try { buffer += decoder.decode(value, { stream: true }); } catch { badAnswer(); }
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop()!;
      for (const frame of frames) {
        controller.signal.throwIfAborted();
        const event = parseFrame(frame);
        if (!event) continue;
        if ('threadId' in event) {
          if (threadId && threadId !== event.threadId) badAnswer();
          threadId = event.threadId;
        }
        onEvent(event);
        if (event.kind === 'result') return;
      }
    }
  } catch (error) {
    if (signal.aborted) throw new ApiFailure(0, 'network', undefined, 'cancelled');
    if (controller.signal.aborted) throw new ApiFailure(0, 'network', undefined, 'timeout');
    if (error instanceof ApiFailure) throw error;
    throw new ApiFailure(0, 'network', undefined, 'interrupted');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    void reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}
