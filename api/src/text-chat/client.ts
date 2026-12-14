// Gemini text chat client (Google Generative Language generateContent REST API, plain fetch:
// no SDK, no new package) + deterministic fake client for TEXT_CHAT=fake and tests.
//
// Fixed host: no environment variable can redirect the key. The key goes ONLY in x-goog-api-key,
// never in a URL, log or error. No retry (a retry could bill twice).
import type { FunctionDeclaration } from '../voice-chat/live.js';
import { aiChannel } from '../ai/channel.js';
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
  systemText: string;
  messages: TextChatTurnMessage[];
  tools: FunctionDeclaration[];
  language: TextLanguage;
}

export interface TextChatModelUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface TextChatModelAnswer {
  text: string;
  toolCalls: TextChatToolCall[];
  usage: TextChatModelUsage;
}

export interface TextChatModelClient {
  complete(req: TextChatModelRequest, signal: AbortSignal): Promise<TextChatModelAnswer>;
}

export type TextChatFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.ceil(v) : 0);

function toGeminiContents(messages: TextChatTurnMessage[]): Record<string, unknown>[] {
  return messages.map((m) => ({
    role: m.role,
    parts: m.parts.map((p) => {
      if (p.kind === 'text') return { text: p.text };
      if (p.kind === 'functionCall') {
        return {
          functionCall: { name: p.call.name, args: p.call.args },
          ...(p.call.signature !== undefined ? { thoughtSignature: p.call.signature } : {}),
        };
      }
      return { functionResponse: { name: p.result.name, response: p.result.response } };
    }),
  }));
}

interface GenerateContentResponse {
  candidates?: {
    content?: {
      parts?: { text?: unknown; thought?: unknown; thoughtSignature?: unknown; functionCall?: { name?: unknown; args?: unknown } }[];
    };
  }[];
  usageMetadata?: {
    promptTokenCount?: unknown;
    candidatesTokenCount?: unknown;
    thoughtsTokenCount?: unknown;
  };
}

/**
 * generationConfig of every text chat call. Gemini 4 Hydrogen (TEXT_CHAT_MODEL since 2026-12-14) thinks at level
 * 'high' by default and its thinking counts inside maxOutputTokens, so a default-level call could spend the 1024
 * tokens thinking and come back cut short or empty. Level 'low' is what the 2026-12-14 test set measured (95 % pass,
 * 128 output tokens per call on average, thinking included). 1024 stays: 4 rounds x 1024 = the 4 096 output tokens the
 * database reserves per question (app._ai_worst_case 'text_chat'). No temperature: Gemini 4 ignores it.
 */
export const TEXT_CHAT_GENERATION_CONFIG = { maxOutputTokens: 1024, thinkingConfig: { thinkingLevel: 'low' } } as const;

export function geminiTextChatClient(fetchFn: TextChatFetch, apiKey: string): TextChatModelClient {
  return {
    complete: aiChannel(async (req: TextChatModelRequest, signal: AbortSignal): Promise<TextChatModelAnswer> => {
      const model = req.model.replace(/[^a-zA-Z0-9._-]/g, '');
      const url = `${GEMINI_GENERATE_BASE}${model}:generateContent`;
      const body = {
        systemInstruction: { parts: [{ text: req.systemText }] },
        contents: toGeminiContents(req.messages),
        ...(req.tools.length > 0 ? { tools: [{ functionDeclarations: req.tools }] } : {}),
        generationConfig: TEXT_CHAT_GENERATION_CONFIG,
      };
      let res: Awaited<ReturnType<TextChatFetch>>;
      try {
        res = await fetchFn(url, {
          method: 'POST',
          headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
      } catch {
        throw new Error(signal.aborted ? 'text_chat_timeout' : 'text_chat_upstream');
      }
      if (!res.ok) throw new Error('text_chat_upstream');
      let data: GenerateContentResponse;
      try {
        data = (await res.json()) as GenerateContentResponse;
      } catch {
        throw new Error(signal.aborted ? 'text_chat_timeout' : 'text_chat_upstream');
      }
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const texts: string[] = [];
      const toolCalls: TextChatToolCall[] = [];
      let callIndex = 0;
      for (const p of parts) {
        // Thought summaries (thought: true) are never shown to the user.
        if (typeof p.text === 'string' && p.text.trim() !== '' && p.thought !== true) texts.push(p.text);
        if (p.functionCall && typeof p.functionCall.name === 'string') {
          const args = p.functionCall.args && typeof p.functionCall.args === 'object' && !Array.isArray(p.functionCall.args)
            ? (p.functionCall.args as Record<string, unknown>)
            : {};
          const signature = typeof p.thoughtSignature === 'string' && p.thoughtSignature !== '' ? p.thoughtSignature : undefined;
          toolCalls.push({ id: `call-${++callIndex}`, name: p.functionCall.name, args, ...(signature !== undefined ? { signature } : {}) });
        }
      }
      const usage: TextChatModelUsage = {
        inputTokens: n(data.usageMetadata?.promptTokenCount),
        outputTokens: n(data.usageMetadata?.candidatesTokenCount) + n(data.usageMetadata?.thoughtsTokenCount),
      };
      return { text: texts.join('\n').trim(), toolCalls, usage };
    }),
  };
}

/** The real Gemini client (global fetch). The key is passed explicitly, never read here. */
export function realGeminiTextChatClient(apiKey: string): TextChatModelClient {
  return geminiTextChatClient((url, init) => fetch(url, init), apiKey);
}

// ---- deterministic fake client (TEXT_CHAT=fake and tests): no network, no cost -------------------

const WRITE_INTENT =
  /\b(cr[eé]er|nouvelle\s+facture|nouveau\s+devis|payer|enregistrer\s+un\s+paiement|valider|approuver|supprimer|envoyer\s+la\s+facture|modifier|poster)\b|إنشاء|فاتورة\s+جديدة|دفع|حذف|تأكيد|إرسال/iu;
const CASH_INTENT = /\b(caisse|caisses|tr[eé]sorerie|banque|solde)\b|خزينة|صندوق|رصيد|بنك/iu;
const RECEIVABLES_INTENT = /\b(cr[eé]ances?|impay[eé]s?|clients?\s+doivent|tableau\s+de\s+bord|on\s+nous\s+doit)\b|مستحقات|فواتير\s+غير|ذمم|لوحة/iu;
const PAYABLES_INTENT = /\b(dettes?|fournisseurs?\s+[àa]\s+payer)\b|ديون|موردين/iu;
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
