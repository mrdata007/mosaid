// Fabrication stub lists of the replica build (no table, no op: gaps F-00). Nomenclatures (F-30): the database has
// no bill of materials (a run's materials are the lines the shop floor proposes and the office confirms). Ordres de
// déconstruction (F-10): no unbuild. Both are drawn with the reference's columns and never show a row.
import { defineStubList, type ColumnDef } from '../../views/list/types';
import type { SearchDef } from '../../views/search/model';
import type { LabelKey } from '../registry';

const c = (s: string) => `fabrication:stubs.${s}` as LabelKey;
const col = (screen: string, id: string, extra: Partial<ColumnDef<never>> = {}): ColumnDef<never> => ({ id, labelKey: c(`${screen}.${id}`), widget: 'text', value: () => null, stub: true, ...extra });

const bomSearch: SearchDef = {
  filters: [
    { id: 'manufacture', labelKey: c('bom.filters.manufacture'), group: 1, stub: true },
    { id: 'kit', labelKey: c('bom.filters.kit'), group: 1, stub: true },
    { id: 'archived', labelKey: c('bom.filters.archived'), group: 2, stub: true },
  ],
  groupBys: [
    { id: 'product', labelKey: c('bom.product'), stub: true },
    { id: 'type', labelKey: c('bom.type'), stub: true },
  ],
  searchFields: [],
  defaultFilters: [],
  maxGroupBys: 1,
};

/** F-30: ☐ · ⠿ · Produit · Référence · Type de nomenclature. */
export const NOMENCLATURES_LIST = defineStubList({
  key: 'fabrication.nomenclatures',
  columns: [col('bom', 'handle', { widget: 'handle', width: 34 }), col('bom', 'product', { grow: true }), col('bom', 'reference', { width: 300 }), col('bom', 'type', { width: 300 })],
  search: bomSearch,
  sortFields: [],
  defaultSort: { field: 'sequence', dir: 'asc' },
});

const unbuildSearch: SearchDef = {
  filters: [
    { id: 'draft', labelKey: c('unbuild.filters.draft'), group: 1, stub: true },
    { id: 'done', labelKey: c('unbuild.filters.done'), group: 1, stub: true },
  ],
  groupBys: [
    { id: 'product', labelKey: c('unbuild.product'), stub: true },
    { id: 'run', labelKey: c('unbuild.run'), stub: true },
  ],
  searchFields: [],
  defaultFilters: [],
  maxGroupBys: 1,
};

/** F-10: Référence · Produit · Nomenclature · Ordre de fabrication · Quantité · Unité de mesure · Emplacement d'origine · Statut. */
export const DECONSTRUCTION_LIST = defineStubList({
  key: 'fabrication.deconstruction',
  columns: [
    col('unbuild', 'reference', { width: 130 }),
    col('unbuild', 'product', { grow: true }),
    col('unbuild', 'bom', { width: 140 }),
    col('unbuild', 'run', { width: 160 }),
    col('unbuild', 'qty', { width: 90 }),
    col('unbuild', 'unit', { width: 130 }),
    col('unbuild', 'location', { width: 170 }),
    col('unbuild', 'status', { width: 80 }),
  ],
  search: unbuildSearch,
  sortFields: [],
  defaultSort: { field: 'date', dir: 'desc' },
});
