// Marchés › Dossiers, the pure rules: the list's address <-> what is asked, the typed form -> the fields sent, the lines
// proposed for an invoice. Figures are the server's; only what is typed is worked out here (the VAT of a typed amount).
import type { marcheFoldersGet, marcheFoldersInvoices, marcheFoldersList, marcheFoldersProducts, OpInput, OpOutput } from '@erp/contract';
import { moneyInput, parseMoney } from '../../views/form/parse';
import type { InvoiceFolder } from '../ventes/factures.new';

export type FolderList = OpOutput<typeof marcheFoldersList>;
export type FolderRow = FolderList['rows'][number];
export type Folder = OpOutput<typeof marcheFoldersGet>;
export type FolderInvoice = OpOutput<typeof marcheFoldersInvoices>['invoices'][number];
export type FolderProduct = OpOutput<typeof marcheFoldersProducts>[number];
export type ListAsk = OpInput<typeof marcheFoldersList>;

export const FOLDERS_PATH = '/a/marches/dossiers';
export const folderPath = (id: string, tab?: FolderTab) => `${FOLDERS_PATH}?id=${id}${tab && tab !== 'resume' ? `&tab=${tab}` : ''}`;
export const PAGE_SIZE = 40;

export const FOLDER_TABS = ['resume', 'depenses', 'produits', 'factures', 'notes'] as const;
export type FolderTab = (typeof FOLDER_TABS)[number];
export const folderTab = (v: string | null): FolderTab => FOLDER_TABS.find((t) => t === v) ?? 'resume';

export const STATUSES = ['draft', 'in_progress', 'completed', 'cancelled'] as const;
export const PAYMENTS = ['unpaid', 'overdue', 'paid', 'none'] as const;
export const SORTS = ['created', 'end', 'start', 'value', 'code', 'title'] as const;
/** The order a person expects first: names from A, a near deadline first, else the newest or the biggest. */
const dirOf = (s: (typeof SORTS)[number]) => (s === 'code' || s === 'title' || s === 'end' ? 'asc' : 'desc');

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const pick = <T extends string>(all: readonly T[], v: string | null): T | null => all.find((x) => x === v) ?? null;

/** What the address says -> what is asked; anything unknown in it is ignored. */
export function listAsk(p: URLSearchParams, seesPayments: boolean): ListAsk & { offset: number } {
  const status = pick(STATUSES, p.get('etat'));
  const sort = pick(SORTS, p.get('tri')) ?? 'created';
  const day = (k: string) => (DAY.test(p.get(k) ?? '') ? p.get(k) : null);
  const customerId = p.get('client');
  const page = Math.max(1, Math.trunc(Number(p.get('page'))) || 1);
  return {
    status: status ? [status] : [],
    payment: seesPayments ? pick(PAYMENTS, p.get('paiement')) : null,
    customerId: customerId && UUID.test(customerId) ? customerId : null,
    from: day('du'),
    to: day('au'),
    archived: p.get('archives') === '1',
    search: (p.get('q') ?? '').trim().slice(0, 100),
    sort,
    dir: dirOf(sort),
    offset: (page - 1) * PAGE_SIZE,
    limit: PAGE_SIZE,
  };
}
export const FILTER_KEYS = ['q', 'etat', 'paiement', 'client', 'du', 'au'] as const;

/** VAT inside an amount typed VAT included, half up to the centime. */
export const vatInside = (ttcCentimes: number, rateBp: number) => Math.round((ttcCentimes * rateBp) / (10_000 + rateBp));

/** The rate a value and its VAT give when it is one of today's; null when they give another one (several rates, a contract). */
export function valueRate(ttc: number | null, vat: number | null, rates: readonly number[]): number | null {
  if (!ttc || vat === null) return null;
  return rates.find((bp) => Math.abs(vatInside(ttc, bp) - vat) <= 1) ?? null;
}

export interface FolderForm {
  code: string;
  title: string;
  customerId: string | null;
  startOn: string | null;
  endOn: string | null;
  value: string;
  vatRateBp: string;
  notes: string;
  start: boolean;
}
export type FolderProblem = 'code' | 'title' | 'customer' | 'dates' | 'value' | 'valueNeeded';

export function folderForm(f: Folder | null, rates: readonly number[]): FolderForm {
  return {
    code: f?.code ?? '',
    title: f?.title ?? '',
    customerId: f?.customerId ?? null,
    startOn: f?.startOn ?? null,
    endOn: f?.endOn ?? null,
    value: f?.valueCentimes == null ? '' : moneyInput(f.valueCentimes),
    vatRateBp: String(valueRate(f?.valueCentimes ?? null, f?.valueVatCentimes ?? null, rates) ?? 2000),
    notes: f?.notes ?? '',
    start: false,
  };
}

/** First thing to fix, or the fields to send. A contract's folder sends its title and notes only. */
export function folderFields(d: FolderForm, f: Folder | null) {
  const value = d.value.trim() === '' ? null : parseMoney(d.value);
  const contract = f?.contractId != null;
  const text = { title: d.title.trim(), notes: d.notes.trim() };
  const problem = (p: FolderProblem) => ({ problem: p });
  if (!contract && !d.code.trim()) return problem('code');
  if (!text.title) return problem('title');
  if (contract) return { fields: text };
  if (!d.customerId) return problem('customer');
  if (d.startOn && d.endOn && d.endOn < d.startOn) return problem('dates');
  if (d.value.trim() !== '' && (value === null || value < 0)) return problem('value');
  if (value === null && (d.start || f?.status === 'in_progress')) return problem('valueNeeded');
  return {
    fields: {
      code: d.code.trim(), ...text, customerId: d.customerId, startOn: d.startOn, endOn: d.endOn, valueCentimes: value, vatRateBp: Number(d.vatRateBp),
      ...(f === null && d.start ? { start: true } : {}),
    },
  };
}

export type BillChoice = 'percent' | 'products' | 'free';
/** The lines proposed in the new invoice: a share of the contract, or what was made (its prices are to type). */
export function invoiceLines(
  choice: BillChoice,
  f: Pick<Folder, 'code' | 'title' | 'valueCentimes' | 'valueVatCentimes'>,
  o: { percent: number; percentText: string; products: readonly FolderProduct[]; pricesIncludeVat: boolean; rates: readonly number[]; lineText: string },
): InvoiceFolder['lines'] {
  if (choice === 'free') return [];
  if (choice === 'products') {
    return o.products.filter((p) => p.status !== 'in_production').map((p) => ({ itemId: p.itemId, itemName: p.itemId ? p.label : null, description: p.label, qty: p.qty.replace('.', ',') }));
  }
  const rate = valueRate(f.valueCentimes, f.valueVatCentimes, o.rates) ?? 2000;
  const ttc = Math.round(((f.valueCentimes ?? 0) * o.percent) / 100);
  return [{ description: o.lineText, qty: '1', vatRateBp: String(rate), price: moneyInput(o.pricesIncludeVat ? ttc : ttc - vatInside(ttc, rate)) }];
}

/** The invoices a payment can be recorded on. */
export const payable = (rows: readonly FolderInvoice[]) => rows.filter((i) => i.state !== 'draft' && (i.owedCentimes ?? 0) > 0);
