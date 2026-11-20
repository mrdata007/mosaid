/**
 * G-doc reader for Google Gemini (Gemini 4 Neon) over Google's official Interactions REST API with plain
 * fetch (no SDK). Same pages, prompt and answer schema as the Claude reader, so scores compare.
 *
 * Endpoint: generativelanguage.googleapis.com (API key). Google documents no EU-only processing for it.
 * Paid tier only (Neon has no free tier): prompts are not used for training; logged for a limited period
 * for abuse checks. `store: false`: the interaction is not kept for later retrieval.
 * The key only goes in the x-goog-api-key header: never logged, never in a result or report.
 */
import { GEMINI_MAX_OUTPUT_TOKENS } from './cost.js';
import { DOC_JSON_SCHEMA, type FetchFn } from './mistral.js';
import { DocSchema, PROMPT, type LoadImage, type PageToSend, type ReadResult } from './reader.js';

export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

export interface GeminiOptions {
  url?: string;
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}

interface InteractionResponse {
  status?: string;
  steps?: { type?: string; content?: { type?: string; text?: string }[] }[];
  usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number };
}

/** The model's text: the text parts of the model_output steps. */
function textOf(r: InteractionResponse): string | null {
  const parts = (r.steps ?? [])
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => s.content ?? [])
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text!);
  return parts.length > 0 ? parts.join('') : null;
}

/** One call for one document, all pages as images. Never throws. Thinking tokens are billed as output. */
export async function readDocGemini(
  fetchFn: FetchFn,
  apiKey: string,
  model: string,
  pages: PageToSend[],
  loadImage: LoadImage,
  opts: GeminiOptions = {},
): Promise<ReadResult> {
  const fail = (reason: 'refusal' | 'parse_failed' | 'api_error' | 'image_error', detail: string, i = 0, o = 0) =>
    ({ ok: false, reason, detail, inputTokens: i, outputTokens: o }) as const;

  let images: { type: 'image'; data: string; mime_type: 'image/jpeg' }[];
  try {
    images = pages.map((p) => ({
      type: 'image' as const,
      data: loadImage(p.path, p.width, p.height).toString('base64'),
      mime_type: 'image/jpeg' as const,
    }));
  } catch (error) {
    return fail('image_error', describe(error));
  }

  const body = JSON.stringify({
    model,
    store: false,
    input: [...images, { type: 'text', text: PROMPT }],
    response_format: { type: 'text', mime_type: 'application/json', schema: DOC_JSON_SCHEMA },
    generation_config: { max_output_tokens: GEMINI_MAX_OUTPUT_TOKENS, thinking_level: 'high', thinking_summaries: 'none' },
  });
  const delays = opts.retryDelaysMs ?? [2_000, 4_000, 8_000];
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  let res: Awaited<ReturnType<FetchFn>>;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetchFn(opts.url ?? GEMINI_URL, {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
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

  let data: InteractionResponse;
  try {
    data = (await res.json()) as InteractionResponse;
  } catch (error) {
    return fail('api_error', `response is not JSON: ${describe(error)}`);
  }
  const i = data.usage?.total_input_tokens ?? 0;
  // Thinking is billed as output: count it with the visible answer.
  const o = (data.usage?.total_output_tokens ?? 0) + (data.usage?.total_thought_tokens ?? 0);
  const text = textOf(data);
  if (text === null || text.trim() === '') return fail('parse_failed', `no answer text (status: ${String(data.status)})`, i, o);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fail('parse_failed', `answer is not JSON (status: ${String(data.status)})`, i, o);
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
