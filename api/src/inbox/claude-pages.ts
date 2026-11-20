// The Claude provider of the inbox reader (PageModelClient, model-reader.ts). COSTS MONEY on every
// call: never built in tests (they pass a fake `messages`) and not wired in main.ts yet.
// Fixed: host https://api.anthropic.com (ANTHROPIC_BASE_URL can never send the key elsewhere), model
// claude-opus-5-5 (S0 gate test; no fallback: a model the database has no price for could not be
// counted), no tool, no SDK retry (a retried call could be billed twice and counted once), structured
// JSON output. Same billed-but-cut rule as ai/anthropic.ts.
import Anthropic from '@anthropic-ai/sdk';
import { ModelCallError, NO_USAGE } from '../ai/client.js';
import type { PageModelAnswer, PageModelClient, PageModelRequest } from './model-reader.js';

export type MessagesApi = Pick<Anthropic, 'messages'>;

export const CLAUDE_READER_MODEL = 'claude-opus-5-5';
const API_BASE_URL = 'https://api.anthropic.com';
/** The reader's abort signal bounds the call; the SDK timeout is only a backstop. */
const SDK_TIMEOUT_MS = 600_000;

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export function buildPagesRequest(req: PageModelRequest): Anthropic.MessageStreamParams {
  const content: Anthropic.ContentBlockParam[] = req.pages.map((p, i): Anthropic.ContentBlockParam => {
    if (p.mime === 'application/pdf') {
      return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: p.bytes.toString('base64') }, title: `page ${i + 1}` };
    }
    if (!IMAGE_TYPES.has(p.mime)) throw new ModelCallError('model_error', NO_USAGE);
    return { type: 'image', source: { type: 'base64', media_type: p.mime as 'image/jpeg' | 'image/png' | 'image/webp', data: p.bytes.toString('base64') } };
  });
  content.push({ type: 'text', text: req.prompt });
  return {
    model: CLAUDE_READER_MODEL,
    max_tokens: req.maxOutputTokens,
    output_config: { effort: 'high', format: { type: 'json_schema', schema: req.schema } },
    messages: [{ role: 'user', content }],
  };
}

const STOP: Record<string, PageModelAnswer['stopReason']> = { end_turn: 'end', max_tokens: 'max_tokens', refusal: 'refusal' };

export function claudePageClient(api: MessagesApi): PageModelClient {
  return {
    provider: 'claude',
    model: CLAUDE_READER_MODEL,
    async complete(req: PageModelRequest, signal: AbortSignal): Promise<PageModelAnswer> {
      const params = buildPagesRequest(req);
      let message: Anthropic.Message;
      // Set once the answer has started (message_start): from then on the call is billed.
      let started: Anthropic.Usage | null = null;
      try {
        const stream = api.messages.stream(params, { signal, timeout: SDK_TIMEOUT_MS, maxRetries: 0 });
        stream.on('streamEvent', (_event, snapshot) => {
          started = snapshot.usage;
        });
        message = await stream.finalMessage();
      } catch (e) {
        if (started) {
          // Billed but cut: input as reported, output at the cap (never under-counted).
          const u: Anthropic.Usage = started;
          throw new ModelCallError(signal.aborted ? 'model_timeout' : 'model_error', {
            inputTokens: u.input_tokens,
            outputTokens: req.maxOutputTokens,
            cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
            cacheReadTokens: u.cache_read_input_tokens ?? 0,
          });
        }
        // Not started: a timeout is estimated by the reader; an API error before the answer is not billed.
        // The SDK's error text is never passed on (it could quote the request).
        if (signal.aborted || e instanceof Anthropic.APIUserAbortError || e instanceof Anthropic.APIConnectionTimeoutError) {
          throw new ModelCallError('model_timeout', NO_USAGE);
        }
        throw new ModelCallError('model_error', NO_USAGE);
      }
      const u = message.usage;
      return {
        text: message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''),
        stopReason: STOP[message.stop_reason ?? ''] ?? 'other',
        model: message.model,
        usage: {
          inputTokens: u.input_tokens,
          outputTokens: u.output_tokens,
          cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
          cacheReadTokens: u.cache_read_input_tokens ?? 0,
        },
      };
    },
  };
}

/** The real client from a key (passed explicitly: no other credential on the machine is used). */
export function realClaudePageClient(apiKey: string): PageModelClient {
  return claudePageClient(new Anthropic({ apiKey, baseURL: API_BASE_URL }));
}
