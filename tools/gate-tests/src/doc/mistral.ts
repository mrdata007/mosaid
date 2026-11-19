/**
 * G-doc reader for Mistral vision models, over Mistral's official HTTP API with plain fetch (no SDK).
 * Same pages, same prompt and same answer schema as the Claude reader (reader.ts), so scores compare.
 *
 * EU endpoint (api.eu.mistral.ai): processed in EU / EFTA data centers, billed at 1.1x list price.
 * The API key is only ever put in the Authorization header: never logged, never in a result or report.
 */
import { z } from 'zod';
import { MAX_OUTPUT_TOKENS } from './cost.js';
import { DocSchema, PROMPT, type LoadImage, type PageToSend, type ReadResult } from './reader.js';

export const MISTRAL_EU_BASE = 'https://api.eu.mistral.ai';

export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}>;

export interface MistralOptions {
  base?: string;
  /** Waits before retrying 429 / 5xx (nothing is billed for those). Default 2 s, 4 s, 8 s. */
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}

/** JSON schema of DocSchema for response_format json_schema (strict). */
export const DOC_JSON_SCHEMA = (() => {
  const { $schema: _drop, ...schema } = z.toJSONSchema(DocSchema) as Record<string, unknown>;
  return schema;
})();

interface ChatResponse {
  choices?: { finish_reason?: string; message?: { content?: unknown } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** The assistant text: a string, or the text parts of a list of chunks (thinking chunks are skipped). */
function textOf(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = content
      .filter((c): c is { type: string; text: string } => typeof c === 'object' && c !== null && (c as { type?: unknown }).type === 'text')
      .map((c) => c.text);
    return parts.length > 0 ? parts.join('') : null;
  }
  return null;
}

/** One call for one document, all pages as images. Never throws. */
export async function readDocMistral(
  fetchFn: FetchFn,
  apiKey: string,
  model: string,
  pages: PageToSend[],
  loadImage: LoadImage,
  opts: MistralOptions = {},
): Promise<ReadResult> {
  const fail = (reason: 'refusal' | 'parse_failed' | 'api_error' | 'image_error', detail: string, i = 0, o = 0) =>
    ({ ok: false, reason, detail, inputTokens: i, outputTokens: o }) as const;

  let images: { type: 'image_url'; image_url: string }[];
  try {
    images = pages.map((p) => ({
      type: 'image_url' as const,
      image_url: `data:image/jpeg;base64,${loadImage(p.path, p.width, p.height).toString('base64')}`,
    }));
  } catch (error) {
    return fail('image_error', describe(error));
  }

  const body = JSON.stringify({
    model,
    // Greedy decoding: Large 4 refuses temperature 0 unless top_p is 1.
    temperature: 0,
    top_p: 1,
    max_tokens: MAX_OUTPUT_TOKENS,
    response_format: { type: 'json_schema', json_schema: { name: 'doc_answer', schema: DOC_JSON_SCHEMA, strict: true } },
    messages: [{ role: 'user', content: [...images, { type: 'text', text: PROMPT }] }],
  });
  const delays = opts.retryDelaysMs ?? [2_000, 4_000, 8_000];
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  let res: Awaited<ReturnType<FetchFn>>;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetchFn(`${opts.base ?? MISTRAL_EU_BASE}/v1/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body,
      });
    } catch (error) {
      return fail('api_error', describe(error));
    }
    if ((res.status === 429 || res.status >= 500) && attempt < delays.length) {
      await sleep(delays[attempt]!);
      continue;
    }
    break;
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    return fail('api_error', `HTTP ${res.status}: ${text.slice(0, 300)}`);
  }

  let data: ChatResponse;
  try {
    data = (await res.json()) as ChatResponse;
  } catch (error) {
    return fail('api_error', `response is not JSON: ${describe(error)}`);
  }
  const i = data.usage?.prompt_tokens ?? 0;
  const o = data.usage?.completion_tokens ?? 0;
  const choice = data.choices?.[0];
  const text = textOf(choice?.message?.content);
  if (text === null || text.trim() === '') {
    return fail('parse_failed', `no answer text (finish_reason: ${String(choice?.finish_reason)})`, i, o);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fail('parse_failed', `answer is not JSON (finish_reason: ${String(choice?.finish_reason)})`, i, o);
  }
  const parsed = DocSchema.safeParse(json);
  if (!parsed.success) return fail('parse_failed', 'answer does not match the schema', i, o);
  const p = parsed.data;
  return {
    ok: true,
    answer: { doc_type: p.doc_type, doc_number: p.doc_number, date: p.date, supplier_ice: p.supplier_ice, total_ttc: p.total_ttc },
    inputTokens: i,
    outputTokens: o,
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
