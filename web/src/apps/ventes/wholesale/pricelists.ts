// GW2 — Ventes › Produits › Listes de prix (V-41 list, V-42 / V-44 form). Read: price_lists.list (the whole
// small set, cut in the page) and price_lists.get; write: price_lists.save / archive (pricelists.manage:
// admin + owner, Ali decision 10). The rules live in their own tab (PriceRulesPanel: preview + rule dialog,
// Remise and Prix fixe only). "Groupes de pays", "Imprimer", "Daily Rates" are left out (gaps file).
import { priceListsArchive, priceListsGet, priceListsList, priceListsSave, type OpOutput } from '@erp/contract';
import { useOp } from '../../../api/query';
import { i18n } from '../../../i18n';
import type { FieldDef, FormAction, FormDef } from '../../../views/form/types';
import { defineLocalList, localPage, type ColumnDef } from '../../../views/list/types';
import { importActions } from '../../../views/import/ImportGear';
import type { SearchDef } from '../../../views/search/model';
import { PriceRulesPanel } from './PriceRulesPanel';

export type PriceListRow = OpOutput<typeof priceListsList>[number];
export type PriceList = NonNullable<OpOutput<typeof priceListsGet>>;

export const VIEW = ['sale_prices.view'] as const;
export const MANAGE = ['pricelists.manage'] as const;

type Key = ColumnDef<never>['labelKey'];
const k = (path: string): Key => `ventes:wholesale.pricelists.${path}` as Key;

const SEARCH: SearchDef = {
  filters: [{ id: 'archived', labelKey: k('filters.archived'), group: 1 }],
  groupBys: [],
  searchFields: [{ id: 'name', labelKey: k('columns.name') }],
  defaultFilters: [],
  maxGroupBys: 1,
};

/** The rows a list query shows: live lists, or the archived ones with the "Archivé" filter. */
export function priceListsPage(all: readonly PriceListRow[], query: Parameters<typeof localPage>[1]) {
  const archived = query.filters.includes('archived');
  const rows = all.filter((r) => r.active !== archived);
  return localPage(rows, query, { search: { name: (r) => r.name }, sort: { name: (r) => `${r.isDefault ? 0 : 1}${r.name}` } });
}

/** V-41: Nom de la liste de prix (+ "Par défaut") · Prix (HT / TTC) · Validité · Règles. */
export const LISTES_PRIX_LIST = defineLocalList({
  op: priceListsList,
  key: 'ventes.wholesale.pricelists',
  rowId: (r: PriceListRow) => r.id,
  columns: [
    { id: 'name', labelKey: k('columns.name'), widget: 'text', value: (r: PriceListRow) => r.name, sort: 'name', grow: true, strong: true },
    {
      id: 'default',
      labelKey: k('columns.default'),
      widget: 'badge',
      width: 120,
      value: (r: PriceListRow) => (r.isDefault ? 'default' : null),
      badge: (r: PriceListRow) => (r.isDefault ? { tone: 'info', s: 'info', labelKey: k('default') } : null),
    },
    { id: 'mode', labelKey: k('columns.mode'), widget: 'text', width: 110, value: (r: PriceListRow) => i18n.t(`wholesale.pricelists.mode.${r.pricesIncludeVat ? 'ttc' : 'ht'}`, { ns: 'ventes' }) },
    { id: 'validity', labelKey: k('columns.validity'), widget: 'text', width: 200, value: (r: PriceListRow) => validityText(r.validFrom, r.validTo) },
    { id: 'rules', labelKey: k('columns.rules'), widget: 'text', width: 90, value: (r: PriceListRow) => String(r.ruleCount) },
  ],
  page: (all, query) => priceListsPage(all, query),
  search: SEARCH,
  sortFields: ['name'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: [...MANAGE],
  emptyHelp: { titleKey: 'ventes:listEmpty.pricelistsTitle', bodyKeys: ['ventes:listEmpty.pricelistsHelp'] },
});

const day = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** "du 01/12/2026 au 31/12/2026", "à partir du …", "jusqu'au …", '' (always). */
export function validityText(from: string | null, to: string | null): string {
  if (from && to) return i18n.t('wholesale.validity.between', { ns: 'ventes', from: day(from), to: day(to) });
  if (from) return i18n.t('wholesale.validity.from', { ns: 'ventes', from: day(from) });
  if (to) return i18n.t('wholesale.validity.to', { ns: 'ventes', to: day(to) });
  return i18n.t('noValidity', { ns: 'ventes' });
}

// ---- the form -------------------------------------------------------------------------------------

export interface PriceListDraft {
  name: string;
  isDefault: boolean;
  validFrom: string | null;
  validTo: string | null;
}

const NO_ID = '00000000-0000-4000-8000-000000000000';

export function usePriceList(id: string | null) {
  const q = useOp(priceListsGet, { id: id ?? NO_ID }, { enabled: id !== null });
  return { data: id === null ? undefined : q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

const toDraft = (r: PriceList | null): PriceListDraft => ({ name: r?.name ?? '', isDefault: r?.isDefault ?? false, validFrom: r?.validFrom ?? null, validTo: r?.validTo ?? null });

/** price_lists.save input: create = every field; change = the id and the changed keys only. */
export function priceListInput(d: PriceListDraft, rec: PriceList | null) {
  const name = d.name.trim();
  if (!rec) return { name, isDefault: d.isDefault, validFrom: d.validFrom, validTo: d.validTo };
  return {
    id: rec.id,
    ...(name !== rec.name ? { name } : {}),
    ...(d.isDefault !== rec.isDefault ? { isDefault: d.isDefault } : {}),
    ...(d.validFrom !== rec.validFrom ? { validFrom: d.validFrom } : {}),
    ...(d.validTo !== rec.validTo ? { validTo: d.validTo } : {}),
  };
}

type F = FieldDef<PriceListDraft, PriceList>;
const field = (id: keyof PriceListDraft, widget: F['widget']): F => ({
  id,
  labelKey: k(`fields.${id}`),
  widget,
  get: (d) => d[id],
  set: (d, v) => ({ ...d, [id]: widget === 'boolean' ? v === true : ((v as string | null) ?? null) }),
});

export const LISTE_PRIX_FORM: FormDef<PriceList, PriceListDraft> = {
  key: 'ventes.wholesale.pricelists.form',
  editNeeds: MANAGE,
  useRecord: usePriceList,
  recordId: (r) => r.id,
  title: (r) => r?.name ?? null,
  toDraft,
  validate(d) {
    const e: Record<string, 'required' | 'invalidNumber'> = {};
    if (!d.name.trim()) e.name = 'required';
    if (d.validFrom && d.validTo && d.validFrom > d.validTo) e.validTo = 'invalidNumber';
    return e;
  },
  async save(client, d, rec) {
    const input = priceListInput(d, rec);
    if (rec && Object.keys(input).length === 1) return rec.id;
    const out = await client.callOp(priceListsSave, input);
    return out.id;
  },
  saveErrorKeys: { invalid_date: 'ventes:wholesale.errors.invalid_date', invalid_event: 'ventes:wholesale.errors.archivedDefault' },
  canEdit: (r) => r === null || r.active,
  status: () => '',
  steps: [],
  extraSteps: [],
  actions: () => [],
  gear(r) {
    if (!r) return [];
    const archive: FormAction<PriceList> = r.active
      ? { id: 'archive', labelKey: 'ventes:wholesale.pricelists.archive', needs: MANAGE, run: (c, x) => c.callOp(priceListsArchive, { id: x.id }) }
      : { id: 'unarchive', labelKey: 'ventes:wholesale.pricelists.unarchive', needs: MANAGE, run: (c, x) => c.callOp(priceListsSave, { id: x.id, active: true }) };
    // Excel import of the list's prices (plan T6: price_list_rules.save, an upsert)
    return [archive, ...(r.active ? importActions<PriceList>('price_rules') : [])];
  },
  // V-42: the title placeholder "par ex. Revendeurs"
  titleField: { id: 'name', labelKey: k('fields.name'), widget: 'char', required: true, placeholderKey: k('fields.namePlaceholder'), get: (d) => d.name, set: (d, v) => ({ ...d, name: String(v) }) },
  banner: (r) => (r.active ? null : { tone: 'warning', labelKey: k('archivedBanner') }),
  left: [
    field('isDefault', 'boolean'),
    {
      id: 'mode',
      labelKey: k('fields.mode'),
      widget: 'char',
      get: (_d, r) => (r ? i18n.t(`wholesale.pricelists.mode.${r.pricesIncludeVat ? 'ttc' : 'ht'}`, { ns: 'ventes' }) : ''),
      hidden: (r) => r === null,
    },
  ],
  right: [field('validFrom', 'date'), field('validTo', 'date')],
  tabs: [{ id: 'rules', labelKey: k('tabs.rules'), when: (r) => r !== null, panel: PriceRulesPanel }],
};
