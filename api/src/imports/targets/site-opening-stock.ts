// Import target T3b "Stock d'ouverture chantier" (plan 2026-11-19 §3 T3b; construction pack): the same
// stock.post type 'opening' as T3, into the store of a chantier.
//   - Chantier*: a chantier the caller may see (chantiers.list: the database's site row rule,
//     app.can_see_site), by its name, or its store's name. A site store whose chantier the caller may not
//     see -> not_found, the answer of the database's site wall (stock_movements_site_wall) and of every
//     site op; a name that is no site store -> "introuvable". Without sites.view -> forbidden_role.
//   - Only a store in mode 'suivi': a 'direct' store is refused (there a receipt is used at once by the
//     site; an opening would sit in a store that is meant to stay empty). Archived site, or project
//     closed / cancelled -> project_closed (the code of the site ops).
//   - The movement carries NO project id (deviation from the plan's "with the site's project", reported):
//     app.project_actuals counts materials as -sum(value) of the project's movements, so an opening
//     tagged with the project would show the site's materials as a credit (negative cost). Untagged, the
//     materials count when site_stock.use issues them, as for a receipt into the store.
//   - Article, quantity, value, key and replay: as T3 (./stock-opening.ts). One opening per article and
//     store; a lot-tracked article -> batch_required.
// Pack: an imports.* call naming this target is refused with pack_off while the pack is off (the gate,
// contract CONSTRUCTION_PACK_IMPORT_TARGETS); chantiers.list is itself a pack op.
import { fold, SITE_OPENING_STOCK_IMPORT_META, z } from '@erp/contract';
import {
  duplicatePairs,
  findItem,
  pairKey,
  qtyWarning,
  readItems,
  readOpenings,
  readQtyValue,
  cellString,
  stockValueInfo,
  type ItemIndex,
  type Opening,
  type OpeningRecord,
} from './stock-opening.js';
import type { ImportIssue, ImportTarget, ParsedLine } from './types.js';

interface Site {
  projectId: string;
  name: string;
  siteMode: 'suivi' | 'direct' | null;
  siteLocationId: string | null;
  archived: boolean;
  projectStatus: string;
}
type LocationRow = { id: string; kind: string; name: string; active: boolean };

export interface SiteOpeningLookups {
  canSee: boolean;
  items: ItemIndex;
  sitesByName: Map<string, Site[]>;
  sitesByStore: Map<string, Site>;
  storesByName: Map<string, LocationRow[]>;
  openings: Map<string, Opening>;
}

const Options = z.strictObject({});
type Options = z.infer<typeof Options>;
const FIELD = 'Chantier';
const PAGE = 80;
const MAX_PAGES = 100;

const DIRECT_REASON = "magasin en mode direct : le stock d'ouverture ne se saisit que dans un magasin en mode suivi";

/** The site of a "Chantier" cell (visible chantier by name, else a site store by name), or why not. */
function findSite(l: SiteOpeningLookups, cell: string): { ok: true; site: Site } | { ok: false; issue: ImportIssue } {
  const k = fold(cell);
  const byName = l.sitesByName.get(k) ?? [];
  if (byName.length > 1) return { ok: false, issue: { code: 'ambiguous_match', params: { field: FIELD, count: byName.length } } };
  if (byName[0]) return { ok: true, site: byName[0] };
  const stores = l.storesByName.get(k) ?? [];
  if (stores.length > 1) return { ok: false, issue: { code: 'ambiguous_match', params: { field: FIELD, count: stores.length } } };
  const store = stores[0];
  if (!store) return { ok: false, issue: { code: 'not_found_ref', params: { field: FIELD, value: cell } } };
  const site = l.sitesByStore.get(store.id);
  // a store whose chantier the caller may not see: the site wall's answer
  if (!site) return { ok: false, issue: { code: 'not_found' } };
  return { ok: true, site };
}

export const siteOpeningStockTarget: ImportTarget<OpeningRecord, SiteOpeningLookups, Options> = {
  meta: SITE_OPENING_STOCK_IMPORT_META,
  entity: 'stock_opening',
  options: Options,

  async lookups(ctx) {
    const canSee = ctx.permissions.has('sites.view');
    const sitesByName = new Map<string, Site[]>();
    const sitesByStore = new Map<string, Site>();
    if (canSee) {
      for (let page = 0; page < MAX_PAGES; page++) {
        const r = await ctx.read<{ rows: Site[]; total: number }>('chantiers.list', { offset: page * PAGE, limit: PAGE });
        for (const s of r.rows) {
          const site: Site = {
            projectId: s.projectId,
            name: s.name,
            siteMode: s.siteMode,
            siteLocationId: s.siteLocationId,
            archived: s.archived,
            projectStatus: s.projectStatus,
          };
          sitesByName.set(fold(s.name), [...(sitesByName.get(fold(s.name)) ?? []), site]);
          if (s.siteLocationId) sitesByStore.set(s.siteLocationId, site);
        }
        if ((page + 1) * PAGE >= r.total || r.rows.length < PAGE) break;
      }
    }
    const storesByName = new Map<string, LocationRow[]>();
    for (const loc of await ctx.read<LocationRow[]>('locations.list', {})) {
      if (loc.kind !== 'site') continue;
      storesByName.set(fold(loc.name), [...(storesByName.get(fold(loc.name)) ?? []), loc]);
    }
    return { canSee, items: await readItems(ctx), sitesByName, sitesByStore, storesByName, openings: await readOpenings(ctx) };
  },

  parseRow(cells, lookups): ParsedLine<OpeningRecord> {
    if (!lookups.canSee) return { ok: false, issues: [{ code: 'forbidden_role' }] };
    const name = cellString(cells.site);
    if (name === null) return { ok: false, issues: [{ code: 'required_missing', params: { field: FIELD } }] };
    const found = findSite(lookups, name);
    if (!found.ok) return { ok: false, issues: [found.issue] };
    const site = found.site;
    if (site.archived || site.projectStatus === 'closed' || site.projectStatus === 'cancelled') return { ok: false, issues: [{ code: 'project_closed' }] };
    if (site.siteMode !== 'suivi' || !site.siteLocationId) {
      return { ok: false, issues: [{ code: 'invalid_value', params: { field: FIELD, value: site.name, reason: DIRECT_REASON } }] };
    }
    const item = findItem(lookups.items, cells.item, 'Code article');
    if (!item.ok) return { ok: false, issues: [item.issue] };
    const qv = readQtyValue(cells);
    if (!qv.ok) return { ok: false, issues: [qv.issue] };
    const key = pairKey(item.item.id, site.siteLocationId);
    const warnings = qtyWarning(lookups.openings, key, qv.milli);
    return {
      ok: true,
      record: { itemId: item.item.id, locationId: site.siteLocationId, qty: qv.qty, milli: qv.milli, totalCentimes: qv.totalCentimes },
      key,
      info: stockValueInfo(qv),
      ...(warnings.length ? { warnings } : {}),
    };
  },

  fileChecks: (lines) => duplicatePairs(lines),

  existing(record, lookups) {
    return lookups.openings.get(pairKey(record.itemId, record.locationId))?.id ?? null;
  },

  steps(record) {
    return [
      {
        op: 'stock.post',
        input: { itemId: record.itemId, locationId: record.locationId, type: 'opening', qtyBase: record.qty, totalValueCentimes: record.totalCentimes },
      },
    ];
  },
};
