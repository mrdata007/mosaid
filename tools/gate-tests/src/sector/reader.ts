import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { MAX_OUTPUT_TOKENS } from '../doc/cost.js';
import { totalInput, type Usage } from './cost.js';
import type { ReadPrompt } from '../../../../knowledge/src/prompt.js';
import type { DocType } from '../../../../knowledge/src/schema.js';

export type ReadResult =
  | { ok: true; answer: Record<string, string | null>; inputTokens: number; outputTokens: number; usage: Usage }
  | {
      ok: false;
      reason: 'refusal' | 'parse_failed' | 'api_error' | 'image_error';
      detail: string;
      inputTokens: number;
      outputTokens: number;
      usage: Usage;
    };

/** Strict answer: keys are exactly the doc type's field keys, every value a string (as printed) or null. */
export function buildSchema(docType: DocType) {
  return z.object(Object.fromEntries(docType.fields.map((f) => [f.key, z.string().nullable()])));
}

/** JPEG bytes of one page, resized. */
export type LoadPage = () => Buffer;

/**
 * One call for one document: its pages as images + the pack prompt, one strict JSON answer.
 * The `cacheable` part is sent with cache_control ephemeral. Never throws: every failure becomes `{ ok: false }`.
 */
export async function readDoc(client: Anthropic, model: string, docType: DocType, prompt: ReadPrompt, pages: LoadPage[]): Promise<ReadResult> {
  const none: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  const fail = (reason: 'refusal' | 'parse_failed' | 'api_error' | 'image_error', detail: string, usage: Usage = none) =>
    ({ ok: false, reason, detail, inputTokens: totalInput(usage), outputTokens: usage.output, usage }) as const;

  let images: { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } }[];
  try {
    images = pages.map((load) => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: load().toString('base64') },
    }));
  } catch (error) {
    return fail('image_error', describe(error));
  }

  // Order matters for the cache: system + pack text first (cached prefix, same for every document of the type),
  // then this document's pages, then the per-company text. Pages must never sit inside the cached prefix.
  const content: ({ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } } | (typeof images)[number])[] = [
    { type: 'text', text: prompt.cacheable, cache_control: { type: 'ephemeral' } },
    ...images,
  ];
  if (prompt.perCall !== '') content.push({ type: 'text', text: prompt.perCall });

  try {
    const message = await client.messages.parse({
      model,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: prompt.system,
      output_config: { format: zodOutputFormat(buildSchema(docType)), effort: 'high' },
      messages: [{ role: 'user', content }],
    });
    const u = message.usage as { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
    const usage: Usage = { input: u.input_tokens, cacheWrite: u.cache_creation_input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, output: u.output_tokens };
    if (message.stop_reason === 'refusal') return fail('refusal', 'model refused to answer', usage);
    if (message.parsed_output === null) return fail('parse_failed', `no structured output (stop_reason: ${String(message.stop_reason)})`, usage);
    return { ok: true, answer: message.parsed_output as Record<string, string | null>, inputTokens: totalInput(usage), outputTokens: usage.output, usage };
  } catch (error) {
    if (error instanceof Anthropic.APIError) return fail('api_error', describe(error));
    if (error instanceof Anthropic.AnthropicError) return fail('parse_failed', describe(error));
    return fail('api_error', describe(error));
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
