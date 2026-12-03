// Building the router's adapters from the environment. Real (paid) adapters exist only when their key
// is present; nothing here is called by the server yet (groundwork after launch).
//   anthropic, google_interactions  ANTHROPIC_API_KEY / GEMINI_API_KEY (the existing clients, unchanged)
//   google                          GEMINI_API_KEY (generateContent, any Gemini model name)
//   bedrock                         AWS_REGION + IAM keys AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY [/ AWS_SESSION_TOKEN]
//                                   (SigV4, preferred), or a Bedrock API key AWS_BEARER_TOKEN_BEDROCK;
//                                   BEDROCK_API=chat_completions switches from Converse (default) to Chat Completions
// Keys are read here and passed to the adapters; never logged, never in an error.
import { realModelClient } from '../anthropic.js';
import { realGeminiClient } from '../gemini.js';
import { realBedrockAdapter } from './adapters/bedrock.js';
import { realGoogleAdapter } from './adapters/google.js';
import { anthropicAdapter, googleInteractionsAdapter } from './adapters/model-client.js';
import type { ChatAdapter, ProviderName } from './types.js';

export function realAdaptersFromEnv(env: Record<string, string | undefined>): Partial<Record<ProviderName, ChatAdapter>> {
  const out: Partial<Record<ProviderName, ChatAdapter>> = {};
  const anthropic = env.ANTHROPIC_API_KEY?.trim();
  const gemini = env.GEMINI_API_KEY?.trim();
  const bearer = env.AWS_BEARER_TOKEN_BEDROCK?.trim();
  const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim();
  const sessionToken = env.AWS_SESSION_TOKEN?.trim();
  const region = env.AWS_REGION?.trim();
  const api = env.BEDROCK_API?.trim() === 'chat_completions' ? 'chat_completions' : 'converse';
  if (anthropic) out.anthropic = anthropicAdapter(realModelClient(anthropic));
  if (gemini) {
    out.google_interactions = googleInteractionsAdapter(realGeminiClient(gemini));
    out.google = realGoogleAdapter(gemini);
  }
  if (region && accessKeyId && secretAccessKey) {
    out.bedrock = realBedrockAdapter({ region, api, auth: { kind: 'sigv4', accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) } });
  } else if (region && bearer) {
    out.bedrock = realBedrockAdapter({ region, api, auth: { kind: 'bearer', apiKey: bearer } });
  }
  return out;
}

export { createRouter, RouterError, FORBIDDEN_TOOL, type ModelRouter, type RoutedAnswer, type CompleteOptions, type CallPolicy, type PlannedAttempt } from './router.js';
export { DEFAULT_ROUTES, DEFAULT_PRICES, MAY_LEAVE, loadRoutes, loadPrices, validateRoutes, RouteConfigError } from './routes.js';
export { estimateCostUsd, pinoUsageLogger, type UsageRecord, type UsageLogger } from './cost.js';
