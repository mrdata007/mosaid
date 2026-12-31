import type { AiCreditStatus } from '@erp/contract';
// Gemini text chat client, through the inference gateway (ai/router): the text chat asks the router for
// the workflow text_chat (or actions_read once the model is reading tool results), and the router's google
// adapter sends the request. With no AI_ROUTES / AI_ENDPOINTS the request is byte-identical to the one this
// client built itself before the gateway (test/ai-gateway-parity.test.ts, golden fixture), and the parsed
// answer is the same. Plain fetch: no SDK, no new package. Deterministic fake client below for
// TEXT_CHAT=fake and tests.
//
// Fixed host: no environment variable can redirect the Gemini key. The key goes ONLY in x-goog-api-key,
// never in a URL, log or error. No retry (a retry could bill twice); the route's one fallback (Gemini 4 Hydrogen
// by default since 2026-12-18) is the only second call.
import type { FunctionDeclaration } from '../voice-chat/live.js';
import { aiChannel } from '../ai/channel.js';
import { googleAdapter } from '../ai/router/adapters/google.js';
import type { UsageLogger } from '../ai/router/cost.js';
import { realOpenAiCompatAdapter } from '../ai/router/adapters/openai-compat.js';
import { loadEndpoints } from '../ai/router/endpoints.js';
import { createRouter, RouterError, type CallPolicy, type RoutedAnswer } from '../ai/router/router.js';
import { DEFAULT_PRICES, DEFAULT_ROUTES, loadPrices, loadRoutes, type Price } from '../ai/router/routes.js';
import type { ChatAdapter, ChatMessage, ChatRequest, EndpointTable, ProviderName, RouteTable, WorkflowName } from '../ai/router/types.js';
import { CARDS_INTRO } from './cards.js';
import type { TextLanguage } from './prompt.js';

export const GEMINI_GENERATE_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

export interface TextChatToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /**
   * Google's thoughtSignature on this functionCall part, sent back unchanged with the call on the next round.
   * Gemini 3 / 4 reject (400) a tool round whose first functionCall comes back without its signature.
   */
  signature?: string;
}

export interface TextChatToolResult {
  id: string;
  name: string;
  response: Record<string, unknown>;
}

export type TextChatPart =
  | { kind: 'text'; text: string }
  | { kind: 'functionCall'; call: TextChatToolCall }
  | { kind: 'functionResponse'; result: TextChatToolResult };

export interface TextChatTurnMessage {
  role: 'user' | 'model';
  parts: TextChatPart[];
}

export interface TextChatModelRequest {
  model: string;
  accounting?: {
    credits?: AiCreditStatus;
    reserve(model: string, fallback: boolean): Promise<void>;
    meter(usage: TextChatModelUsage): void;
  };
  systemText: string;
  messages: TextChatTurnMessage[];
  tools: FunctionDeclaration[];
  language: TextLanguage;
}

export interface TextChatModelUsage {
  cachedTokens?: number;
  cacheWriteTokens?: number;
  thoughtsTokens?: number;
  inputTokens: number;
  outputTokens: number;
}

export interface TextChatModelAnswer {
  text: string;
  toolCalls: TextChatToolCall[];
  usage: TextChatModelUsage;
}

export interface TextChatModelClient {
  modelFor?(messages: TextChatTurnMessage[]): string | null;
  complete(req: TextChatModelRequest, signal: AbortSignal): Promise<TextChatModelAnswer>;
}

export type TextChatFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * generationConfig of a text chat call for a Basic company, or one whose plan is unknown (the text_chat / actions_read
 * route options build it: routes.ts). Gemini Helium (TEXT_CHAT_MODEL since 2026-12-18; Gemini 4 Hydrogen 2026-12-14, now
 * its fallback) thinks at level 'high' by default and its thinking counts inside maxOutputTokens, so a default-level
 * call could spend its tokens thinking and come back cut short or empty. Level 'low' is what the 2026-12-14 test
 * set measured on Hydrogen (95 % pass, 128 output tokens per call on average, thinking included).
 * 2026-12-18 (Ali): the level follows the company's plan: Basic low (this config), Pro medium, Marchés medium
 * (routes.ts THINKING_BY_PLAN / THINKING_OUTPUT_CAP, applied by the router on each call).
 * 2026-12-18 (Ali, "bigger answer budgets"): caps doubled because the cap mattered more than the level (real run on
 * Helium, 42 hard questions: low 1024 = 88 %, low 2048 = 93 %; medium 2048 = 90 %, medium 4096 = 93 %): Basic low with
 * 2048 tokens (this config), Pro and Marchés medium with 4096. The database reserves 4 rounds x that cap per question
 * (migration 1576: 8 192 output tokens on Basic, 16 384 on Pro and Marchés).
 * No temperature, topP, topK (Gemini 4 ignores them, Helium fixes them) and never a thinkingBudget (Helium answers 400).
 */
export const TEXT_CHAT_GENERATION_CONFIG = { maxOutputTokens: 2048, thinkingConfig: { thinkingLevel: 'low' } } as const;

// Direct adapter tests have no company. The HTTP route always supplies its turn accounting.
const TURN_RESERVED_BY_BEGIN: CallPolicy = { aiOn: true, reserve: async () => 'ok' };

/** The router's view of the conversation (same parts, the thought signature kept on its call). */
function toChatMessages(messages: TextChatTurnMessage[]): ChatMessage[] {
  return messages.map((m) => ({
    role: m.role,
    parts: m.parts.map((p): ChatMessage['parts'][number] => {
      if (p.kind === 'text') return { kind: 'text', text: p.text };
      if (p.kind === 'functionCall') return { kind: 'toolCall', call: { id: p.call.id, name: p.call.name, args: p.call.args, ...(p.call.signature !== undefined ? { signature: p.call.signature } : {}) } };
      return { kind: 'toolResult', id: p.result.id, name: p.result.name, result: p.result.response };
    }),
  }));
}

/** text_chat for the question; actions_read once the model is reading what the read tools returned. */
export function textChatWorkflow(messages: TextChatTurnMessage[]): Extract<WorkflowName, 'text_chat' | 'actions_read'> {
  return messages.some((m) => m.parts.some((p) => p.kind === 'functionResponse')) ? 'actions_read' : 'text_chat';
}

/** The answer as the text chat has always read it: non-empty visible text parts joined by a line break, calls numbered. */
function toTextChatAnswer(a: RoutedAnswer): TextChatModelAnswer {
  const texts = (a.textParts ?? [a.text]).filter((t) => t.trim() !== '');
  return {
    text: texts.join('\n').trim(),
    toolCalls: a.toolCalls.map((c, i) => ({ id: `call-${i + 1}`, name: c.name, args: c.args, ...(c.signature !== undefined ? { signature: c.signature } : {}) })),
    // Every attempt together (a configured fallback included): what the turn cost.
    usage: { inputTokens: a.metering.inputTokens, outputTokens: a.metering.outputTokens },
  };
}

export interface TextChatGatewayOptions {
  /** Route table (default: DEFAULT_ROUTES = Gemini Helium, fallback Gemini 4 Hydrogen; thinking and cap by plan, 2026-12-18). */
  routes?: RouteTable;
  endpoints?: EndpointTable;
  prices?: Record<string, Price>;
  /** Other adapters a route override may name (openai_compat, fake in tests). The google adapter is always this client's own. */
  adapters?: Partial<Record<Exclude<ProviderName, 'google'>, ChatAdapter>>;
  /** The router's usage line per attempt (counts, names and codes only). Default: none (the turn is logged by routes.ts). */
  log?: UsageLogger;
}

export function geminiTextChatClient(fetchFn: TextChatFetch, apiKey: string, gw: TextChatGatewayOptions = {}): TextChatModelClient {
  const routes = gw.routes ?? DEFAULT_ROUTES;
  const adapters = { ...gw.adapters, google: googleAdapter(fetchFn, apiKey) };
  const makeRouter = (log: UsageLogger) => createRouter({
    routes,
    ...(gw.endpoints ? { endpoints: gw.endpoints } : {}),
    adapters,
    prices: gw.prices ?? DEFAULT_PRICES,
    log,
  });
  return {
    modelFor(messages) {
      const route = routes[textChatWorkflow(messages)];
      return route.provider === 'off' ? null : route.model;
    },
    complete: aiChannel(async (req: TextChatModelRequest, signal: AbortSignal): Promise<TextChatModelAnswer> => {
      const chat: ChatRequest = { system: req.systemText, cacheable: '', messages: toChatMessages(req.messages), tools: req.tools };
      // Scope metering to this call. Failed attempts may carry usage even without an answer.
      const { accounting } = req;
      const router = makeRouter(record => {
        accounting?.meter(record);
        gw.log?.(record);
      });
      let refused: unknown;
      const policy: CallPolicy = accounting ? {
        aiOn: true,
        credits: accounting.credits,
        async reserve({ model, attempt }) {
          try {
            await accounting.reserve(model, attempt === 'fallback');
            return 'ok';
          } catch (error) {
            refused = error;
            throw error;
          }
        },
      } : TURN_RESERVED_BY_BEGIN;
      let answer: RoutedAnswer;
      try {
        answer = await router.complete(textChatWorkflow(req.messages), chat, signal, { policy });
      } catch (e) {
        if (refused) throw refused;
        // The same two codes as before the gateway: a timeout, or anything else from upstream.
        throw new Error((e instanceof RouterError && e.code === 'model_timeout') || signal.aborted ? 'text_chat_timeout' : 'text_chat_upstream');
      }
      return toTextChatAnswer(answer);
    }),
  };
}

/**
 * The real client (global fetch). The Gemini key is passed explicitly, never read here. AI_ROUTES,
 * AI_ENDPOINTS and AI_PRICES are read and validated once, when the server starts: a bad value stops the
 * start (the error names the field, never a value). None set = today's request, byte for byte.
 */
export function realGeminiTextChatClient(apiKey: string, env: Record<string, string | undefined> = process.env): TextChatModelClient {
  const production = env.NODE_ENV === 'production';
  const endpoints = loadEndpoints(env.AI_ENDPOINTS, { production });
  const prices = loadPrices(env.AI_PRICES);
  const routes = loadRoutes(env.AI_ROUTES, { production, endpoints, prices });
  const adapters = endpoints.size ? { openai_compat: realOpenAiCompatAdapter(endpoints, env, production) } : {};
  return geminiTextChatClient((url, init) => fetch(url, init), apiKey, { routes, endpoints, prices, adapters });
}

// ---- deterministic fake client (TEXT_CHAT=fake and tests): no network, no cost -------------------

const WRITE_INTENT =
  /\b(cr[eé]er|nouvelle\s+facture|nouveau\s+devis|payer|enregistrer\s+un\s+paiement|valider|approuver|supprimer|envoyer\s+la\s+facture|modifier|poster)\b|إنشاء|فاتورة\s+جديدة|دفع|حذف|تأكيد|إرسال/iu;
const CASH_INTENT = /\b(caisse|caisses|tr[eé]sorerie|banque|solde)\b|خزينة|صندوق|رصيد|بنك/iu;
const RECEIVABLES_INTENT = /\b(cr[eé]ances?|impay[eé]s?|clients?\s+doivent|tableau\s+de\s+bord|on\s+nous\s+doit)\b|مستحقات|فواتير\s+غير|ذمم|لوحة/iu;
const PAYABLES_INTENT = /\b(dettes?|fournisseurs?\s+[àa]\s+payer)\b|ديون|موردين/iu;
const REPORT_INTENT = /\brapport\b|تقرير/iu;
/** The fake understands: the subject's word, "par ...", ISO dates and a name between « ». */
function fakeReport(text: string): Record<string, unknown> {
  const sujet = /impay/iu.test(text) ? 'impayes_clients' : /dépenses|المصاريف/iu.test(text) ? 'depenses' : /factures fournisseurs|achats/iu.test(text) ? 'factures_fournisseurs' : 'ventes';
  const par = /par mois|حسب الشهر/iu.test(text) ? 'mois' : undefined;
  const [du, au] = text.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
  const nom = /«\s*(.+?)\s*»/u.exec(text)?.[1];
  return { sujet, ...(par ? { par } : {}), ...(du ? { du } : {}), ...(au ? { au } : {}), ...(nom ? { nom } : {}) };
}
const MARGIN_INTENT = /\bmarges?\b|هامش|الهوامش/iu;
const FORECAST_INTENT = /pr[eé]vision|[àa]\s+venir|prochaines?\s+semaines|توقعات|المقبلة/iu;
const VAT_INTENT = /\bTVA\b|الضريبة/iu;
const STOCK_INTENT = /\b(stock|articles?|rupture)\b|مخزون|سلع/iu;
const SEARCH_INVOICE = /\b(FA-\d{4}-\d+|DEV-\d{4}-\d+|BC-\d{4}-\d+)\b/i;

function lastUserText(messages: TextChatTurnMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'user') continue;
    const t = m.parts.find((p): p is { kind: 'text'; text: string } => p.kind === 'text');
    if (t) return t.text;
  }
  return '';
}

function lastToolResponse(messages: TextChatTurnMessage[]): { name: string; text: string; isError: boolean } | null {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'user') return null;
  const fr = last.parts.find((p): p is { kind: 'functionResponse'; result: TextChatToolResult } => p.kind === 'functionResponse');
  if (!fr) return null;
  const r = fr.result.response;
  if (typeof r.erreur === 'string') return { name: fr.result.name, text: r.erreur, isError: true };
  return { name: fr.result.name, text: typeof r.reponse === 'string' ? r.reponse : '', isError: false };
}

function detectArabic(text: string, fallback: TextLanguage): TextLanguage {
  if (/[\u0600-\u06FF]/.test(text)) return 'ar';
  return fallback;
}

/**
 * Deterministic fake client for TEXT_CHAT=fake and tests. Calls the REAL read tools on cash,
 * dashboard, payables, stock and invoice search queries so permission filtering, limits and audit
 * are exercised end-to-end without contacting Google.
 */
export function fakeTextChatClient(opts: { forceTool?: { name: string; args: Record<string, unknown> } } = {}): TextChatModelClient {
  return {
    async complete(req: TextChatModelRequest): Promise<TextChatModelAnswer> {
      const usage: TextChatModelUsage = { inputTokens: 120, outputTokens: 40 };
      const toolResult = lastToolResponse(req.messages);
      const userText = lastUserText(req.messages);
      const lang = detectArabic(userText, req.language);

      if (toolResult) {
        if (toolResult.isError) {
          return {
            text:
              lang === 'ar'
                ? `تعذر الاطلاع على هذه البيانات: ${toolResult.text}`
                : `Je ne peux pas consulter ces informations : ${toolResult.text}`,
            toolCalls: [],
            usage,
          };
        }
        if (toolResult.name.startsWith('afficher_')) return { text: CARDS_INTRO[lang], toolCalls: [], usage };
        return {
          text:
            lang === 'ar'
              ? `إليك ما وجدته في مساعد:\n${toolResult.text}`
              : `Voici ce que j'ai trouvé dans Mosaid :\n${toolResult.text}`,
          toolCalls: [],
          usage,
        };
      }

      if (opts.forceTool) {
        return {
          text: '',
          toolCalls: [{ id: 'fake-1', name: opts.forceTool.name, args: opts.forceTool.args }],
          usage,
        };
      }

      if (WRITE_INTENT.test(userText)) {
        const isPay = /\b(payer|paiement)\b|دفع/iu.test(userText);
        const path = isPay ? '/a/comptabilite/paiements' : '/a/comptabilite/factures';
        const label =
          lang === 'ar'
            ? isPay
              ? 'فتح شاشة الأداءات'
              : 'فتح شاشة الفواتير'
            : isPay
              ? 'Ouvrir les paiements'
              : 'Ouvrir les factures';
        return {
          text:
            lang === 'ar'
              ? `مساعد الذكي للقراءة فقط ولا يمكنه تنفيذ هذه العملية. يمكنك القيام بذلك من هنا: [${label}](${path})`
              : `Je suis en lecture seule et je ne peux pas effectuer cette action. Vous pouvez le faire directement ici : [${label}](${path})`,
          toolCalls: [],
          usage,
        };
      }

      const invoiceRef = SEARCH_INVOICE.exec(userText);
      if (invoiceRef) {
        return {
          text: '',
          toolCalls: [{ id: 'fake-search', name: 'rechercher', args: { type: 'factures', texte: invoiceRef[1]! } }],
          usage,
        };
      }
      // Cards, only when the browser asked for them (their tools are declared then). A name goes between « » in the fake.
      const offers = (name: string) => req.tools.some((x) => x.name === name);
      if (REPORT_INTENT.test(userText) && offers('afficher_rapport')) {
        return { text: '', toolCalls: [{ id: 'fake-report', name: 'afficher_rapport', args: fakeReport(userText) }], usage };
      }
      if (MARGIN_INTENT.test(userText) && offers('afficher_marge')) {
        const nom = /«\s*(.+?)\s*»/u.exec(userText)?.[1];
        const sur = /produit|منتج/iu.test(userText) ? 'produit' : 'chantier';
        return { text: '', toolCalls: [{ id: 'fake-margin', name: 'afficher_marge', args: { sur, ...(nom ? { nom } : {}) } }], usage };
      }
      if (FORECAST_INTENT.test(userText) && offers('afficher_tresorerie_a_venir')) {
        return { text: '', toolCalls: [{ id: 'fake-weeks', name: 'afficher_tresorerie_a_venir', args: {} }], usage };
      }
      if (VAT_INTENT.test(userText) && offers('afficher_tva')) {
        return { text: '', toolCalls: [{ id: 'fake-vat', name: 'afficher_tva', args: {} }], usage };
      }
      if (CASH_INTENT.test(userText)) {
        return { text: '', toolCalls: [{ id: 'fake-cash', name: 'caisses', args: {} }], usage };
      }
      if (PAYABLES_INTENT.test(userText)) {
        return { text: '', toolCalls: [{ id: 'fake-payables', name: 'dettes_fournisseurs', args: {} }], usage };
      }
      if (RECEIVABLES_INTENT.test(userText)) {
        return { text: '', toolCalls: [{ id: 'fake-dash', name: 'compta_tableau_de_bord', args: {} }], usage };
      }
      if (STOCK_INTENT.test(userText)) {
        return { text: '', toolCalls: [{ id: 'fake-stock', name: 'stock', args: { vue: 'en_stock' } }], usage };
      }

      return {
        text:
          lang === 'ar'
            ? 'مرحباً! أنا مساعد الذكي. يمكنني الإجابة عن أسئلتك حول الخزينة والفواتير والمخزون. [فتح الفواتير](/a/comptabilite/factures)'
            : 'Bonjour ! Je suis Mosaid IA. Je peux répondre à vos questions sur vos caisses, factures et stock. [Ouvrir les factures](/a/comptabilite/factures)',
        toolCalls: [],
        usage,
      };
    },
  };
}
