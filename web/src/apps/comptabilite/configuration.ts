// Comptabilité › Configuration: Paramètres (catalogue C-60, Comptabilité block) and Taxes (C-67).
// Live: the two OWNER switches of invoicing (0035 / A3): "Facturation en service" (company.set_invoicing_live:
// on starts legal numbering; refused while a required mention is not verified) and the printed invoice number
// format (company.set_invoice_number_format; locked once invoicing is live or an invoice is numbered). Both ask
// the PIN (step-up) and only the owner may change them (me.company.isOwner; the database refuses anyone else):
// everybody else sees them disabled with a plain note. The VAT rates box here is read only; the Taxes list below
// adds / renames / (de)activates them (vat.save_rate, company.edit, PIN).
// 0727 (GA-01 phase 1): "TVA sur les achats", the owner's answer to "Votre société récupère-t-elle la TVA sur ses
// achats ?" (company.set_cost_basis, owner + PIN): Oui = stock and costs without VAT ('ht'), Non = with VAT ('ttc').
// Editable until the first stock movement; then drawn read only with a line saying a later switch is a separate
// tool. Warnings under it: a 'ttc' company that charges VAT on its sales (owner only), a deduction prorata below
// 100 % (its non-recoverable part is not in the stock cost yet).
// FW1 (UX audit MOS-UX-003): switching "Facturation en service" on asks first (what becomes final), then the PIN
// (company.set_invoicing_live needs a PIN typed in the last 5 minutes, never the 60-minute business window).
// 2026-12-22: under the number format, the number of the next invoice and the owner's way to choose the first one
// (company.set_invoice_start_number, 1162: possible until an invoice has its number, also once invoicing is live).
// Every other box of C-60 is a stub of the replica build (no such setting in the database).
import { companyInvoiceNumbering, companySetCostBasis, companySetInvoiceNumberFormat, companySetInvoicingLive, meCompany, vatRates, type OpOutput } from '@erp/contract';
import { createElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { defineLocalList, localPage } from '../../views/list/types';
import type { SettingBlock, SettingsDef } from '../../views/settings/types';
import { StartNumberSetting, startNumberShown } from '../invoice-start';
import { printedNumber } from '../invoice-start.logic';
import { useOpenable } from '../links';
import type { LabelKey } from '../registry';
import { isRetiredRate } from '../vat-rates-2026';
import { PARAMETRES as VENTES_PARAMETRES, vatRatesText } from '../ventes/parametres';
import { CostBasisSwitchAction } from './CostBasisSwitchDialog';
import { EditTaxDialog, NewTaxDialog, pct } from './taxes.dialogs';

/** Thrown (nothing sent) when both owner switches changed in one save. */
export const ONE_AT_A_TIME = 'one_at_a_time';

const s = (k: string) => `compta:parametres.${k}` as LabelKey;
const stub = (id: string, on = false) => ({ id, labelKey: s(`boxes.${id}`), ...(on ? { on: true } : {}) });

type BlockedKey =
  | 'parametres.blocked.legalWaiting'
  | 'parametres.blocked.legalRejected'
  | 'parametres.blocked.legalMissing'
  | 'parametres.blocked.mentionsUnverified'
  | 'parametres.blocked.openCheck'
  | 'parametres.blocked.openCompany';

type Company = OpOutput<typeof meCompany>;

/** Renders an invoice numbering template such as `{kind_prefix}-{year}-{number:0000}` into a human example (`FA-2026-0001`). */
export function formatNumberPreview(template: string): string {
  return printedNumber(template, 2026, 1);
}

/** The ready numbering choices; anything else is typed behind "Plus d'options". */
const NUMBER_FORMATS = ['{kind_prefix}-{year}-{number:0000}', '{kind_prefix}/{year}/{number:0000}', '{kind_prefix}-{year}-{number:00000}'] as const;

/**
 * The "TVA sur les achats" box can no longer change once the ledger was switched on (live or paused:
 * ledger_live_basis) or the company has a stock movement (basis_locked). The ledger reason first.
 */
export function costBasisBlock(c: Company | undefined, t: (key: 'parametres.costBasis.locked' | 'parametres.costBasis.ledger') => string): SettingBlock | undefined {
  if (c?.costBasisStatus.ledgerLive) return { message: t('parametres.costBasis.ledger') };
  return c?.costBasisStatus.locked ? { message: t('parametres.costBasis.locked') } : undefined;
}

type CostBasisNoteKey = 'parametres.costBasis.ttcWithVat' | 'parametres.costBasis.prorata';

/** Plain warnings under the box: TTC while charging VAT (owner only, the one who can act), prorata below 100 %. */
export function costBasisNotes(c: Company | undefined, t: (key: CostBasisNoteKey) => string): string[] {
  if (!c) return [];
  const out: string[] = [];
  if (c.isOwner && c.costBasis === 'ttc' && c.costBasisStatus.vatOnSales) out.push(t('parametres.costBasis.ttcWithVat'));
  if (c.costBasisStatus.vatProrataBp < 10000) out.push(t('parametres.costBasis.prorata'));
  return out;
}

function invoicingBlock(c: OpOutput<typeof meCompany> | undefined, open: (path: string | null) => string | null, t: (key: BlockedKey) => string): SettingBlock | undefined {
  if (!c || c.invoicingLive || !c.invoicingStatus) return undefined;
  const st = c.invoicingStatus;
  const companyPath = open(`/a/parametres/societes/${encodeURIComponent(c.id)}`);
  if (st.legalCheckStatus === 'waiting') {
    const checkPath = st.waitingCheckId ? open(`/a/verification/attente?type=company_legal&c=${encodeURIComponent(st.waitingCheckId)}`) : null;
    const linkTo = checkPath ?? companyPath ?? undefined;
    const linkLabel = checkPath ? t('parametres.blocked.openCheck') : companyPath ? t('parametres.blocked.openCompany') : undefined;
    return { message: t('parametres.blocked.legalWaiting'), ...(linkTo && linkLabel ? { linkTo, linkLabel } : {}) };
  }
  if (st.legalCheckStatus === 'rejected') {
    return { message: t('parametres.blocked.legalRejected'), ...(companyPath ? { linkTo: companyPath, linkLabel: t('parametres.blocked.openCompany') } : {}) };
  }
  if (st.legalCheckStatus !== 'approved' || st.missingSellerFields.length > 0) {
    return { message: t('parametres.blocked.legalMissing'), ...(companyPath ? { linkTo: companyPath, linkLabel: t('parametres.blocked.openCompany') } : {}) };
  }
  if (st.mentionsRulesUnverified) {
    return { message: t('parametres.blocked.mentionsUnverified') };
  }
  return undefined;
}

export const PARAMETRES: SettingsDef = {
  key: 'compta.parametres',
  sidebar: VENTES_PARAMETRES.sidebar.map((x) => ({ ...x, selected: x.id === 'comptabilite' || undefined })),
  sections: [
    { id: 'fiscal', labelKey: s('sections.fiscal'), boxes: [{ ...stub('localisation'), checkbox: false }] },
    {
      id: 'taxes',
      labelKey: s('sections.taxes'),
      boxes: [{ id: 'vatRates', labelKey: 'ventes:parametres.boxes.vatRates', text: 'vatRates' }, { ...stub('defaultTaxes'), checkbox: false }, { ...stub('rounding'), checkbox: false }, stub('cashBasis')],
    },
    {
      id: 'invoices',
      labelKey: s('sections.invoices'),
      boxes: [
        {
          id: 'invoicingLive',
          labelKey: s('boxes.invoicingLive'),
          descKey: s('desc.invoicingLive'),
          descAlways: true,
          live: 'invoicingLive',
          ownerOnly: true,
          // FW1 (MOS-UX-003): switching it on is said to be final before anything is sent; then the PIN (a fresh one,
          // api/src/executor.ts ACCOUNT_STEP_UP_OPS)
          confirmOn: {
            titleKey: s('invoicingConfirm.title'),
            bodyKey: s('invoicingConfirm.body'),
            pointKeys: [s('invoicingConfirm.numbers'), s('invoicingConfirm.format'), s('invoicingConfirm.correct'), s('invoicingConfirm.pin')],
            confirmKey: s('invoicingConfirm.confirm'),
            backKey: s('invoicingConfirm.back'),
          },
        },
        { id: 'numberFormat', labelKey: s('boxes.numberFormat'), descKey: s('desc.numberFormat'), descAlways: true, input: 'numberFormat', previewText: formatNumberPreview, presets: NUMBER_FORMATS, checkbox: false, ownerOnly: true },
        stub('postal', true),
        stub('warnings', true),
        stub('amountInWords', true),
      ],
    },
    {
      id: 'purchaseVat',
      labelKey: s('sections.purchaseVat'),
      boxes: [
        {
          id: 'costBasis',
          labelKey: s('boxes.costBasis'),
          descKey: s('desc.costBasis'),
          descAlways: true,
          input: 'costBasis',
          options: [
            { value: 'ht', labelKey: s('costBasis.yes') },
            { value: 'ttc', labelKey: s('costBasis.no') },
          ],
          checkbox: false,
          ownerOnly: true,
        },
      ],
    },
    { id: 'vendorPayments', labelKey: s('sections.vendorPayments'), boxes: [stub('cheques')] },
  ],
  live: {
    needs: ['company.edit'],
    useValues() {
      const { t } = useTranslation('compta');
      const q = useOp(meCompany, {});
      const rates = useOp(vatRates, {});
      const open = useOpenable();
      const invBlock = invoicingBlock(q.data, open, t);
      const basisBlock = costBasisBlock(q.data, t);
      const formatLocked = Boolean(q.data?.invoicingLive);
      const formatBlock = formatLocked ? { message: t('parametres.errors.format_locked') } : undefined;
      // a locked format is shown on the next invoice's number: "0001" would contradict the first number just chosen
      const series = useOp(companyInvoiceNumbering, {});
      return {
        data: q.data ? { invoicingLive: q.data.invoicingLive } : undefined,
        strings: q.data
          ? {
              numberFormat: formatLocked ? printedNumber(q.data.invoiceNumberFormat, series.data?.year ?? 2026, series.data?.nextNumber ?? 1) : q.data.invoiceNumberFormat,
              costBasis: q.data.costBasis,
            }
          : undefined,
        texts: rates.data ? { vatRates: vatRatesText(rates.data) } : undefined,
        blocked: invBlock || basisBlock || formatBlock ? { invoicingLive: invBlock, costBasis: basisBlock, numberFormat: formatBlock } : undefined,
        notes: { costBasis: costBasisNotes(q.data, t) },
        extra: {
          numberFormat: startNumberShown(series) ? createElement(StartNumberSetting, { company: q.data }) : undefined,
          costBasis: createElement(CostBasisSwitchAction, { company: q.data }),
        },
        isOwner: q.data?.isOwner ?? false,
        isPending: q.isPending || rates.isPending,
        error: q.error ?? rates.error,
        refetch: () => {
          void q.refetch();
          void rates.refetch();
        },
      };
    },
    // One owner setting per save (each its own op and PIN): two together could leave a half save (the format
    // kept, invoicing refused). Two or more changed -> nothing is sent and the screen says to save them one at a
    // time (the format first: it is locked once invoicing is live).
    async save(client, changed, changedStrings) {
      const format = changedStrings.numberFormat;
      const live = changed.invoicingLive;
      const basis = changedStrings.costBasis;
      if ([format, live, basis].filter((v) => v !== undefined).length > 1) throw new Error(ONE_AT_A_TIME);
      if (format !== undefined) await client.callOp(companySetInvoiceNumberFormat, { format: format.trim() });
      if (live !== undefined) await client.callOp(companySetInvoicingLive, { on: live });
      if (basis === 'ht' || basis === 'ttc') await client.callOp(companySetCostBasis, { clientEventId: crypto.randomUUID(), basis });
    },
    errorKeys: {
      basis_locked: s('errors.basis_locked'),
      ledger_live_basis: s('errors.ledger_live_basis'),
      format_locked: s('errors.format_locked'),
      invalid_event: s('errors.invalid_event'),
      invalid_input: s('errors.invalid_event'),
      mentions_unverified: s('errors.mentions_unverified'),
      check_required: s('blocked.legalWaiting'),
      missing_mentions: s('blocked.legalMissing'),
      forbidden_role: s('errors.forbidden_role'),
      pin_required: s('errors.pin_required'),
      [ONE_AT_A_TIME]: s('errors.oneAtATime'),
    },
  },
};

// ---- Taxes (C-67): vat.rates; company.edit adds a rate ("Nouveau") and changes one's name / Active ("Modifier") --
// with vat.save_rate (PIN). No delete: a rate used on lines stays, inactive only hides it from new lines. Without
// company.edit the list is read only (no Nouveau, no action).

type Rate = OpOutput<typeof vatRates>[number];

function taxDisplayName(r: Rate): string {
  if (r.rateBp === 0 && r.label === 'Exonéré') return i18n.t('parametres.vatExempt', { ns: 'ventes' });
  if (r.rateBp === 0 && r.label === 'Exonéré (0 %)') {
    return `${i18n.t('parametres.vatExempt', { ns: 'ventes' })} (${pct(0)})`;
  }
  if (!r.label) return pct(r.rateBp);
  if (i18n.dir() === 'rtl' && /[\p{N}.,]+\s*%/u.test(r.label)) {
    return /\p{Script=Arabic}/u.test(r.label)
      ? r.label.replace(/[\p{N}.,]+\s*%/gu, (m) => `\u2066${m}\u2069`)
      : `\u2066${r.label}\u2069`;
  }
  return r.label;
}

const stripBidi = (s: string) => s.replace(/[\u2066-\u2069]/gu, '');
const taxSearchName = (r: Rate) => stripBidi(taxDisplayName(r));

export const TAXES_LIST = defineLocalList<typeof vatRates, Rate>({
  op: vatRates,
  key: 'compta.taxes.list',
  phoneOrder: ['name', 'rate', 'active', 'available'],
  rowId: (r) => String(r.rateBp),
  columns: [
    { id: 'name', labelKey: s('taxes.name'), widget: 'text', value: taxDisplayName, sort: 'name', grow: true },
    // Atelier Bois FIN-05.4: 7 % / 14 % (any rate outside 0 / 10 / 20 %) marked as gone since 2026
    { id: 'rate', labelKey: s('taxes.rate'), widget: 'text', value: (r) => (isRetiredRate(r.rateBp, null) ? i18n.t('parametres.taxes.retiredRate', { ns: 'compta', rate: pct(r.rateBp) }) : pct(r.rateBp)), sort: 'rate', width: 220 },
    { id: 'active', labelKey: 'compta:enabledSetting', widget: 'text', value: (r) => i18n.t(r.active ? 'parametres.taxes.yes' : 'parametres.taxes.no', { ns: 'compta' }), width: 160 },
    { id: 'available', labelKey: 'compta:newEntries', widget: 'text', value: (r) => i18n.t(r.active && !isRetiredRate(r.rateBp, null) ? 'parametres.taxes.yes' : 'parametres.taxes.no', { ns: 'compta' }), width: 200 },
  ],
  search: { filters: [], groupBys: [], searchFields: [{ id: 'name', labelKey: s('taxes.name') }], defaultFilters: [], maxGroupBys: 0 },
  sortFields: ['name', 'rate'],
  defaultSort: { field: 'rate', dir: 'desc' },
  pageSize: 80,
  selectionActions: [{ id: 'edit', labelKey: s('taxes.actions.edit'), stub: false, dialog: EditTaxDialog, needs: ['company.edit'] }],
  actionMenu: [],
  createStub: false,
  createNeeds: ['company.edit'],
  createDialog: NewTaxDialog,
  rowOpens: false,
  page: (all, q) => localPage(
    all,
    q.search ? { ...q, search: { ...q.search, text: stripBidi(q.search.text) } } : q,
    { search: { name: taxSearchName }, sort: { name: taxSearchName, rate: (r) => r.rateBp } },
  ),
});
