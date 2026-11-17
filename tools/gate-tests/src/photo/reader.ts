import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { CatalogItem, MaterialLine } from './types.js';

export type ReadResult =
  | { ok: true; lines: MaterialLine[]; inputTokens: number; outputTokens: number }
  | { ok: false; reason: 'refusal' | 'parse_failed' | 'api_error'; detail: string };

/** What the model must answer: catalog item codes only, never free-text names. */
const ReadSchema = z.object({
  lines: z.array(
    z.object({
      item_code: z.string(),
      quantity: z.number(),
      unit: z.string(),
    }),
  ),
});

type MediaType = 'image/jpeg' | 'image/png' | 'image/webp';

const MEDIA_TYPES: Record<string, MediaType> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/** Instructions sent with each photo. Lists the whole catalog so answers use item codes. */
export function buildPrompt(catalog: CatalogItem[]): string {
  const rows = catalog.map((c) => `- ${c.code} | ${c.name_fr} | unit: ${c.unit}`).join('\n');
  return [
    'This photo was taken in a workshop. List the materials you can see and how many of each.',
    '',
    'Use only the item codes from this catalog (code | French name | unit):',
    rows,
    '',
    'Rules:',
    '- Answer with item_code values from the catalog above, never a free-text name.',
    "- Give the quantity in the catalog item's unit, and put that unit in the unit field.",
    '- If the same item appears in several places, give one line with the total.',
    '- Do not list materials that are not in the catalog.',
    '- If you cannot see an item clearly, leave it out.',
    '- If you see no catalog materials, return an empty list.',
  ].join('\n');
}

/**
 * Ask Claude what catalog materials and quantities it sees in one photo.
 * Never throws: every failure becomes `{ ok: false, ... }` so a run can continue.
 * No server-side model fallbacks are set, so every answer comes from `model`.
 */
export async function readPhoto(
  client: Anthropic,
  model: string,
  imagePath: string,
  catalog: CatalogItem[],
): Promise<ReadResult> {
  const ext = extname(imagePath).toLowerCase();
  const mediaType = MEDIA_TYPES[ext];
  if (mediaType === undefined) {
    return {
      ok: false,
      reason: 'api_error',
      detail: `unsupported file type "${ext || '(none)'}" for ${imagePath}; use .jpg, .jpeg, .png or .webp`,
    };
  }

  let data: string;
  try {
    data = (await readFile(imagePath)).toString('base64');
  } catch (error) {
    return { ok: false, reason: 'api_error', detail: `cannot read ${imagePath}: ${describe(error)}` };
  }

  try {
    const message = await client.messages.parse({
      model,
      max_tokens: 16000,
      output_config: { format: zodOutputFormat(ReadSchema), effort: 'high' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
            { type: 'text', text: buildPrompt(catalog) },
          ],
        },
      ],
    });

    // Check the stop reason first: a refusal may still carry partial output.
    if (message.stop_reason === 'refusal') {
      return { ok: false, reason: 'refusal', detail: 'model refused to answer' };
    }
    if (message.parsed_output === null) {
      return {
        ok: false,
        reason: 'parse_failed',
        detail: `no structured output (stop_reason: ${String(message.stop_reason)})`,
      };
    }
    return {
      ok: true,
      lines: message.parsed_output.lines,
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
    };
  } catch (error) {
    // APIError covers HTTP errors, rate limits and connection failures.
    if (error instanceof Anthropic.APIError) {
      return { ok: false, reason: 'api_error', detail: describe(error) };
    }
    // The SDK throws a plain AnthropicError when the structured output fails JSON/schema parsing.
    if (error instanceof Anthropic.AnthropicError) {
      return { ok: false, reason: 'parse_failed', detail: describe(error) };
    }
    return { ok: false, reason: 'api_error', detail: describe(error) };
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
