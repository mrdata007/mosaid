// Ventes › Configuration lists (catalogue V-21 … V-28; plan 4b Block 2 V8).
// - Unités de mesure (menu "Catégories d'unités de mesure", V-28): the one list the database backs.
//   units.list (every member) answers the whole small set, so search / sort / paging are cut in the page
//   (localPage); units.save (catalog.edit) creates and renames. The database has no unit categories, so the
//   reference's rows (one category, its units as pills) become one row per unit; "Catégorie" is a stub column.
// - Équipes commerciales (V-21), Modes d'expédition (V-22), Étiquettes (V-23), Attributs (V-24), Catégories de
//   produits (V-25): no table in the database (db/gaps/V8-ventes-configuration.md). Stub lists of the replica
//   build (header, blank rows, never a row of data); the pilot build has neither the menu entry nor the screen.
// - Fournisseurs de paiement (V-26) / Modes de paiement (V-27): "Paiements en ligne" = drop (W10c-7).
import { unitsList, unitsSave, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import type { FieldDef, FormDef } from '../../views/form/types';
import { defineLocalList, defineStubList, localPage, type ColumnDef } from '../../views/list/types';
import type { SearchDef } from '../../views/search/model';
import { unitLabel } from '../../i18n/seed-label';

export type Unit = OpOutput<typeof unitsList>[number];

type Key = ColumnDef<never>['labelKey'];
const k = (path: string): Key => `ventes:configuration.${path}` as Key;

/** Search of a stub list: the reference's "Archivé" filter and its one group-by, drawn inert. */
function stubSearch(groupBy?: string): SearchDef {
  return {
    filters: [{ id: 'archived', labelKey: k('filters.archived'), group: 1, stub: true }],
    groupBys: groupBy ? [{ id: groupBy, labelKey: k(`groupBy.${groupBy}`), stub: true }] : [],
    searchFields: [],
    defaultFilters: [],
    maxGroupBys: 1,
  };
}

const col = (screen: string, id: string, extra: Partial<ColumnDef<never>> = {}): ColumnDef<never> => ({
  id,
  labelKey: k(`${screen}.columns.${id}`),
  widget: 'text',
  value: () => null,
  stub: true,
  ...extra,
});
/** The sequence handle (⠿) of the reference's sortable lists: 41 -> 75 on the JPEGs. */
const handle: ColumnDef<never> = { id: 'handle', labelKey: k('columns.handle'), widget: 'handle', value: () => null, width: 34, stub: true };

const stubList = (key: string, columns: ColumnDef<never>[], search: SearchDef) =>
  defineStubList({ key: `ventes.configuration.${key}`, columns, search, sortFields: [], defaultSort: { field: 'sequence', dir: 'asc' }, minRows: 4 });

// column x / widths read off the JPEGs (header text x - 4.8 px padding), provisional as every V-2x number
/** V-21: ⠿ · Équipe commerciale · Alias · Chef d'équipe (V4: no sales team in the database). */
export const EQUIPES_CONFIG_LIST = stubList('equipes', [handle, col('equipes', 'name', { width: 390 }), col('equipes', 'alias', { width: 497 }), col('equipes', 'leader', { grow: true })], stubSearch('leader'));
/** V-22: ⠿ · Mode de livraison · Fournisseur. */
export const MODES_EXPEDITION_LIST = stubList('modesExpedition', [handle, col('modesExpedition', 'name', { width: 688 }), col('modesExpedition', 'provider', { grow: true })], stubSearch('provider'));
/** V-23: Nom de l'étiquette · Couleur (inline-editable in the reference). */
export const ETIQUETTES_LIST = stubList('etiquettes', [col('etiquettes', 'name', { grow: true }), col('etiquettes', 'color', { width: 60 })], { ...stubSearch(), filters: [] });
/** V-24: ⠿ · Attribut · Type d'affichage · Mode de création des variantes (empty in the reference too). */
export const ATTRIBUTS_LIST = stubList('attributs', [handle, col('attributs', 'name', { width: 393 }), col('attributs', 'display', { width: 390 }), col('attributs', 'variants', { grow: true })], { ...stubSearch(), filters: [] });
/** V-25: Catégorie de produit (full path "A / B"). */
export const CATEGORIES_PRODUITS_LIST = stubList('categoriesProduits', [col('categoriesProduits', 'name', { grow: true })], { ...stubSearch(), filters: [] });

// ---- Unités de mesure (units.list / units.save) ----

const UNIT_SEARCH: SearchDef = { filters: [], groupBys: [], searchFields: [{ id: 'code', labelKey: k('units.search.code') }], defaultFilters: [], maxGroupBys: 1 };

/** V-28 as one row per unit: Unité de mesure (code) · Catégorie (stub: the database has no unit category). */
export const UNITES_LIST = defineLocalList({
  op: unitsList,
  key: 'ventes.configuration.units',
  rowId: (u: Unit) => u.id,
  columns: [
    { id: 'code', labelKey: k('units.columns.code'), widget: 'text', value: (u: Unit) => unitLabel(u.code), sort: 'code', width: 441, strong: true },
    { id: 'category', labelKey: k('units.columns.category'), widget: 'text', value: () => null, grow: true, stub: true },
  ],
  page: (all, query) => localPage(all, query, { search: { code: (u) => `${u.code} ${unitLabel(u.code)}` }, sort: { code: (u) => u.code } }),
  search: UNIT_SEARCH,
  sortFields: ['code'],
  defaultSort: { field: 'code', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: ['catalog.edit'],
  minRows: 4,
});

export interface UnitDraft {
  code: string;
}

/** units.save input: create = the code; edit = the id and the code only when it changed (absent key = unchanged). */
export function unitSaveInput(d: UnitDraft, rec: Unit | null): { id?: string; code?: string } {
  const code = d.code.trim();
  if (!rec) return { code };
  // the form shows a standard unit translated (codeField): handed back as shown, it is not a rename
  return code !== rec.code && code !== unitLabel(rec.code) ? { id: rec.id, code } : { id: rec.id };
}

/** No units.get: the record is found in units.list (one cached read for the list and the form). */
export function useUnit(id: string | null) {
  const q = useOp(unitsList, {}, { enabled: id !== null });
  const data = id === null || q.data === undefined ? undefined : (q.data.find((u) => u.id === id) ?? null);
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

const EDIT = ['catalog.edit'] as const;
type F = FieldDef<UnitDraft, Unit>;

const codeField: F = {
  id: 'code',
  labelKey: k('units.fields.code'),
  widget: 'char',
  required: true,
  placeholderKey: k('units.fields.codePlaceholder'),
  get: (d, u) => (d.code === u?.code ? unitLabel(u.code) : d.code),
  set: (d, v) => ({ ...d, code: String(v) }),
};

/** The unit's form (Odoo's UdM form is not catalogued: our one field, the unit's name, as a title). */
export const UNITE_FORM: FormDef<Unit, UnitDraft> = {
  key: 'ventes.configuration.units.form',
  editNeeds: EDIT,
  useRecord: useUnit,
  recordId: (u) => u.id,
  title: (u) => (u ? unitLabel(u.code) : null),
  toDraft: (u) => ({ code: u?.code ?? '' }),
  validate(d) {
    const e: Record<string, 'required'> = {};
    if (!d.code.trim()) e.code = 'required';
    return e;
  },
  async save(client, d, rec) {
    const input = unitSaveInput(d, rec);
    if (rec && input.code === undefined) return rec.id;
    const out = await client.callOp(unitsSave, input);
    return out.id;
  },
  canEdit: () => true,
  status: () => '',
  steps: [],
  extraSteps: [],
  actions: () => [],
  titleLabelKey: k('units.fields.code'),
  titleField: codeField,
  left: [],
  right: [],
  tabs: [],
};
