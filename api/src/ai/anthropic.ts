// The real model client (Claude, @anthropic-ai/sdk). COSTS MONEY on every call: built only in main.ts
// when ANTHROPIC_API_KEY is set, never in tests (tests give a fake `messages`). A call only happens
// when a company's switch (marches_lecture / marches_avis) is on with a priced model, inside its budget.
//
// The request is fixed: system text, then the sector pack (cached: same for every company), then in
// the user turn the PDFs, this company's part and the instruction. No tool, no web access, no
// fallback to another model (a model the database has no price for could not be counted).
import Anthropic from '@anthropic-ai/sdk';
import { aiChannel } from './channel.js';
import { MODEL_DOCUMENT_MIMES, ModelCallError, NO_USAGE, type ModelAnswer, type ModelClient, type ModelRequest } from './client.js';

/** The part of the SDK client used here (tests pass a fake). */
export type MessagesApi = Pick<Anthropic, 'messages'>;

/** The abort signal from routes.ts (300 s) bounds the whole call; the SDK timeout (time to headers,
 * gaps between chunks) is only a backstop. */
const SDK_TIMEOUT_MS = 600_000;
/** Fixed host: ANTHROPIC_BASE_URL in the environment can never send the key elsewhere. */
const API_BASE_URL = 'https://api.anthropic.com';

export function buildRequest(req: ModelRequest): Anthropic.MessageStreamParams {
  const system: Anthropic.TextBlockParam[] = [{ type: 'text', text: req.system }];
  if (req.cacheable !== '') system.push({ type: 'text', text: req.cacheable, cache_control: { type: 'ephemeral' } });
  const content: Anthropic.ContentBlockParam[] = req.documents.flatMap((d): Anthropic.ContentBlockParam[] =>
    d.mime === 'application/pdf'
      ? [{ type: 'document', source: { type: 'base64', media_type: d.mime, data: d.data.toString('base64') }, title: d.title || 'document' }]
      : [
          { type: 'text', text: `Document : ${d.title || 'document'}` },
          { type: 'image', source: { type: 'base64', media_type: d.mime, data: d.data.toString('base64') } },
        ],
  );
  if (req.perCall !== '') content.push({ type: 'text', text: req.perCall });
  content.push({ type: 'text', text: req.instruction });
  return {
    model: req.model,
    max_tokens: req.maxOutputTokens,
    output_config: req.jsonSchema ? { effort: 'medium', format: { type: 'json_schema', schema: req.jsonSchema } } : { effort: 'medium' },
    system,
    messages: [{ role: 'user', content }],
  };
}

export function anthropicModelClient(api: MessagesApi): ModelClient {
  return {
    complete: aiChannel(async (req: ModelRequest, signal: AbortSignal): Promise<ModelAnswer> => {
      // Only the document types the interface allows (a caller outside TypeScript's checks): refused
      // before any call, so nothing is billed.
      if (req.documents.some((d) => !MODEL_DOCUMENT_MIMES.includes(d.mime))) throw new ModelCallError('model_error', NO_USAGE);
      let message: Anthropic.Message;
      // Set once the provider has started the answer (message_start): from then on the call is billed.
      let started: Anthropic.Usage | null = null;
      try {
        // No SDK retry: a retried call could be billed twice and counted once.
        const stream = api.messages.stream(buildRequest(req), { signal, timeout: SDK_TIMEOUT_MS, maxRetries: 0 });
        stream.on('streamEvent', (_event, snapshot) => {
          started = snapshot.usage;
        });
        message = await stream.finalMessage();
      } catch (e) {
        if (started) {
          // Billed but cut: input tokens as reported, output at the cap (never under-counted).
          const u: Anthropic.Usage = started;
          throw new ModelCallError(signal.aborted ? 'model_timeout' : 'model_error', {
            inputTokens: u.input_tokens,
            outputTokens: req.maxOutputTokens,
            cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
            cacheReadTokens: u.cache_read_input_tokens ?? 0,
          });
        }
        // Not started: a timeout is counted at an estimate by routes.ts; an API error before the
        // answer started is not billed.
        if (signal.aborted || e instanceof Anthropic.APIUserAbortError || e instanceof Anthropic.APIConnectionTimeoutError) {
          throw new ModelCallError('model_timeout', NO_USAGE);
        }
        throw new ModelCallError('model_error', NO_USAGE);
      }
      const text = message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      const u = message.usage;
      return {
        text,
        stopReason: message.stop_reason ?? 'unknown',
        model: message.model,
        usage: {
          inputTokens: u.input_tokens,
          outputTokens: u.output_tokens,
          cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
          cacheReadTokens: u.cache_read_input_tokens ?? 0,
        },
      };
    }),
  };
}

/** The real client from a key. The key is passed explicitly so no other credential on the machine is used. */
export function realModelClient(apiKey: string): ModelClient {
  return anthropicModelClient(new Anthropic({ apiKey, baseURL: API_BASE_URL }));
}
