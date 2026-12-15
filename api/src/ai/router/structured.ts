// Structured output through the gateway: the answer must match a zod schema.
//
//   1. The request asks for JSON-schema constrained output (the zod schema as JSON schema): Gemini's
//      responseJsonSchema, Chat Completions' response_format, Claude's structured output.
//   2. The answer is ALWAYS re-validated with zod, whatever the provider promised. The only clean-up is
//      stripping one surrounding code fence: no hunting for JSON inside free text.
//   3. Invalid -> at most ONE repair call on the same target, carrying the validation errors (paths and
//      messages, sent to the model only: never logged).
//   4. Still invalid -> the route's fallback once (when its data terms allow it), then invalid_model_output.
//
// The router does the calling (router.ts settle); this file builds the schema, the check and the repair.
import { z } from '@erp/contract';
import { aiChannel } from '../channel.js';
import { RouterError, type CompleteOptions, type ModelRouter, type RoutedAnswer } from './router.js';
import type { ChatAnswer, ChatRequest, WorkflowName } from './types.js';

/** At most this many validation errors go back to the model. */
const MAX_REPAIR_ERRORS = 10;

/** The JSON schema the provider is asked to follow (no $schema key: some providers refuse it). */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }) as Record<string, unknown>;
  void _drop;
  return rest;
}

/** The answer text without one surrounding ``` / ```json fence. Nothing else is removed. */
export function stripCodeFence(text: string): string {
  const m = /^\s*```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*```\s*$/.exec(text);
  return m ? m[1]! : text;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; errors: string[] };

/** Parses and validates one answer text. Errors carry paths and zod messages, never the answer's values. */
export function parseStructured<T>(schema: z.ZodType<T>, text: string): Parsed<T> {
  let json: unknown;
  try {
    json = JSON.parse(stripCodeFence(text));
  } catch {
    return { ok: false, errors: ['(racine) : la réponse n’est pas un JSON valide'] };
  }
  const r = schema.safeParse(json);
  if (r.success) return { ok: true, value: r.data };
  return {
    ok: false,
    errors: r.error.issues.slice(0, MAX_REPAIR_ERRORS).map((i) => `${i.path.length > 0 ? i.path.map(String).join('.') : '(racine)'} : ${i.message}`),
  };
}

/** The repair request: the conversation, the invalid answer, then the errors and the instruction to answer again. */
export function repairRequest(req: ChatRequest, answer: ChatAnswer, errors: string[]): ChatRequest {
  return {
    ...req,
    messages: [
      ...req.messages,
      { role: 'model', parts: [{ kind: 'text', text: answer.text }] },
      {
        role: 'user',
        parts: [
          {
            kind: 'text',
            text: `Ta réponse ne respecte pas le schéma JSON demandé. Erreurs :\n${errors.map((e) => `- ${e}`).join('\n')}\nRéponds de nouveau avec uniquement le JSON corrigé, sans texte autour.`,
          },
        ],
      },
    ],
  };
}

export interface StructuredAnswer<T> {
  value: T;
  answer: RoutedAnswer;
}

/**
 * One structured call: JSON-schema constrained where the adapter supports it, zod-validated always, one
 * repair at most, the fallback after that, else RouterError('invalid_model_output') carrying what was spent.
 */
export async function completeStructured<T>(
  router: ModelRouter,
  workflow: WorkflowName,
  req: ChatRequest,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  opts: Omit<CompleteOptions, 'validate' | 'repair'>,
): Promise<StructuredAnswer<T>> {
  const asked: ChatRequest = { ...req, jsonSchema: jsonSchemaOf(schema) };
  const check = (a: ChatAnswer): string[] | null => {
    const p = parseStructured(schema, a.text);
    return p.ok ? null : p.errors;
  };
  // On the AI channel like every model entry point (the router wraps itself too).
  const answer = await aiChannel(() => router.complete(workflow, asked, signal, { ...opts, validate: check, repair: repairRequest }))();
  const parsed = parseStructured(schema, answer.text);
  // The router only returns a validated answer; parsed again here to hand back the typed value.
  if (!parsed.ok) throw new RouterError('invalid_model_output', answer.totalUsage);
  return { value: parsed.value, answer };
}
