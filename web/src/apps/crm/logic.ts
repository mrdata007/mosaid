// CRM: small pure helpers. Every figure (centimes, counts, positions, sums per stage) comes from the server: nothing
// here adds up a total. The activity bar only turns the server's counts into widths for the eye.
import type { OpInput } from '@erp/contract';
import type { opportunitiesList } from '@erp/contract';
import { i18n } from '../../i18n';
import { moneyInput, parseMoney, normalizeNumberText } from '../../views/form/parse';
import type { ListQueryLike } from '../../views/search/model';
import type { LabelKey } from '../registry';

export const ck = (s: string) => `crm:${s}` as LabelKey;

const standardStages = {
  Nouveau: 'new', Qualifié: 'qualified', Proposition: 'proposal', Gagné: 'won',
} as const;

export function stageLabel(name: string): string {
  const key = Object.hasOwn(standardStages, name) ? standardStages[name as keyof typeof standardStages] : undefined;
  return key ? i18n.t(`standardStages.${key}`, { ns: 'crm' }) : name;
}

export type OppState = 'open' | 'won' | 'lost';
export type OppSource = 'walk_in' | 'phone' | 'whatsapp' | 'referral' | 'tender' | 'other';
export const SOURCES: readonly OppSource[] = ['walk_in', 'phone', 'whatsapp', 'referral', 'tender', 'other'];

export const BASE = '/a/crm/pipeline';
export const NO_ID = '00000000-0000-4000-8000-000000000000';
/** The quote form in Ventes (opened after "Nouveau devis"). */
export const quotePath = (quoteId: string) => `/a/ventes/devis/${encodeURIComponent(quoteId)}`;

/** The opportunities.list input of one board column (the same key is read again after a drag). */
export function columnInput(base: ListQueryLike, stageId: string): OpInput<typeof opportunitiesList> {
  return {
    filters: (base.filters ?? []) as OpInput<typeof opportunitiesList>['filters'],
    search: (base.search ?? null) as OpInput<typeof opportunitiesList>['search'],
    groupBy: 'stage',
    groupKey: { value: stageId },
    sort: { field: 'position', dir: 'asc' },
    offset: 0,
    limit: 80,
    tagId: null,
    stageId: null,
  };
}

/** The activity bar of a column head: widths in % of the column's cards (server counts), none = the rest. */
export function activityBar(s: { count: number; overdue: number; today: number; planned: number }): { overdue: number; today: number; planned: number } {
  if (s.count <= 0) return { overdue: 0, today: 0, planned: 0 };
  const pct = (n: number) => (n / s.count) * 100;
  return { overdue: pct(s.overdue), today: pct(s.today), planned: pct(s.planned) };
}

/** Basis points -> "40" (the form shows the % after it); typed "40" / "12,5" -> basis points; '' -> 0; bad -> NaN. */
export function bpText(bp: number): string {
  const v = bp / 100;
  return Number.isInteger(v) ? String(v) : String(v).replace('.', ',');
}
export function parseBp(text: string): number {
  const t = normalizeNumberText(text).replace(',', '.');
  if (t === '') return 0;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return Number.NaN;
  const bp = Math.round(Number(t) * 100);
  return bp > 10_000 ? Number.NaN : bp;
}

/**
 * The form buttons a card shows (CR-10), by its state and the caller's rights from opportunities.get. Without a
 * customer, "Créer le client" when the caller may link one, else "Nouveau devis" (the server answers customer_required).
 */
export function oppButtons(r: { state: OppState; canManage: boolean; canCreateQuote: boolean; customerId: string | null; canLinkCustomer: boolean }): ('newQuote' | 'createCustomer' | 'won' | 'lost' | 'reopen')[] {
  const out: ('newQuote' | 'createCustomer' | 'won' | 'lost' | 'reopen')[] = [];
  if (!r.canManage) return out;
  if (r.state !== 'lost' && r.canCreateQuote) out.push(!r.customerId && r.canLinkCustomer ? 'createCustomer' : 'newQuote');
  if (r.state === 'open') out.push('won', 'lost');
  else out.push('reopen');
  return out;
}

/** "Le devis est devenu une commande : marquer comme gagné ?" — an open card with an ordered quote. */
export const orderedHint = (r: { state: OppState; quotes: { ordered: boolean }[] | null }) => r.state === 'open' && (r.quotes ?? []).some((q) => q.ordered);

/** Initial of a name for a drawn avatar. */
export const initial = (name: string) => name.trim().charAt(0).toUpperCase();

/** A "YYYY-MM" month (Prévision groups) -> "novembre 2026" / "نونبر 2026"; anything else unchanged. */
export function monthLabel(key: string | null, language: string = i18n.language): string | null {
  if (!key || !/^\d{4}-\d{2}$/.test(key)) return key;
  const [y, m] = key.split('-').map(Number) as [number, number];
  return new Intl.DateTimeFormat(language === 'ar' ? 'ar-MA' : 'fr-MA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 15))).replace(/^./, (c) => c.toLocaleUpperCase('fr'));
}

export { moneyInput, parseMoney };
