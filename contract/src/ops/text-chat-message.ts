// HTTP route shapes of POST /v1/text-chat/message. Apart from text-chat.ts, whose switch every screen reads: these are loaded
// with the assistant's panel only.
import { z } from 'zod';
import { ReportSpec } from './report-spec.js';

/** Input limits for POST /v1/text-chat/message. */
export const TEXT_CHAT_MAX_MESSAGE = 1000;
export const TEXT_CHAT_MAX_HISTORY = 16;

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
  // a report from one sentence: read, drawn and exported by the browser (report-spec.ts)
  z.strictObject({ kind: z.literal('report'), spec: ReportSpec }),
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
