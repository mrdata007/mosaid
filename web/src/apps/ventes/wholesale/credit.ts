// Wholesale GW2c — customer credit, WARN ONLY (Ali's decision 9, Odoo V-46 / V-50): over the limit the quote /
// order shows Odoo's orange alert and Confirmer stays allowed. Every figure is the server's (customers.exposure,
// customers.credit_check); the web only lays them out. Pure helpers here; the screens are CreditAlert.tsx and
// CustomerCreditPanel.tsx.
import type { customersCreditCheck, customersExposure, OpOutput } from '@erp/contract';
import { i18n } from '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { normalizeNumberText } from '../../../views/form/parse';

export type Exposure = OpOutput<typeof customersExposure>;
export type Colour = Exposure['colour'];
export type CreditCheck = OpOutput<typeof customersCreditCheck>;

// keys built from parts (credit.alert.*, credit.colour.*): checked against the catalogue by the tests
const tr = i18n.t as unknown as (key: string, options: Record<string, unknown>) => string;
const t = (key: string, values: Record<string, string | number> = {}) => tr(`credit.${key}`, { ns: 'ventes', ...values });

/**
 * The V-46 alert lines for a person with payments.view: "<Client> a atteint sa limite de crédit de : …" and
 * "Montant total dû (y compris ce document) : …" when over the limit; the days late; a bounced cheque not
 * settled. Empty = no alert (the server's warn is false and nothing bounced).
 */
export function alertLines(customerName: string, c: CreditCheck): string[] {
  const out: string[] = [];
  if (c.overLimit && c.creditLimitCentimes !== null) {
    out.push(t('alert.limit', { name: customerName, limit: formatMoney(c.creditLimitCentimes) }));
    out.push(t('alert.total', { total: formatMoney(c.totalAfterCentimes) }));
  }
  if (c.overDays && c.oldestOverdueDays !== null && c.maxOverdueDays !== null) {
    out.push(t('alert.days', { name: customerName, late: t('alert.dayCount.n', { count: c.oldestOverdueDays }), max: t('alert.dayCount.n', { count: c.maxOverdueDays }) }));
  }
  if (c.bouncedUnsettled && out.length > 0) out.push(t('alert.bounced'));
  return out;
}

/** Without payments.view (customers.credit_colour): the sentence only, never an amount; only when red. */
export function colourOnlyLines(customerName: string, colour: Colour): string[] {
  return colour === 'red' ? [t('alert.colourOnly', { name: customerName })] : [];
}

/** The orange alert is drawn on an open quote only (draft / sent); never on a confirmed order (Odoo, V-50). */
export function alertApplies(doc: { kind: 'quote'; status: string } | { kind: 'order'; status: string }): boolean {
  return doc.kind === 'quote' && (doc.status === 'draft' || doc.status === 'sent');
}

/** "Dans la limite" / "Proche de la limite" / "Limite atteinte" (the colour's words, M-V-31 and the rep cards). */
export const colourLabel = (c: Colour): string => t(`colour.${c}`);

/** One part of the exposure bar (M-V-31), its share of the bar in % (0..100, the server's figures). */
export interface BarPart {
  id: 'invoices' | 'instruments' | 'delivered' | 'orders';
  centimes: number;
  pct: number;
}

/**
 * The exposure bar: open invoices · cheques / LCN pending · delivered not invoiced · open orders, against
 * the limit (or the total when there is no limit or the total passes it). The amount on account is shown
 * apart (it lowers the receivable); bounced cheques are shown apart too (already in the re-opened invoice).
 */
export function exposureBar(e: Exposure): { parts: BarPart[]; scaleCentimes: number; limitPct: number | null } {
  const raw: Omit<BarPart, 'pct'>[] = [
    { id: 'invoices', centimes: e.invoicesOpenCentimes },
    { id: 'instruments', centimes: e.pendingInstrumentsCentimes },
    { id: 'delivered', centimes: e.deliveredNotInvoicedCentimes },
    { id: 'orders', centimes: e.openOrdersCentimes },
  ];
  const sum = raw.reduce((s, p) => s + Math.max(p.centimes, 0), 0);
  const scale = Math.max(sum, e.creditLimitCentimes ?? 0);
  const pct = (c: number) => (scale <= 0 ? 0 : Math.round((Math.max(c, 0) * 10000) / scale) / 100);
  return {
    parts: raw.map((p) => ({ ...p, pct: pct(p.centimes) })),
    scaleCentimes: scale,
    limitPct: e.creditLimitCentimes === null || scale <= 0 ? null : pct(e.creditLimitCentimes),
  };
}

/** Payment terms over this many days get a note sending the person to the accountant (no rule of law here). */
export const LONG_TERMS_DAYS = 120;

/** The note under Conditions de paiement (customer form): over LONG_TERMS_DAYS -> "voir le comptable". */
export function termsNote(text: string): string | null {
  const n = Number(normalizeNumberText(text));
  return normalizeNumberText(text) !== '' && Number.isInteger(n) && n > LONG_TERMS_DAYS ? t('termsNote', { days: LONG_TERMS_DAYS }) : null;
}

/** "" -> null (no limit); "1 000,50" -> 100050; anything else -> 'invalid'. */
export function parseLimit(text: string, parseMoney: (s: string) => number | null): number | null | 'invalid' {
  if (text.trim() === '') return null;
  const c = parseMoney(text);
  return c === null || c < 0 ? 'invalid' : c;
}

/** "" -> null (no check); "0".."3650" -> days; anything else -> 'invalid'. */
export function parseDays(text: string): number | null | 'invalid' {
  const s = normalizeNumberText(text);
  if (s === '') return null;
  if (!/^\d{1,4}$/.test(s)) return 'invalid';
  const n = Number(s);
  return n > 3650 ? 'invalid' : n;
}

/** "1".."100" -> the warning %; anything else -> 'invalid'. */
export function parseWarnPct(text: string): number | 'invalid' {
  const s = normalizeNumberText(text).replace(/%$/, '');
  if (!/^\d{1,3}$/.test(s)) return 'invalid';
  const n = Number(s);
  return n >= 1 && n <= 100 ? n : 'invalid';
}
