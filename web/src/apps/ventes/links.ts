// Where the sales / money / purchase records open, and the rights each screen needs (the action's `needs`
// in the registry plus its app's), so a smart button the person may not follow is drawn without a link
// (FormView: linkAllowed). Several records = their list with one search facet (the URL's q=field:text,
// views/url-state.ts); the lists cannot filter on an order or a payment (no such search field on the
// server: deliveries.list / invoices.list / bills.list / payments.list search a partner or one number),
// so "several" opens the partner's list: a wider list that holds them all, never a narrower one.
import type { SmartButton } from '../../views/form/types';
import type { PermissionCode } from '../permissions';
import type { LabelKey } from '../registry';
import { INVOICE_PATH, ORDER_PATH } from './factures.logic';

export { INVOICE_PATH, ORDER_PATH };
export const QUOTE_PATH = '/a/ventes/devis';
/** Inventaire › Livraisons: the app needs stock.view_movements, the action sales.view. */
export const DELIVERY_PATH = '/a/inventaire/livraisons';
export const CREDIT_NOTE_PATH = '/a/comptabilite/avoirs';
export const PAYMENT_PATH = '/a/comptabilite/paiements';
export const SUPPLIER_PAYMENT_PATH = '/a/comptabilite/paiements-fournisseurs';
export const CUSTOMER_PATH = '/a/comptabilite/clients';
export const SUPPLIER_PATH = '/a/comptabilite/fournisseurs';
export const BILL_PATH = '/a/comptabilite/factures-fournisseurs';
/** FW1 (MOS-UX-018): where the owner switches official invoicing on (Comptabilité › Configuration › Paramètres). */
export const INVOICING_SWITCH_PATH = '/a/comptabilite/parametres';
/** Achats › Demandes de prix: every purchase order whatever its state (Bons de commande hides drafts). */
export const PURCHASE_ORDER_LIST_PATH = '/a/achats/demandes';
export const PROJECT_LIST_PATH = '/a/projet/projets';

export const NEEDS = {
  sales: ['sales.view'],
  deliveries: ['stock.view_movements', 'sales.view'],
  payments: ['payments.view'],
  supplierPayments: ['supplier_payments.view'],
  customers: ['partners.view', 'sales.view'],
  suppliers: ['partners.view', 'purchases.view'],
  purchases: ['purchases.view'],
  projects: [],
} as const satisfies Record<string, readonly PermissionCode[]>;

/**
 * L6: "Paiement" / "Paiements N" on an invoice or a bill, from its allocations still in force (released ones
 * no longer pay it). One payment opens it; several open the partner's payments. None (or no payments.view:
 * the server sends no allocation) = no button.
 */
export function paymentsButton(
  payments: readonly { paymentId: string; released: boolean }[],
  o: { base: string; partner: string | null; needs: readonly PermissionCode[]; oneKey: LabelKey; manyKey: LabelKey },
): SmartButton[] {
  const ids = [...new Set(payments.filter((p) => !p.released).map((p) => p.paymentId))];
  if (ids.length === 0) return [];
  const to = ids.length === 1 ? recordPath(o.base, ids[0]!) : o.partner ? listWith(o.base, 'partner', o.partner) : o.base;
  return [{ id: 'payments', labelKey: ids.length === 1 ? o.oneKey : o.manyKey, count: ids.length, icon: 'inout', fit: true, to, needs: o.needs }];
}

/** One record's screen. */
export const recordPath = (base: string, id: string) => `${base}/${encodeURIComponent(id)}`;

/**
 * A list with one search facet (e.g. supplier:Atlas). allFilters: the list's default filters are dropped
 * (f= empty), e.g. the quotes list whose default "Mes devis" would hide the others' quotes.
 */
export function listWith(base: string, field: string, text: string, allFilters = false): string {
  const q = new URLSearchParams();
  if (allFilters) q.set('f', '');
  q.set('q', `${field}:${text}`);
  return `${base}?${q.toString()}`;
}
