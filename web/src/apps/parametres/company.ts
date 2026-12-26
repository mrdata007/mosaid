// Paramètres › Utilisateurs & Sociétés › Sociétés (catalogue P-20 list, P-21 form). One company per account: the
// list holds me.company. The form reads and writes the legal details (0106: company.legal_get /
// company.set_legal_details, company.edit, PIN again): raison sociale, forme juridique (the server's fixed list),
// capital, ICE, IF, RC + ville du tribunal, patente / TP, CNSS, adresse, ville, téléphone, e-mail, banque, RIB. The
// same checks as the server, said in French under each field; a real change goes to the Checker ('company_legal'
// check, needed before invoicing live), the banner and the toast say so. No client event: the same values again
// change nothing (replay-safe by value).
import { companyLegalGet, companySetLegalDetails, fiscalCompanySet, LEGAL_FORMS, LEGAL_ID_KINDS, meCompany, type LegalIdKind, type OpOutput } from '@erp/contract';
import { createElement, useMemo } from 'react';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { legalIdWarningText } from '../../i18n/legal-id-text';
import type { FieldDef, FormDef, Option } from '../../views/form/types';
import { SelfApproveNotice } from '../../views/form/SelfApproveNotice';
import { defineLocalList, type ColumnDef } from '../../views/list/types';
import type { LabelKey } from '../registry';
import { CompanyMetadata } from './company-metadata';
import { asChange, changeNeeded, changeOptions } from '../comptabilite/certificate-change';
import { companyCertificate, fiscalInput, fiscalProblems, legalInput, legalProblem, legalProblems, toCompanyDraft, toLegalDraft, type CompanyDraft, type CompanyLegal, type LegalDraft, type LegalProblem } from './legal';

export type Company = OpOutput<typeof meCompany>;
export type CompanyRecord = Company & { legal: CompanyLegal };
const k = (s: string) => `parametres:company.${s}` as LabelKey;
const EDIT = ['company.edit'] as const;

export const COMPANIES_LIST = defineLocalList<typeof meCompany, Company>({
  op: meCompany,
  key: 'parametres.companies.list',
  rowId: (c) => c.id,
  columns: [
    { id: 'handle', labelKey: k('columns.handle'), widget: 'handle', value: () => null, width: 33, stub: true },
    { id: 'name', labelKey: k('columns.name'), widget: 'text', value: (c) => c.name, width: 419 },
    { id: 'partner', labelKey: k('columns.partner'), widget: 'text', value: () => null, width: 294, stub: true },
    { id: 'branches', labelKey: k('columns.branches'), widget: 'text', value: () => null, grow: true, stub: true },
  ] satisfies ColumnDef<Company>[],
  page: (c) => ({ rows: [c], total: 1 }),
  search: { filters: [], groupBys: [], searchFields: [], defaultFilters: [], maxGroupBys: 1 },
  sortFields: [],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: true,
});

function useCompany(id: string | null) {
  const q = useOp(meCompany, {}, { enabled: id !== null });
  const legal = useOp(companyLegalGet, { withFiscal: true }, { enabled: id !== null });
  const data = useMemo(() => {
    if (id === null || q.data === undefined) return undefined;
    if (q.data.id !== id) return null;
    return legal.data === undefined ? undefined : { ...q.data, legal: legal.data };
  }, [id, q.data, legal.data]);
  return {
    data,
    isPending: q.isPending || legal.isPending,
    error: q.error ?? legal.error,
    refetch: () => {
      void q.refetch();
      void legal.refetch();
    },
  };
}

/** The French sentence of a field's problem (the server's rule). */
export function problemText(p: LegalProblem): string {
  const t = (key: Exclude<LegalProblem['key'], 'digits'> | 'digits' | 'digitsExact', o: Record<string, number> = {}) => i18n.t(`company.problems.${key}`, { ns: 'parametres', ...o });
  if (p.key === 'digits') return p.min === p.max ? t('digitsExact', { max: p.max }) : t('digits', { min: p.min, count: p.max });
  if (p.key === 'tooLong') return t('tooLong', { max: p.max });
  return t(p.key);
}

/** The Checker line above the sheet: waiting / refused say so; otherwise the note that a change goes to the Checker. */
export function legalBanner(r: CompanyRecord): { tone: 'info' | 'warning' | 'danger'; labelKey: LabelKey } {
  if (r.legal.checkStatus === 'waiting') return { tone: 'warning', labelKey: k('banner.waiting') };
  if (r.legal.checkStatus === 'rejected') return { tone: 'danger', labelKey: k('banner.rejected') };
  return { tone: 'info', labelKey: k('banner.toChecker') };
}

/** Hook: the server's fixed list of legal forms (plus the stored one if it is older and not in it). */
function useLegalFormOptions(): Option[] {
  const current = useOp(companyLegalGet, { withFiscal: true }).data?.legalForm ?? '';
  return useMemo(() => legalFormOptions(current), [current]);
}

export const legalFormOptions = (current: string): Option[] => {
  const list: string[] = [...LEGAL_FORMS];
  // a form typed before 0106 that is not in the list is still shown as stored
  if (current && !list.includes(current)) list.push(current);
  return list.map((x) => ({ value: x, label: x }));
};

type F = FieldDef<CompanyDraft, CompanyRecord>;
const field = (id: keyof LegalDraft, extra: Partial<F> = {}): F => ({
  id,
  labelKey: k(`fields.${id}`),
  widget: 'char',
  get: (d) => d[id],
  set: (d, v) => ({ ...d, [id]: typeof v === 'string' ? v : '' }),
  // the server's rule, in French, as soon as the typed value breaks it; else (ICE / IF / RC / patente) the soft
  // warning of an unusual length (legal-ids.ts: saving stays allowed)
  hintAlways: true, // a warning or the record's data: stays written under the field (not behind the "i")
  useHint: (d) => {
    const p = legalProblem(d, id);
    if (p) return problemText(p);
    return (LEGAL_ID_KINDS as readonly string[]).includes(id) ? legalIdWarningText(id as LegalIdKind, d[id]) : null;
  },
  // FW4 (MOS-UI-003): the numbers are typed on a digits keyboard. No maxLength here: this sheet says "les espaces ne
  // comptent pas" (an ICE typed in groups of digits is accepted), and a limit of 15 would cut it silently.
  ...((LEGAL_ID_KINDS as readonly string[]).includes(id) || id === 'cnssNumber' ? { inputMode: 'numeric' as const } : {}),
  ...extra,
});

// 1614: what the company is for the VAT withheld at the source, and its own tax certificate (fiscal.set_company)
const FISCAL_KINDS = ['PRIVATE_ASSUJETTI', 'PUBLIC_ENTITY', 'PUBLIC_COMPANY', 'CREDIT_INSTITUTION', 'INSURER', 'OTHER'] as const;
const noFiscal = (r: CompanyRecord | null) => !r?.legal.fiscal;
const FISCAL_FIELDS: F[] = [
  {
    id: 'fiscalKind', labelKey: k('fields.fiscalKind'), widget: 'selection', hidden: noFiscal,
    get: (d) => d.fiscalKind,
    set: (d, v) => (v ? { ...d, fiscalKind: v as CompanyDraft['fiscalKind'] } : d),
    useOptions: (d) => [...FISCAL_KINDS, ...(d.fiscalKind && !(FISCAL_KINDS as readonly string[]).includes(d.fiscalKind) ? [d.fiscalKind] : [])].map((value) => ({
      value, label: i18n.t(`company.fiscalKinds.${value}`, { ns: 'parametres' }),
    })),
  },
  {
    id: 'turnover', labelKey: k('fields.turnover'), widget: 'money', hidden: noFiscal,
    get: (d) => d.turnover, set: (d, v) => ({ ...d, turnover: String(v ?? '') }),
    hintAlways: true, useHint: () => i18n.t('company.turnoverHint', { ns: 'parametres' }),
  },
  {
    id: 'arfIssuedOn', labelKey: k('fields.arfIssuedOn'), widget: 'date', hidden: noFiscal,
    get: (d) => d.arfIssuedOn, set: (d, v) => ({ ...d, arfIssuedOn: typeof v === 'string' ? v : null, arfChange: null }),
  },
  {
    id: 'arfChange', labelKey: k('fields.arfChange'), widget: 'selection', hidden: noFiscal,
    get: (d) => d.arfChange, set: (d, v) => ({ ...d, arfChange: asChange(v) }),
    useHidden: (d, r) => !changeNeeded(companyCertificate(d, r?.legal ?? null)),
    useOptions: (d) => changeOptions({ saved: d.arfSaved, typed: d.arfIssuedOn, wasRecorded: false }, (value) => i18n.t(`company.arfChange.${value}`, { ns: 'parametres' })),
  },
];

/** A blocking key no field draws (views/form/widgets.tsx): the save is refused, the field's own line says why. */
const blockKey = (field: string) => `${field}!`;

function CompanyLegalSelfApproveNotice({ rec }: { rec: CompanyRecord }) {
  return createElement(SelfApproveNotice, {
    subjectType: 'company_legal',
    subjectId: rec.id,
    checkStatus: rec.legal.checkStatus,
    expectedRev: rec.legal.legalRev,
  });
}

export const COMPANY_FORM: FormDef<CompanyRecord, CompanyDraft> = {
  key: 'parametres.companies.form',
  createStub: true,
  editNeeds: EDIT,
  useRecord: useCompany,
  recordId: (c) => c.id,
  title: (c) => c?.name ?? null,
  titleLabelKey: k('fields.name'),
  toDraft: (c) => toCompanyDraft(c?.legal ?? null),
  // UI sweep A (2026-12-11): the line under a field already says why ("Il faut exactement 15 chiffres"); a second generic
  // "Nombre invalide" under it said the same twice. The save stays blocked through a "<field>!" key (views/form/widgets.tsx),
  // the field's own line is then drawn as the error.
  validate: (d, rec) => ({ ...Object.fromEntries(Object.keys(legalProblems(d)).map((f) => [blockKey(f), 'invalidNumber' as const])), ...fiscalProblems(d, rec?.legal ?? null) }),
  async save(client, d, rec) {
    if (!rec) throw new Error('one company per account');
    const input = legalInput(d, toLegalDraft(rec.legal));
    if (input) await client.callOp(companySetLegalDetails, input);
    const fiscal = fiscalInput(d, rec.id, rec.legal);
    if (fiscal) await client.callOp(fiscalCompanySet, fiscal);
    return rec.id;
  },
  saveErrorKeys: { invalid_ice: k('errors.invalidIce'), invalid_amount: k('errors.invalidAmount'), invalid_event: k('errors.invalidEvent'), forbidden_role: k('errors.forbidden') },
  savedKey: (d, rec) => (rec && legalInput(d, toLegalDraft(rec.legal)) ? k('savedToChecker') : null),
  canEdit: (c) => c !== null,
  status: () => '',
  steps: [],
  extraSteps: [],
  actions: () => [],
  banner: legalBanner,
  notice: CompanyLegalSelfApproveNotice,
  photo: () => null,
  left: [
    field('legalName'),
    { ...field('legalForm'), widget: 'selection', useOptions: useLegalFormOptions, set: (d, v) => ({ ...d, legalForm: typeof v === 'string' ? v : '' }), useHint: () => null },
    field('capital', { suffix: () => 'DH' }),
    field('ice'),
    field('taxId'),
    field('tradeRegister'),
    field('tradeRegisterCity'),
    field('professionalTax'),
    field('cnssNumber'),
  ],
  right: [field('address'), field('city'), field('phone'), field('email'), field('bankName'), field('bankAccount'), ...FISCAL_FIELDS],
  tabs: [
    { id: 'general', labelKey: k('tabs.general'), panel: CompanyMetadata },
    { id: 'branches', labelKey: k('tabs.branches'), stub: true, left: [], right: [] },
  ],
};
