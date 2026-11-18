// Ventes › Clients — record (contacts.md K-10 company / K-11 person form, the partner form the Ventes
// catalogue points to). Backed by customers.list (no customers.get op yet: the record is found by paging
// the list, at most SCAN_PAGES pages; missing op in the V4 report) and customers.update (partners.edit).
// Legal fields (raison sociale, ICE, IF, adresse, ville, société / particulier) go to the Checker: the
// database opens a check on every change of them, exactly as from the phones; the toast says so.
// Creating is a stub: customers.create needs a photo path and the web has no picture field yet.
import { customersList, customersUpdate, type OpOutput } from '@erp/contract';
import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '../../api/query';
import { i18n } from '../../i18n';
import type { FieldDef, FormAction, FormDef, Option } from '../../views/form/types';

export type Customer = OpOutput<typeof customersList>['rows'][number];

export interface CustomerDraft {
  kind: 'company' | 'individual';
  name: string;
  legalName: string;
  ice: string;
  taxId: string;
  address: string;
  city: string;
  phone: string;
  paymentTermsDays: string;
}

/** 25 pages of 80 = 2 000 customers (the pilot company has under 200). Replaced by customers.get when it exists. */
export const SCAN_PAGES = 25;

function useCustomer(id: string | null) {
  const client = useApiClient();
  return useQuery({
    queryKey: ['customers.list', 'byId', id],
    enabled: id !== null,
    queryFn: async (): Promise<Customer | null> => {
      for (let page = 0; page < SCAN_PAGES; page++) {
        const answer = await client.callOp(customersList, { filters: [], groupBy: null, search: null, sort: { field: 'created', dir: 'asc' }, offset: page * 80, limit: 80, groupKey: null });
        const hit = answer.rows.find((r) => r.id === id);
        if (hit) return hit;
        if ((page + 1) * 80 >= answer.total) return null;
      }
      return null;
    },
  });
}

function toDraft(rec: Customer | null): CustomerDraft {
  return {
    kind: rec && !rec.isCompany ? 'individual' : 'company',
    name: rec?.name ?? '',
    legalName: rec?.legalName ?? '',
    ice: rec?.ice ?? '',
    taxId: rec?.taxId ?? '',
    address: rec?.address ?? '',
    city: rec?.city ?? '',
    phone: rec?.phone ?? '',
    paymentTermsDays: rec?.paymentTermsDays === null || rec?.paymentTermsDays === undefined ? '' : String(rec.paymentTermsDays),
  };
}

const LEGAL = ['legalName', 'ice', 'taxId', 'address', 'city'] as const;
const text = (s: string): string | null => (s.trim() === '' ? null : s.trim());
const days = (s: string): number | null => (s.trim() === '' ? null : Number(s.trim()));

/** Only the keys that changed (customers.update: an absent key = unchanged; a legal change opens a check). */
export function changedFields(d: CustomerDraft, rec: Customer) {
  const before = toDraft(rec);
  const out: Record<string, string | number | boolean | null> = {};
  if (d.name.trim() !== before.name) out.name = d.name.trim();
  if (d.kind !== before.kind) out.isCompany = d.kind === 'company';
  for (const k of [...LEGAL, 'phone'] as const) if ((text(d[k]) ?? '') !== (text(before[k]) ?? '')) out[k] = text(d[k]);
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

const EDIT = ['partners.edit'] as const;

export const CLIENT_FORM: FormDef<Customer, CustomerDraft> = {
  key: 'ventes.clients.form',
  createStub: true,
  editNeeds: EDIT,
  useRecord(id) {
    const q = useCustomer(id);
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'customer', recordId: r.id }),
  title: (r) => r?.name ?? null,
  toDraft,
  validate(d) {
    const e: Record<string, 'required' | 'invalidNumber'> = {};
    if (!d.name.trim()) e.name = 'required';
    const n = d.paymentTermsDays.trim();
    if (n !== '' && !/^\d{1,4}$/.test(n)) e.paymentTermsDays = 'invalidNumber';
    return e;
  },
  async save(client, d, rec) {
    if (!rec) throw new Error('customers are created from the phones until the web has a picture field');
    const fields = changedFields(d, rec);
    if (Object.keys(fields).length > 0) await client.callOp(customersUpdate, { customerId: rec.id, fields });
    return rec.id;
  },
  savedKey: (d, rec) => (rec && touchesLegal(changedFields(d, rec)) ? 'ventes:clientForm.savedToChecker' : null),
  canEdit: (r) => r !== null && r.active,
  status: () => '',
  steps: [],
  extraSteps: [],
  actions: () => [],
  // K-10 gear: Archiver (live, customers.update active) · Dupliquer · Supprimer · … (stubs)
  gear(r) {
    if (!r) return [];
    const stub = (id: string): FormAction<Customer> => ({ id, labelKey: `ventes:clientForm.actions.${id}` as FormAction<Customer>['labelKey'], stub: true });
    const archive: FormAction<Customer> = r.active
      ? { id: 'archive', labelKey: 'ventes:clientForm.actions.archive', needs: EDIT, run: (c, x) => c.callOp(customersUpdate, { customerId: x.id, fields: { active: false } }) }
      : { id: 'unarchive', labelKey: 'ventes:clientForm.actions.unarchive', needs: EDIT, run: (c, x) => c.callOp(customersUpdate, { customerId: x.id, fields: { active: true } }) };
    return [archive, stub('duplicate'), stub('delete')];
  },
  topRadio: { id: 'kind', labelKey: 'ventes:clientForm.kind', widget: 'selection', get: (d) => d.kind, set: (d, v) => ({ ...d, kind: v === 'individual' ? 'individual' : 'company' }), useOptions: kindOptions },
  titleField: { id: 'name', labelKey: 'ventes:clientForm.name', widget: 'char', required: true, placeholderKey: 'ventes:clientForm.namePlaceholder', get: (d) => d.name, set: (d, v) => ({ ...d, name: String(v) }) },
  picture: (d) => (d.kind === 'company' ? 'company' : 'person'),
  left: [
    char('address', 'ventes:clientForm.address'),
    char('city', 'ventes:clientForm.city'),
    char('ice', 'ventes:clientForm.ice'),
    char('taxId', 'ventes:clientForm.taxId'),
    char('legalName', 'ventes:clientForm.legalName'),
  ],
  right: [char('phone', 'ventes:clientForm.phone'), char('paymentTermsDays', 'ventes:clientForm.paymentTerms')],
  tabs: [],
};
