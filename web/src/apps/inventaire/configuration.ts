// Inventaire › Configuration (catalogue inventaire.md I-51 … I-57) and the replica stubs of Opérations.
// Live on locations.list (every member) / locations.save (catalog.edit): Entrepôts (I-51) = the company's depots
// (kind warehouse), Emplacements (I-52) = every place it keeps stock: depots, vans, the scrap location and the site
// stores the person may see (a site store is made by its chantier, never here: read only). The location form:
// name, type, default depot, archived. Odoo's addresses, routes, parent locations, putaway / cycle-count fields have
// no column (stubs). Types d'opérations, Stratégies de rangement, Conditionnements, Règles de réassort, Modes
// d'expédition and Ajustements de stock are stub lists of the replica build (no table / no count op: gaps I-00).
import { locationsList, locationsSave, type OpOutput } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import type { FieldDef, FormDef, SmartButton } from '../../views/form/types';
import { defineLocalList, defineStubList, localPage, type ColumnDef } from '../../views/list/types';
import type { ListQueryLike, SearchDef } from '../../views/search/model';
import type { LabelKey } from '../registry';
import { LOCATION_KIND_KEY } from './stock';
import { locationLabel } from './location-label';

const c = (s: string) => `inventaire:config.${s}` as LabelKey;
export type Location = OpOutput<typeof locationsList>[number];
const EDIT = ['catalog.edit'] as const;

const LOCAL_SEARCH: SearchDef = {
  filters: [{ id: 'archived', labelKey: c('filters.archived'), group: 1 }],
  groupBys: [],
  searchFields: [{ id: 'name', labelKey: c('columns.name') }],
  defaultFilters: [],
  maxGroupBys: 1,
};

/** The locations of one screen: archived ones only with the Archivé facet (else the active ones). */
export function locationsPage(all: readonly Location[], query: ListQueryLike, kinds: Location['kind'][] | null) {
  const archived = query.filters.includes('archived');
  const rows = all.filter((l) => (kinds === null || kinds.includes(l.kind)) && l.active !== archived);
  return localPage(rows, query, { search: { name: (l) => `${l.name} ${locationLabel(l.name, l.isDefault)}` }, sort: { name: (l) => l.name, kind: (l) => l.kind } });
}

const nameCol = (width?: number): ColumnDef<Location> => ({ id: 'name', labelKey: c('columns.name'), widget: 'text', value: (l) => locationLabel(l.name, l.isDefault), sort: 'name', strong: true, ...(width ? { width } : { grow: true }) });

/** I-51: ☐ · ⠿ · Entrepôt · Emplacement de stock · Adresse (the last two have no column: stubs). */
export const ENTREPOTS_LIST = defineLocalList({
  op: locationsList,
  key: 'inventaire.entrepots.list',
  rowId: (l: Location) => l.id,
  columns: [
    { id: 'handle', labelKey: c('columns.handle'), widget: 'handle', value: () => null, width: 34, stub: true },
    { ...nameCol(422), labelKey: c('columns.warehouse') },
    { id: 'stockLocation', labelKey: c('columns.stockLocation'), widget: 'text', value: () => null, width: 475, stub: true },
    { id: 'address', labelKey: c('columns.address'), widget: 'text', value: () => null, grow: true, stub: true },
    { id: 'default', labelKey: c('columns.default'), widget: 'text', value: (l: Location) => (l.isDefault ? '✓' : null), width: 90 },
  ],
  page: (all, query) => locationsPage(all, query, ['warehouse']),
  search: LOCAL_SEARCH,
  sortFields: ['name'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: EDIT,
  newPath: '/a/inventaire/entrepots/new',
  minRows: 4,
});

/** I-52: Lieu · Type d'emplacement (every kind). */
export const CONFIG_EMPLACEMENTS_LIST = defineLocalList({
  op: locationsList,
  key: 'inventaire.emplacements.config',
  rowId: (l: Location) => l.id,
  columns: [nameCol(412), { id: 'kind', labelKey: c('columns.kind'), widget: 'text', value: (l: Location) => i18n.t(LOCATION_KIND_KEY[l.kind].replace('inventaire:', '') as 'locationKind.site', { ns: 'inventaire' }), sort: 'kind', grow: true }],
  page: (all, query) => locationsPage(all, query, null),
  search: LOCAL_SEARCH,
  sortFields: ['name', 'kind'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: EDIT,
  minRows: 4,
});

// ---- the location form ----------------------------------------------------------------------------------

export interface LocationDraft {
  name: string;
  kind: 'warehouse' | 'vehicle' | 'damaged';
  isDefault: boolean;
  active: boolean;
  /** W2-E PACK-01: the record is a site store (made by its chantier): the only case "Chantier" is listed. */
  site?: true;
}

export function locationDraft(l: Location | null): LocationDraft {
  if (!l) return { name: '', kind: 'warehouse', isDefault: false, active: true };
  if (l.kind === 'site') return { name: l.name, kind: 'warehouse', isDefault: l.isDefault, active: l.active, site: true };
  return { name: l.name, kind: l.kind, isDefault: l.isDefault, active: l.active };
}

/** locations.save input: create = every field; edit = the id and only what changed (absent key = unchanged). */
export function locationSaveInput(d: LocationDraft, rec: Location | null) {
  const name = d.name.trim();
  if (!rec) return { kind: d.kind, name, isDefault: d.isDefault, active: d.active };
  const out: { id: string; name?: string; kind?: LocationDraft['kind']; isDefault?: boolean; active?: boolean } = { id: rec.id };
  // the form shows a standard name translated (titleField): handed back as shown, it is not a rename
  if (name !== rec.name && name !== locationLabel(rec.name, rec.isDefault)) out.name = name;
  if (d.kind !== rec.kind) out.kind = d.kind;
  if (d.isDefault !== rec.isDefault) out.isDefault = d.isDefault;
  if (d.active !== rec.active) out.active = d.active;
  return out;
}

/** No locations.get: the record comes from locations.list (one cached read for the lists and the form). */
function useLocation(id: string | null) {
  const q = useOp(locationsList, {}, { enabled: id !== null });
  const data = id === null || q.data === undefined ? undefined : (q.data.find((l) => l.id === id) ?? null);
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

type LF = FieldDef<LocationDraft, Location>;

export const LOCATION_FORM: FormDef<Location, LocationDraft> = {
  key: 'inventaire.location.form',
  editNeeds: EDIT,
  useRecord: useLocation,
  recordId: (l) => l.id,
  titleLabelKey: c('nameLabel'),
  titleField: { id: 'name', labelKey: c('columns.name'), widget: 'char', required: true, get: (d, l) => (d.name === l?.name ? locationLabel(l.name, l.isDefault) : d.name), set: (d, v) => ({ ...d, name: String(v) }) } satisfies LF,
  title: (l) => (l ? locationLabel(l.name, l.isDefault) : null),
  toDraft: locationDraft,
  validate: (d) => {
    const errors: Record<string, 'required' | 'defaultWarehouse'> = {};
    if (!d.name.trim()) errors.name = 'required';
    if (d.isDefault && d.kind !== 'warehouse') errors.isDefault = 'defaultWarehouse';
    return errors;
  },
  async save(client: ApiClient, d, rec) {
    return (await client.callOp(locationsSave, locationSaveInput(d, rec))).id;
  },
  // a site store belongs to its chantier (locations.save does not take that kind)
  canEdit: (l) => l === null || l.kind !== 'site',
  status: () => '',
  steps: [],
  extraSteps: [],
  actions: () => [],
  smartButtons: (l): SmartButton[] => [
    { id: 'putaway', labelKey: c('smart.putaway'), count: null, icon: 'swap', stub: true },
    { id: 'stock', labelKey: c('smart.stock'), count: null, icon: 'document', fit: true, to: `/a/inventaire/emplacements?${new URLSearchParams({ q: `location:${l.name}` }).toString()}` },
  ],
  left: [
    { id: 'parent', labelKey: c('fields.parent'), widget: 'char', get: () => null, stub: true },
    {
      id: 'kind',
      labelKey: c('columns.kind'),
      widget: 'selection',
      get: (d, r) => (r?.kind === 'site' ? 'site' : d.kind),
      // a site store is made by its chantier: never chosen here
      set: (d, v) => ({ ...d, kind: v === 'warehouse' || v === 'vehicle' || v === 'damaged' ? v : d.kind }),
      useOptions: useKindOptions,
    },
    { id: 'isDefault', labelKey: c('fields.isDefault'), widget: 'boolean', get: (d) => d.isDefault, set: (d, v) => ({ ...d, isDefault: v === true }) },
    { id: 'scrap', labelKey: c('fields.scrap'), widget: 'boolean', get: (d) => d.kind === 'damaged', readOnly: () => true },
    { id: 'barcode', labelKey: c('fields.barcode'), widget: 'char', get: () => null, stub: true },
  ],
  right: [
    { id: 'active', labelKey: c('fields.active'), widget: 'boolean', get: (d) => d.active, set: (d, v) => ({ ...d, active: v === true }) },
    { id: 'frequency', labelKey: c('fields.frequency'), widget: 'char', get: () => null, stub: true },
    { id: 'lastCount', labelKey: c('fields.lastCount'), widget: 'date', get: () => null, stub: true },
  ],
  tabs: [],
};

/**
 * The kinds a location may take here. "Chantier" only on a site store (read only: made by its chantier, so never
 * offered on a new or edited store, pack on or off; W2-E PACK-01: choosing it used to save a Dépôt silently).
 */
export function kindOptions(d: Pick<LocationDraft, 'site'>): readonly ('warehouse' | 'vehicle' | 'damaged' | 'site')[] {
  return d.site ? ['warehouse', 'vehicle', 'damaged', 'site'] : ['warehouse', 'vehicle', 'damaged'];
}
function useKindOptions(d: LocationDraft) {
  const label = useLabel();
  return kindOptions(d).map((k) => ({ value: k, label: label(LOCATION_KIND_KEY[k]) }));
}

// ---- stub lists (replica build only) -----------------------------------------------------------------------

const stubCol = (screen: string, id: string, extra: Partial<ColumnDef<never>> = {}): ColumnDef<never> => ({ id, labelKey: c(`${screen}.${id}`), widget: 'text', value: () => null, stub: true, ...extra });
const handle: ColumnDef<never> = { id: 'handle', labelKey: c('columns.handle'), widget: 'handle', value: () => null, width: 34, stub: true };
const stubSearch: SearchDef = { filters: [{ id: 'archived', labelKey: c('filters.archived'), group: 1, stub: true }], groupBys: [], searchFields: [], defaultFilters: [], maxGroupBys: 1 };
const stub = (key: string, columns: ColumnDef<never>[]) => defineStubList({ key: `inventaire.${key}`, columns, search: stubSearch, sortFields: [], defaultSort: { field: 'sequence', dir: 'asc' }, minRows: 4 });

/** I-53: ☐ · ⠿ · Type d'opération · Entrepôt (our operation types are fixed: receipts, deliveries, transfers). */
export const TYPES_OPERATIONS_LIST = stub('typesOperations', [handle, stubCol('typesOperations', 'name', { width: 566 }), stubCol('typesOperations', 'warehouse', { grow: true })]);
/** I-54: ⠿ · Quand le produit arrive dans · Produit · Catégorie de produit · Ranger dans · Société. */
export const STRATEGIES_LIST = stub('strategies', [handle, stubCol('strategies', 'from', { width: 260 }), stubCol('strategies', 'product', { width: 220 }), stubCol('strategies', 'category', { width: 220 }), stubCol('strategies', 'to', { grow: true })]);
/** I-55: ☐ · ⠿ · Produit · Conditionnement · Quantité contenue · Unité de mesure · Achats · Ventes. */
export const CONDITIONNEMENTS_LIST = stub('conditionnements', [handle, stubCol('conditionnements', 'product', { width: 302 }), stubCol('conditionnements', 'name', { width: 195 }), stubCol('conditionnements', 'qty', { width: 205 }), stubCol('conditionnements', 'unit', { width: 167 }), stubCol('conditionnements', 'purchase', { width: 102 }), stubCol('conditionnements', 'sale', { grow: true })]);
/** I-56: Produit · Emplacement · En stock · Prévision · Quantité min · Quantité max · À commander · UdM. */
export const REGLES_REASSORT_LIST = stub('reglesReassort', [stubCol('reglesReassort', 'product', { grow: true }), stubCol('reglesReassort', 'location', { width: 150 }), stubCol('reglesReassort', 'min', { width: 120 }), stubCol('reglesReassort', 'max', { width: 120 }), stubCol('reglesReassort', 'unit', { width: 80 })]);
/** I-57: ☐ · ⠿ · Mode de livraison · Fournisseur. */
export const MODES_EXPEDITION_LIST = stub('modesExpedition', [handle, stubCol('modesExpedition', 'name', { width: 689 }), stubCol('modesExpedition', 'provider', { grow: true })]);
