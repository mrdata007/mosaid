// Mosaid IA text chat (0850): reuses the voice assistant's read-only tools, audit, limits and AI budget.
// Thread history stays in the browser session only (no server history table).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Ok } from './common.js';

/**
 * The text chat model. History: Gemini 4 Hydrogen 2026-12-14 (95 % pass vs Neon 84 % on the made-up test set,
 * docs/reviews/ai-eval-2026-12-14.md; app._ai_price 1520), Gemini Helium 2026-12-18 (Ali; Google's successor to
 * Hydrogen, same price; app._ai_price 1573). Called with the thinking level of the company's plan (2026-12-18, Ali: api router THINKING_BY_PLAN, Basic low); Hydrogen stays the router's fallback.
 */
export const TEXT_CHAT_MODEL = 'gemini-helium' as const;
/** Notice version stored when the company enables text chat. */
export const TEXT_CHAT_NOTICE_VERSION = '2026-11-28' as const;
/** Input limits for POST /v1/text-chat/message. */
export const TEXT_CHAT_MAX_MESSAGE = 1000;
export const TEXT_CHAT_MAX_HISTORY = 16;

const NoticeVersion = z.string().regex(/^[a-z0-9._-]{1,32}$/);

/** Level of the month's Mosaid IA allowance (1521): 'near' from 80 %, 'exhausted' when one more turn does not fit. */
export const AI_USAGE_LEVELS = ['ok', 'near', 'exhausted'] as const;
export type AiUsageLevel = (typeof AI_USAGE_LEVELS)[number];
/** From this whole percent the bar turns to 'near' (same threshold as the database). */
export const AI_USAGE_NEAR_PERCENT = 80;

/**
 * The month's Mosaid IA allowance as members see it (1521): a whole percent 0-100, never money or tokens.
 * `resetsOn` = first day of next month (Casablanca), YYYY-MM-DD.
 */
export const AiUsage = z.strictObject({
  usedPercent: z.number().int().min(0).max(100),
  level: z.enum(AI_USAGE_LEVELS),
  resetsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type AiUsage = z.infer<typeof AiUsage>;

/**
 * Any member, shop phone too (it sees allowed = false). `available` = server has TEXT_CHAT != 'off';
 * `inboxReaderAvailable` = server has INBOX_READER != 'off' (used by the floating assistant's file mode).
 * Flags and a percent only, no amounts.
 */
export const textChatStatus = defineOp({
  name: 'text_chat.status',
  /**
   * `withUsage: true` asks for `usage` (1521). Without it the output is exactly the pre-1521 shape, so a tab
   * still running an older web bundle (strict output) keeps parsing it. The current web always sends it.
   */
  input: z.strictObject({ withUsage: z.boolean().optional() }),
  output: z.strictObject({
    available: z.boolean(),
    /** The company's switch (companies.text_chat). */
    on: z.boolean(),
    /** Owner or admin (users.manage), not shop account / shared device. */
    allowed: z.boolean(),
    /** The month's AI budget cannot take one more text turn now. */
    budgetBlocked: z.boolean(),
    /** Whether the server's document reader worker is enabled (INBOX_READER != 'off'). */
    inboxReaderAvailable: z.boolean(),
    /** The month's share used (1521). Sent only when asked (`withUsage: true`) and the database has 1521. */
    usage: AiUsage.optional(),
  }),
  shop: true,
});

/** OWNER OR ADMIN (users.manage), fresh PIN: turns Mosaid IA text chat on for the company. Audited. */
export const companyEnableTextChat = defineOp({
  name: 'company.enable_text_chat',
  input: z.strictObject({ noticeVersion: NoticeVersion }),
  output: Ok,
  stepUp: true,
});

/** OWNER OR ADMIN (users.manage), no PIN (a privacy switch must be easy to cut). Audited. */
export const companyDisableTextChat = defineOp({
  name: 'company.disable_text_chat',
  input: z.strictObject({}),
  output: Ok,
});

export const TEXT_CHAT_OPS = [textChatStatus, companyEnableTextChat, companyDisableTextChat] as const;

// ---------------------------------------------------------------------------------------------
// HTTP route shapes: POST /v1/text-chat/message
// ---------------------------------------------------------------------------------------------

export const TextChatHistoryItem = z.strictObject({
  role: z.enum(['user', 'assistant']),
  text: z.string().trim().min(1).max(2000),
});

export const TextChatLink = z.strictObject({
  label: z.string().min(1).max(160),
  /** In-app relative path only (never an external URL). */
  to: z.string().regex(/^\/[a-zA-Z0-9/_?&=%.-]{1,300}$/),
});

/** An app or action id of the web registry (web/src/apps/registry.ts), e.g. "ventes" / "factures-fournisseurs". */
const PageSegment = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);

/**
 * The screens the assistant may be told about, "<app>/<action>" (ids of web/src/apps/registry.ts, checked
 * there by a web test) -> the screen name the SERVER puts in the prompt. The client's own words never reach
 * the prompt. Record screens match the read tools' record paths (api/src/mcp/tools-read.ts KINDS).
 */
export const TEXT_CHAT_PAGES: Readonly<Record<string, { fr: string; ar: string }>> = {
  'ventes/devis': { fr: 'Devis', ar: 'عروض الأثمان' },
  'ventes/commandes': { fr: 'Commandes clients', ar: 'طلبيات الزبناء' },
  'ventes/clients': { fr: 'Clients', ar: 'الزبناء' },
  'comptabilite/factures': { fr: 'Factures clients', ar: 'فواتير الزبناء' },
  'comptabilite/paiements': { fr: 'Paiements clients', ar: 'أداءات الزبناء' },
  'comptabilite/factures-fournisseurs': { fr: 'Factures fournisseurs', ar: 'فواتير الموردين' },
  'comptabilite/paiements-fournisseurs': { fr: 'Paiements fournisseurs', ar: 'أداءات الموردين' },
  'achats/fournisseurs': { fr: 'Fournisseurs', ar: 'الموردون' },
  'achats/bons': { fr: 'Bons de commande', ar: 'سندات الطلب' },
  'achats/receptions': { fr: 'Réceptions', ar: 'الاستلامات' },
  'inventaire/produits': { fr: 'Articles', ar: 'المواد' },
  'inventaire/livraisons': { fr: 'Livraisons', ar: 'التسليمات' },
  'inventaire/stock': { fr: 'Stock', ar: 'المخزون' },
  'fabrication/fiches': { fr: 'Fiches produits', ar: 'بطاقات المنتجات' },
  'fabrication/ordres': { fr: 'Ordres de fabrication', ar: 'أوامر التصنيع' },
  'chantiers/chantiers': { fr: 'Chantiers', ar: 'الأوراش' },
  'chantiers/demandes': { fr: 'Demandes de chantier', ar: 'طلبات الأوراش' },
  'projet/projets': { fr: 'Projets', ar: 'المشاريع' },
  'marches/appels-offres': { fr: "Appels d'offres", ar: 'طلبات العروض' },
  'marches/cautions': { fr: 'Cautions', ar: 'الكفالات' },
  'documents/documents': { fr: 'Documents', ar: 'الوثائق' },
  'inbox/boite': { fr: 'Boîte de réception', ar: 'صندوق الوارد' },
};

/** True when "<app>/<action>" is a screen of TEXT_CHAT_PAGES. */
export function isTextChatPage(app: string, action: string): boolean {
  return Object.hasOwn(TEXT_CHAT_PAGES, `${app}/${action}`);
}

/**
 * The screen the user is looking at, so "cette facture" / "ce client" can be answered (optional: old
 * clients do not send it). Route ids only, from the known list: never page text, DOM or field values.
 * Untrusted context for the model; the record itself is read with the caller's own rights.
 */
export const TextChatPage = z
  .strictObject({
    app: PageSegment,
    action: PageSegment,
    /** The record uuid when the user is on a record (/a/<app>/<action>/<uuid>). */
    recordId: z.uuid().optional(),
    /** Accepted for older clients and IGNORED: the server names the screen itself (TEXT_CHAT_PAGES). */
    title: z
      .string()
      .trim()
      .regex(/^[\p{L}\p{M}\p{N} '’.,()/&-]{1,80}$/u)
      .optional(),
  })
  .refine((p) => isTextChatPage(p.app, p.action), { message: 'unknown_page' });

/**
 * A card of figures the assistant opens under its answer: margins, the 13-week cash forecast, the period's VAT.
 * It names the QUESTION only. The browser reads the figures itself (money.margins, money.cash_thirteen_weeks,
 * money.tax_social) with the person's own session and rights: they never reach the AI, which the database refuses anyway.
 */
export const TextChatCard = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('margins'), scope: z.enum(['site', 'contract', 'product']), search: z.string().max(100) }),
  z.strictObject({ kind: z.literal('cash') }),
  z.strictObject({ kind: z.literal('vat') }),
]);
export type TextChatCard = z.infer<typeof TextChatCard>;
export const TEXT_CHAT_MAX_CARDS = 3;

export const TextChatMessageBody = z.strictObject({
  conversationId: z.uuid(),
  message: z.string().trim().min(1).max(TEXT_CHAT_MAX_MESSAGE),
  language: z.enum(['fr', 'ar']).default('fr'),
  history: z.array(TextChatHistoryItem).max(TEXT_CHAT_MAX_HISTORY).default([]),
  page: TextChatPage.optional(),
  /** The browser can draw cards. An older one does not send it, and its strict answer shape would refuse them. */
  cards: z.literal(true).optional(),
});

export const TextChatMessageAnswer = z.strictObject({
  reply: z.string(),
  links: z.array(TextChatLink).max(6),
  toolCount: z.number().int().min(0),
  /** Only when the body asked for cards, and only when there is one. */
  cards: z.array(TextChatCard).min(1).max(TEXT_CHAT_MAX_CARDS).optional(),
});

// ---------------------------------------------------------------------------------------------
// Internal ops (never reachable through /v1/op): used only by api/src/text-chat/.
// ---------------------------------------------------------------------------------------------

export const textChatBegin = defineOp({
  name: 'text_chat.begin',
  input: z.strictObject({
    model: z.string().min(1).max(100),
    turnId: z.uuid().optional(),
    perMinute: z.number().int().min(1).max(1000),
    companyPerDay: z.number().int().min(1).max(100_000),
  }),
  output: z.strictObject({
    companyId: z.uuid(),
    limited: z.enum(['rate_limited']).nullable(),
  }),
});

const Tokens = z.number().int().min(0).max(100_000_000);

export const textChatFinish = defineOp({
  name: 'text_chat.finish',
  input: z.strictObject({
    model: z.string().min(1).max(100),
    inputTokens: Tokens,
    outputTokens: Tokens,
    outcome: z.enum(['ok', 'echec']),
  }),
  output: z.strictObject({ costMicroUsd: z.number().int().nonnegative() }),
});
