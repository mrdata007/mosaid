// Paramètres › Utilisateurs & Sociétés › Sociétés (catalogue P-20 list, P-21 form). One company per account: the
// list holds me.company. The legal details (raison sociale, forme, capital, ICE, IF, RC, patente, CNSS, adresse,
// téléphone, e-mail, banque, RIB) live in the database (company_legal_details, app.set_company_legal_details, with
// the Checker's 'company_legal' check) but no op reads or writes them yet (gaps P-00): the form shows the name and
// the switches' home (Comptabilité / Ventes Paramètres), the legal fields are drawn in the replica build only.
import { meCompany, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import type { FieldDef, FormDef } from '../../views/form/types';
import { defineLocalList, type ColumnDef } from '../../views/list/types';
import type { LabelKey } from '../registry';

export type Company = OpOutput<typeof meCompany>;
const k = (s: string) => `parametres:company.${s}` as LabelKey;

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
  const data = id === null || q.data === undefined ? undefined : q.data.id === id ? q.data : null;
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

/** A legal field of P-21 the ops cannot read yet: drawn in the replica build only, never a made-up value. */
const legal = (id: string): FieldDef<Record<string, never>, Company> => ({ id, labelKey: k(`fields.${id}`), widget: 'char', get: () => null, stub: true });

export const COMPANY_FORM: FormDef<Company, Record<string, never>> = {
  key: 'parametres.companies.form',
  createStub: true,
  useRecord: useCompany,
  recordId: (c) => c.id,
  title: (c) => c?.name ?? null,
  titleLabelKey: k('fields.name'),
  toDraft: () => ({}),
  validate: () => ({}),
  save: (_c, _d, rec) => Promise.resolve(rec?.id ?? ''),
  canEdit: () => false,
  status: () => '',
  steps: [],
  extraSteps: [],
  actions: () => [],
  banner: () => ({ tone: 'info', labelKey: k('banner.legalLater') }),
  photo: () => null,
  left: [legal('address'), legal('ice'), legal('taxId'), legal('tradeRegister'), legal('professionalTax'), legal('cnss')],
  right: [legal('phone'), legal('email'), legal('bank'), legal('rib')],
  tabs: [
    { id: 'general', labelKey: k('tabs.general'), left: [], right: [] },
    { id: 'branches', labelKey: k('tabs.branches'), stub: true, left: [], right: [] },
  ],
};
