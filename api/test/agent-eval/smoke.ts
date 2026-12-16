import { RouterError, type CallPolicy, type ModelRouter } from '../../src/ai/router/router.js';
import type { ChatAnswer, ChatRequest } from '../../src/ai/router/types.js';

const features = ['tools', 'json', 'image', 'arabic'] as const;
type Feature = typeof features[number];
export type SmokeResult = {
  feature: Feature;
  pass: boolean;
  reason: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  ms: number;
};

// Synthetic 64x64 RGB PNG, all pixels #0000ff. The request never names the colour.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PAQkAAAyEwO9feoshgnABdNvJ8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ2oPcf88OIhvJ6vAAAAAElFTkSuQmCC';
const instructions = {
  tools: 'Call the supplied tool exactly once with the total number of boxes.',
  json: 'Return the total number of boxes as JSON according to the supplied schema.',
  image: 'Reply with just the English name of the colour of the attached picture.',
  arabic: 'Reply in Arabic with just the total as one word, without digits or units.',
};

function request(feature: Feature, maxOutputTokens: number): ChatRequest {
  const schema = { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'], additionalProperties: false };
  const req: ChatRequest = {
    system: instructions[feature], cacheable: '', maxOutputTokens,
    messages: [{ role: 'user', parts: [{ kind: 'text', text: 'في المخزن صندوقان، ثم أضفنا ثلاثة صناديق.' }] }],
  };
  if (feature === 'tools') req.tools = [{ name: 'count_boxes', description: 'Report a synthetic box count.', parameters: schema }];
  if (feature === 'json') req.jsonSchema = schema;
  if (feature === 'image') req.documents = [{ mime: 'image/png', title: 'sample', data: Buffer.from(png, 'base64') }];
  return req;
}

function correct(value: unknown): boolean {
  return typeof value === 'object' && value !== null && Object.keys(value).length === 1 && 'count' in value && value.count === 5;
}

function matches(feature: Feature, answer: ChatAnswer) {
  if (feature === 'tools') {
    const [call] = answer.toolCalls;
    return answer.stopReason === 'tool_use' && answer.toolCalls.length === 1 && call?.name === 'count_boxes' && correct(call.args);
  }
  if (answer.toolCalls.length || answer.stopReason !== 'end_turn') return false;
  const text = answer.text.trim();
  if (feature === 'image') return /^blue\.?$/i.test(text);
  if (feature === 'arabic') return /^خمسة\.?$/.test(text.replace(/[\u064b-\u065f]/g, ''));
  try { return correct(JSON.parse(text)); } catch { return false; }
}

// One independent observation per capability. No repair, fallback, tool execution
// or response logging. The caller supplies the evaluation-only budget policy.
export async function smoke(
  router: ModelRouter, reserve: CallPolicy['reserve'], signal: AbortSignal,
  save?: (result: SmokeResult) => void | Promise<void>,
): Promise<SmokeResult[]> {
  const route = router.route('agent_plan');
  const cap = Math.min(512, route.options.maxOutputTokens ?? 512);
  if (route.fallback || route.escalation || !['fake', 'openai_compat'].includes(route.provider) ||
      !Number.isSafeInteger(cap) || cap < 1) throw new Error('invalid_smoke_route');
  const results: SmokeResult[] = [];
  for (const feature of features) {
    signal.throwIfAborted();
    const start = performance.now();
    let usage;
    let reason: string;
    try {
      const answer = await router.complete('agent_plan', request(feature, cap), signal, { policy: { aiOn: true, reserve } });
      usage = answer.totalUsage;
      reason = matches(feature, answer) ? 'ok' : 'unexpected_output';
    } catch (error) {
      if (!(error instanceof RouterError) || !['model_error', 'model_timeout', 'model_refused', 'unsupported'].includes(error.code)) throw error;
      usage = error.usage;
      reason = error.code;
    }
    const { inputTokens, outputTokens, cachedTokens } = usage;
    const known = [inputTokens, outputTokens, cachedTokens].every(Number.isSafeInteger) &&
      inputTokens > 0 && outputTokens > 0 && cachedTokens >= 0 && cachedTokens <= inputTokens;
    const result = {
      feature, pass: known && reason === 'ok', reason: known ? reason : 'missing_usage',
      inputTokens, outputTokens, cachedTokens, ms: Math.round(performance.now() - start),
    };
    await save?.(result);
    results.push(result);
    if (!known) throw new Error('missing_usage');
  }
  return results;
}
