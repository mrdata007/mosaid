// Ventes › Clients — record (contacts.md K-10 company / K-11 person form, the partner form the Ventes
// catalogue points to). Backed by customers.get (the row + counters + the latest Checker status),
// customers.update (partners.edit, only the changed keys) and customers.create (no picture: the API stores
// a placeholder; no photos of people by construction, verdict V4 §6). Legal fields (raison sociale, ICE, IF,
// RC + ville du RC, patente, adresse, ville, société / particulier) go to the Checker: the database opens a check on a create and on
// every change of them, exactly as from the phones; the toast says so.
import { customersCreate, customersGet, customersUpdate, fiscalCustomerSet, legalIdProblem, type LegalIdKind, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { legacyHintText, legalIdHintText, rcCityWarningText } from '../../i18n/legal-id-text';
import { fiscalChoice, fiscalOf, type FiscalChoice } from '../parametres/legal';
import type { LabelKey } from '../registry';
import type { FieldDef, FormAction, FormDef, Option, SmartButton } from '../../views/form/types';
import { termsNote } from './wholesale/credit';
import { CustomerMailPanel } from './CustomerMailPanel';
import { CustomerPortalPanel } from './CustomerPortalPanel';
import { CustomerCreditPanel } from './wholesale/CustomerCreditPanel';
import { CustomerHoldAction, CustomerHoldLabel, CustomerHoldNotice } from './wholesale/CreditHold';
import { CustomerSalesPanel } from './wholesale/CustomerSalesPanel';
import { INVOICE_PATH, listWith, NEEDS, ORDER_PATH, PROJECT_LIST_PATH, QUOTE_PATH } from './links';
import { normalizeNumberText } from '../../views/form/parse';
import { shareRecord } from '../../views/form/share-record';

export type Customer = NonNullable<OpOutput<typeof customersGet>>;

export interface CustomerDraft {
  isNew?: boolean;
  kind: 'company' | 'individual';
  name: string;
  legalName: string;
  ice: string;
  taxId: string;
  tradeRegister: string;
  tradeRegisterCity: string;
  professionalTax: string;
  address: string;
  city: string;
  phone: string;
  paymentTermsDays: string;
  /** What the customer is for the VAT withheld at the source (1614); only on a saved customer. */
  fiscalKind?: FiscalChoice | undefined;
}

const FISCAL_KINDS = ['PRIVATE_ASSUJETTI', 'PUBLIC_ENTITY', 'PUBLIC_COMPANY', 'CREDIT_INSTITUTION', 'INSURER', 'LARGE_CORP_ASSUJETTI'] as const satisfies readonly FiscalChoice[];

const NO_ID = '00000000-0000-4000-8000-000000000000';

function toDraft(rec: Customer | null): CustomerDraft {
  return {
    isNew: rec === null,
    kind: rec && !rec.isCompany ? 'individual' : 'company',
    name: rec?.name ?? '',
    legalName: rec?.legalName ?? '',
    ice: rec?.ice ?? '',
    taxId: rec?.taxId ?? '',
    tradeRegister: rec?.tradeRegister ?? '',
    tradeRegisterCity: rec?.tradeRegisterCity ?? '',
    professionalTax: rec?.professionalTax ?? '',
    address: rec?.address ?? '',
    city: rec?.city ?? '',
    phone: rec?.phone ?? '',
    paymentTermsDays: rec?.paymentTermsDays === null || rec?.paymentTermsDays === undefined ? '' : String(rec.paymentTermsDays),
    ...(rec?.fiscal ? { fiscalKind: fiscalChoice(rec.fiscal) } : {}),
  };
}

const LEGAL = ['legalName', 'ice', 'taxId', 'tradeRegister', 'tradeRegisterCity', 'professionalTax', 'address', 'city'] as const;

/** The four legal ids of the form (contract legal-ids.ts: one rule for forms, zod, SQL and the import). */
const LEGAL_IDS = ['ice', 'taxId', 'tradeRegister', 'professionalTax'] as const satisfies readonly (keyof CustomerDraft & LegalIdKind)[];

/**
 * The line under a legal-id field: the refusal in the screen language (the save is blocked too, validate), else the soft
 * warning of an unusual length (saving is allowed), else for the RC city a missing court city; null = nothing.
 */
export function legalIdFieldHint(d: CustomerDraft, id: LegalIdKind | 'tradeRegisterCity', rec: SavedLegalIds | null = null): string | null {
  if (id === 'tradeRegisterCity') return rcCityWarningText(d.tradeRegister, d.tradeRegisterCity);
  // a value saved before 0197 in another shape, left as it is: a soft line only (the save is not blocked)
  if (isLegacy(d, id, rec)) return legacyHintText();
  return legalIdHintText(id, d[id]);
}

/** The legal ids as saved (customers.get / suppliers.get); null for a new partner. */
export type SavedLegalIds = Partial<Record<LegalIdKind, string | null>>;

/** French reference of common:legalId.legacy (the line shown comes from the catalogue, FR + AR; tests compare with this). */
export const LEGACY_HINT = 'Numéro enregistré avant le contrôle des chiffres : corrigez-le si possible.';

/** The typed value is the saved one (trimmed), and that one breaks today's rule: never blocks the save. */
const isLegacy = (d: CustomerDraft, k: LegalIdKind, rec: SavedLegalIds | null): boolean =>
  rec !== null && d[k].trim() === (rec[k] ?? '').trim() && legalIdProblem(k, d[k].trim()) !== null;

/**
 * Field errors of the legal ids (the hard rule only; an unusual length is a warning, not an error). A value
 * unchanged from the saved record is not checked (a partner from before 0197 with a free-text IF can still
 * save a phone change; the form sends only changed keys, so the server never sees it either).
 */
export function legalIdErrors(d: CustomerDraft, rec: SavedLegalIds | null = null): Record<string, 'invalidNumber'> {
  const e: Record<string, 'invalidNumber'> = {};
  for (const k of LEGAL_IDS) if (!isLegacy(d, k, rec) && legalIdProblem(k, d[k].trim()) !== null) e[k] = 'invalidNumber';
  return e;
}

/** customers.create input from a new draft: the name, and only the legal / contact keys that were filled (D5: company legalName defaults to name). */
export function createInput(d: CustomerDraft) {
  const name = d.name.trim();
  const legal: Record<string, string | number | boolean | null> = { isCompany: d.kind === 'company' };
  for (const k of [...LEGAL, 'phone'] as const) {
    const v = d[k].trim();
    if (v !== '') legal[k] = v;
  }
  if (d.kind === 'company' && !legal.legalName && name !== '') legal.legalName = name;
  if (d.paymentTermsDays.trim() !== '') legal.paymentTermsDays = Number(normalizeNumberText(d.paymentTermsDays));
  return { name, legal };
}

/** The Checker line above the sheet: waiting / rejected say so; approved and "never checked" say nothing. */
export function checkBanner(r: Customer): { tone: 'warning' | 'danger'; labelKey: LabelKey } | null {
  if (r.checkStatus === 'waiting') return { tone: 'warning', labelKey: 'ventes:clientForm.check.waiting' };
  if (r.checkStatus === 'rejected') return { tone: 'danger', labelKey: 'ventes:clientForm.check.rejected' };
  return null;
}

/**
 * "Ventes N" / "Factures N" (K-10), from the server's counts; null (no sales.view) = not drawn. L7: each opens
 * its list on this customer (q=customer:<name>: the lists' customer search, a "contains" on the server), and
 * "Devis" / "Projets" (no count in customers.get: the label alone) open the quotes (every quote, not only
 * "Mes devis") and the projects (projects.list searches a customer too).
 */
export function customerSmartButtons(r: Customer): SmartButton[] {
  const sales = r.salesCount !== null;
  return [
    ...(sales ? [{ id: 'quotes', labelKey: 'ventes:clientForm.smart.quotes' as const, count: null, icon: 'document' as const, fit: true, to: listWith(QUOTE_PATH, 'customer', r.name, true), needs: NEEDS.sales }] : []),
    ...(sales ? [{ id: 'sales', labelKey: 'ventes:clientForm.smart.sales' as const, count: r.salesCount, icon: 'sales' as const, to: listWith(ORDER_PATH, 'customer', r.name), needs: NEEDS.sales }] : []),
    ...(r.invoiceCount !== null ? [{ id: 'invoices', labelKey: 'ventes:clientForm.smart.invoices' as const, count: r.invoiceCount, icon: 'invoice' as const, to: listWith(INVOICE_PATH, 'customerId', r.id) + '&f=posted', needs: NEEDS.sales }] : []),
    { id: 'projects', labelKey: 'ventes:clientForm.smart.projects', count: null, icon: 'document', fit: true, to: listWith(PROJECT_LIST_PATH, 'customer', r.name), needs: NEEDS.projects },
  ];
}
const text = (s: string): string | null => (s.trim() === '' ? null : s.trim());
const days = (s: string): number | null => (s.trim() === '' ? null : Number(normalizeNumberText(s)));

/** Only the keys that changed (customers.update: an absent key = unchanged; a legal change opens a check). */
export function changedFields(d: CustomerDraft, rec: Customer) {
  const before = toDraft(rec);
  const out: Record<string, string | number | boolean | null> = {};
  if (d.name.trim() !== before.name) out.name = d.name.trim();
  if (d.kind !== before.kind) out.isCompany = d.kind === 'company';
  for (const k of [...LEGAL, 'phone'] as const) {
    const next = text(d[k]);
    if ((next ?? '') !== (text(before[k]) ?? '')) out[k] = next;
  }
  if (d.paymentTermsDays.trim() !== before.paymentTermsDays) out.paymentTermsDays = days(d.paymentTermsDays);
  return out;
}

/** True when the change goes to the Checker (the database's legal keys, 0024 _partner_update). */
export const touchesLegal = (fields: Record<string, unknown>): boolean => [...LEGAL, 'isCompany'].some((k) => k in fields);

const kindOptions = (): Option[] => [
  { value: 'individual', label: i18n.t('clientForm.individual', { ns: 'ventes' }) },
  { value: 'company', label: i18n.t('clientForm.company', { ns: 'ventes' }) },
];

const char = (id: keyof CustomerDraft, labelKey: FieldDef<CustomerDraft, Customer>['labelKey']): FieldDef<CustomerDraft, Customer> => ({
  id,
  labelKey,
  widget: 'char',
  get: (d) => d[id],
  set: (d, v) => ({ ...d, [id]: String(v) }),
});

/** A legal-id field: the shared rule's refusal or warning under it. */
const legalId = (id: LegalIdKind | 'tradeRegisterCity', labelKey: FieldDef<CustomerDraft, Customer>['labelKey']): FieldDef<CustomerDraft, Customer> => ({
  ...char(id, labelKey),
  hintAlways: true, // a warning or the record's data: stays written under the field (not behind the "i")
  useHint: (d, rec) => legalIdFieldHint(d, id, rec),
  // FW4 (MOS-UI-003): digits keyboard on a phone; an ICE is exactly 15 digits, so nothing longer can be typed
  ...(id === 'tradeRegisterCity' ? {} : { inputMode: 'numeric' as const, ownErrorText: true }),
  ...(id === 'ice' ? { maxLength: 15 } : {}),
});

const EDIT = ['partners.edit'] as const;

// Start with the new form's defaults, including empty legal IDs, certificate and phone.
export function duplicatePartner<D extends CustomerDraft>(source: Pick<Customer, 'isCompany' | 'address' | 'city' | 'paymentTermsDays'>, base: D): D {
  return {
    ...base, isNew: true, kind: source.isCompany ? 'company' : 'individual',
    address: source.address ?? '', city: source.city ?? '',
    paymentTermsDays: source.paymentTermsDays == null ? '' : String(source.paymentTermsDays),
  };
}

export function partnerGear<R extends { name: string; active: boolean }>(r: R, setActive: NonNullable<FormAction<R>['run']>): FormAction<R>[] {
  if (!r.active) return [
    { id: 'unarchive', labelKey: 'ventes:clientForm.actions.unarchive', needs: EDIT, run: setActive },
    shareRecord<R>(),
  ];
  return [
    { id: 'archive', labelKey: 'ventes:clientForm.actions.archive', needs: EDIT, run: setActive },
    { id: 'duplicate', labelKey: 'ventes:clientForm.actions.duplicate', opens: 'duplicate', needs: EDIT },
    shareRecord<R>(),
    {
      id: 'delete', labelKey: 'ventes:clientForm.actions.delete', needs: EDIT, destructive: true,
      confirm: {
        titleKey: 'views:actionsMenu.removePartner', bodyKey: 'views:actionsMenu.keepPartner',
        confirmKey: 'ventes:clientForm.actions.archive', values: (x) => ({ name: x.name }),
      },
      run: setActive,
    },
  ];
}

/**
 * FW2 (MOS-UX-011): an invoice is confirmed only with the customer's address (invoice_mention_rules buyer.address,
 * every customer) and, for a company, its ICE (buyer.ice, business customers only: 0654). Said under the empty field.
 */
export function invoiceNeedText(d: Pick<CustomerDraft, 'kind' | 'address' | 'ice'>, field: 'address' | 'ice'): string | null {
  if (field === 'address') return d.address.trim() === '' ? i18n.t('quickClient.needed.address', { ns: 'ventes' }) : null;
  return d.kind === 'company' && d.ice.trim() === '' ? i18n.t('quickClient.needed.ice', { ns: 'ventes' }) : null;
}

export const CLIENT_FORM: FormDef<Customer, CustomerDraft> = {
  key: 'ventes.clients.form',
  editNeeds: EDIT,
  useRecord(id) {
    const q = useOp(customersGet, { customerId: id ?? NO_ID, withFiscal: true }, { enabled: id !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  banner: checkBanner,
  // 0186: the red "Bloqué (crédit)" strip (reason, since, who; Débloquer for credit.manage)
  notice: CustomerHoldNotice,
  smartButtons: customerSmartButtons,
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'customer', recordId: r.id }),
  title: (r) => r?.name ?? null,
  toDraft,
  duplicate: duplicatePartner,
  validate(d, rec) {
    const e: Record<string, 'required' | 'invalidNumber'> = legalIdErrors(d, rec);
    if (!d.name.trim()) e.name = 'required';
    const n = d.paymentTermsDays.trim();
    if (n !== '' && !/^\d{1,4}$/.test(normalizeNumberText(n))) e.paymentTermsDays = 'invalidNumber';
    return e;
  },
  async save(client, d, rec) {
    if (!rec) return (await client.callOp(customersCreate, createInput(d))).id;
    const fields = changedFields(d, rec);
    if (Object.keys(fields).length > 0) await client.callOp(customersUpdate, { customerId: rec.id, fields });
    // PIN; asked only when the type changed. A large company withholds whatever its turnover: none is kept.
    if (rec.fiscal && d.fiscalKind && d.fiscalKind !== fiscalChoice(rec.fiscal)) {
      await client.callOp(fiscalCustomerSet, {
        id: rec.id, ...fiscalOf(d.fiscalKind, rec.fiscal.publicProcurement),
        turnoverCentimes: d.fiscalKind === 'LARGE_CORP_ASSUJETTI' ? null : rec.fiscal.turnoverCentimes,
      });
    }
    return rec.id;
  },
  // the form sends no event id: here duplicate_partner is always the ICE of another customer (a namesake may be created)
  saveErrorKeys: { duplicate_partner: 'ventes:clientForm.errors.duplicate_partner', invalid_event: 'ventes:clientForm.errors.invalid_event' },
  // a new customer always opens a Checker check (the database's rule for a create)
  savedKey: (d, rec) => (!rec ? 'ventes:clientForm.createdToChecker' : touchesLegal(changedFields(d, rec)) ? 'ventes:clientForm.savedToChecker' : null),
  canEdit: (r) => r === null || r.active,
  status: () => '',
  steps: [],
  extraSteps: [],
  actions: () => [],
  gear(r) {
    if (!r) return [];
    const actions = partnerGear(r, (c, x) => c.callOp(customersUpdate, { customerId: x.id, fields: { active: !r.active } }));
    // 0186: Bloquer le client, or Débloquer le client while on hold (reason, then the PIN); credit.manage only
    const hold: FormAction<Customer> = { id: 'creditHold', labelKey: 'ventes:credit.hold.hold', labelAs: CustomerHoldLabel, needs: ['credit.manage'], dialog: CustomerHoldAction };
    actions.splice(1, 0, hold);
    return actions;
  },
  // A-16: a visible "Nom" above the name box, so the example inside it is not the only label
  titleLabelKey: 'ventes:clientForm.name',
  topRadio: {
    id: 'kind',
    labelKey: 'ventes:clientForm.kind',
    widget: 'selection',
    get: (d) => d.kind,
    set: (d, v) => {
      const kind = v === 'individual' ? 'individual' : 'company';
      const fillLegal = Boolean(d.isNew) && kind === 'company' && d.legalName.trim() === '' && d.name.trim() !== '';
      return { ...d, kind, ...(fillLegal ? { legalName: d.name.trim() } : {}) };
    },
    useOptions: kindOptions,
  },
  titleField: {
    id: 'name',
    labelKey: 'ventes:clientForm.name',
    widget: 'char',
    required: true,
    placeholderKey: 'ventes:clientForm.namePlaceholder',
    get: (d) => d.name,
    set: (d, v) => {
      const name = String(v);
      const syncLegal = Boolean(d.isNew) && d.kind === 'company' && (d.legalName.trim() === '' || d.legalName === d.name);
      return { ...d, name, ...(syncLegal ? { legalName: name } : {}) };
    },
  },
  picture: (d) => (d.kind === 'company' ? 'company' : 'person'),
  left: [
    // FW2 (MOS-UX-011): what an invoice will ask for is said here, when the card is made (never required to save)
    { ...char('address', 'ventes:clientForm.address'), hintAlways: true, useHint: (d) => invoiceNeedText(d, 'address') },
    char('city', 'ventes:clientForm.city'),
    { ...legalId('ice', 'ventes:clientForm.ice'), useHint: (d, rec) => legalIdFieldHint(d, 'ice', rec) ?? invoiceNeedText(d, 'ice') },
    legalId('taxId', 'ventes:clientForm.taxId'),
    legalId('tradeRegister', 'ventes:clientForm.tradeRegister'),
    legalId('tradeRegisterCity', 'ventes:clientForm.tradeRegisterCity'),
    legalId('professionalTax', 'ventes:clientForm.professionalTax'),
    char('legalName', 'ventes:clientForm.legalName'),
  ],
  right: [
    { ...char('phone', 'ventes:clientForm.phone'), widget: 'phone' },
    // GW2c: terms over 120 days -> a note sending the person to the accountant (no rule of law in the code)
    {
      ...char('paymentTermsDays', 'ventes:clientForm.paymentTerms'),
      hintAlways: true,
      ownErrorText: (d) => normalizeNumberText((d.paymentTermsDays ?? '').trim()).startsWith('-'),
      useHint: (d) => (normalizeNumberText((d.paymentTermsDays ?? '').trim()).startsWith('-') ? i18n.t('clientForm.negativeDays', { ns: 'ventes' }) : termsNote(d.paymentTermsDays ?? '')),
      hintStyle: 'note',
    },
    // the supplier form takes these fields too: a supplier has no `fiscal`, the field is not drawn there
    {
      id: 'fiscalKind',
      labelKey: 'ventes:clientForm.fiscalKind',
      widget: 'selection',
      needs: ['sales.manage'],
      hidden: (r) => !r?.fiscal,
      get: (d) => d.fiscalKind,
      set: (d, v) => (v ? { ...d, fiscalKind: v as FiscalChoice } : d),
      useOptions: (d) => [...FISCAL_KINDS, ...(d.fiscalKind && !(FISCAL_KINDS as readonly string[]).includes(d.fiscalKind) ? [d.fiscalKind] : [])].map((value) => ({
        value, label: i18n.t(`clientForm.fiscalKinds.${value}`, { ns: 'ventes' }),
      })),
    },
  ],
  // GW2 (V-45) + GW3: tab Ventes & Achats = Vendeur, Zone, Note de visite, then the customer's price list and
  // prices (sale_prices.view); GW2c: tab Comptabilité = the credit limits and the credit card (payments.view)
  tabs: [
    { id: 'sales', labelKey: 'ventes:wholesale.customer.tab', when: (r) => r !== null, panel: CustomerSalesPanel },
    { id: 'accounting', labelKey: 'ventes:credit.tab', when: (r) => r !== null, needs: ['payments.view'], panel: CustomerCreditPanel },
    // Automatic e-mails (2026-11-20): the address, language and opt-out (customers.get_mail / set_mail).
    { id: 'mail', labelKey: 'ventes:mail.tab', when: (r) => r !== null, needs: ['partners.view'], panel: CustomerMailPanel },
    // W5-7 Customer portal: invited contacts, large-text confirmation card, revoke, last visit.
    { id: 'portal', labelKey: 'ventes:portal.tab', when: (r) => r !== null, needs: ['portal.manage'], panel: CustomerPortalPanel },
  ],
};
