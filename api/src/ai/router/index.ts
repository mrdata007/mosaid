// Building the router's adapters from the environment. Real (paid) adapters exist only when their key
// is present; nothing here is called by the server yet (groundwork after launch).
//   anthropic, google_interactions  ANTHROPIC_API_KEY / GEMINI_API_KEY (the existing clients, unchanged)
//   google                          GEMINI_API_KEY (generateContent, any Gemini model name)
//   bedrock                         AWS_BEARER_TOKEN_BEDROCK (a Bedrock API key) + AWS_REGION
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
  const bedrock = env.AWS_BEARER_TOKEN_BEDROCK?.trim();
  const region = env.AWS_REGION?.trim();
  if (anthropic) out.anthropic = anthropicAdapter(realModelClient(anthropic));
  if (gemini) {
    out.google_interactions = googleInteractionsAdapter(realGeminiClient(gemini));
    out.google = realGoogleAdapter(gemini);
  }
  if (bedrock && region) out.bedrock = realBedrockAdapter(bedrock, region);
  return out;
}

export { createRouter, RouterError, FORBIDDEN_TOOL, type ModelRouter, type RoutedAnswer, type CompleteOptions } from './router.js';
export { DEFAULT_ROUTES, DEFAULT_PRICES, loadRoutes, loadPrices, validateRoutes, RouteConfigError } from './routes.js';
export { estimateCostUsd, pinoUsageLogger, type UsageRecord, type UsageLogger } from './cost.js';
