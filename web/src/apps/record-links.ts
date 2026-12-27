// The central record -> screen map (web connection audit L1 / L12 / L13, B7): where a record of a given type
// opens in the web. Used by the Drive inspector (linked record), the many2one fields of the forms and the
// activity systray. Nothing here decides a right on its own: a link is drawn only when the person holds the
// target app's and action's codes (the same rule as the menus, registry.grantsAction); the server checks again.
import { findAction, grantsAction, grantsApp, type AppDef } from './registry';

/**
 * The record types the server names (contract chatter RecordType) plus `supplier_payment`: a `payment` row is a
 * customer payment or a supplier payment by its direction, and each has its own screen.
 */
export type RecordKind =
  | 'quote'
  | 'sales_order'
  | 'delivery_note'
  | 'invoice'
  | 'customer'
  | 'supplier'
  | 'purchase_order'
  | 'receipt'
  | 'supplier_invoice'
  | 'payment'
  | 'supplier_payment'
  | 'expense'
  | 'product'
  | 'item'
  | 'production_run'
  | 'project'
  | 'employee'
  | 'project_task'
  | 'opportunity'
  | 'document'
  | 'tender'
  | 'guarantee'
  | 'public_contract'
  | 'marche_folder'
  | 'calc_estimate';

type Target = readonly [app: string, action: string];

/**
 * Each type's screens in order of preference; the first one the person may open wins.
 */
export const RECORD_TARGETS: Readonly<Record<RecordKind, readonly Target[]>> = {
  quote: [['ventes', 'devis']],
  sales_order: [['ventes', 'commandes']],
  delivery_note: [['inventaire', 'livraisons']],
  invoice: [['comptabilite', 'factures']],
  customer: [['ventes', 'clients'], ['comptabilite', 'clients']],
  supplier: [['comptabilite', 'fournisseurs'], ['achats', 'fournisseurs']],
  purchase_order: [['achats', 'bons']],
  receipt: [['achats', 'receptions'], ['inventaire', 'receptions']],
  supplier_invoice: [['comptabilite', 'factures-fournisseurs']],
  payment: [['comptabilite', 'paiements']],
  supplier_payment: [['comptabilite', 'paiements-fournisseurs']],
  // 1595: Mosaid Finance › Dépenses shows one expense alone (?id=)
  expense: [['finance', 'depenses']],
  product: [['ventes', 'produits']],
  item: [['ventes', 'produits'], ['inventaire', 'produits'], ['achats', 'produits']],
  production_run: [['fabrication', 'ordres']],
  project: [['projet', 'projets']],
  employee: [['employes', 'employes']],
  project_task: [['projet', 'taches']],
  opportunity: [['crm', 'pipeline']],
  document: [['documents', 'documents']],
  tender: [['marches', 'appels-offres']],
  guarantee: [['marches', 'cautions']],
  public_contract: [['marches', 'contrats']],
  // 1631: a folder of Marchés; its links come from its notes, so they open there
  marche_folder: [['marches', 'dossiers']],
  // 1449: « À chiffrer » activities sit on a calculation; it opens in the Calculateur (?id=, like its own links)
  calc_estimate: [['calculateur', 'calculs']],
};

const isKind = (type: string): type is RecordKind => Object.hasOwn(RECORD_TARGETS, type);
function pathOf([app, action]: Target, id: string): string {
  const path = `/a/${app}/${action}`;
  if (app === 'documents') return path + '?doc=' + encodeURIComponent(id);
  if (app === 'marches' && action === 'dossiers') return `${path}?id=${encodeURIComponent(id)}&tab=notes`;
  if (app === 'calculateur' || app === 'finance') return path + '?id=' + encodeURIComponent(id);
  return path + '/' + encodeURIComponent(id);
}

/** Where a record opens, without looking at rights (null: no screen for that type). */
export function recordPath(type: string, id: string): string | null {
  const first = isKind(type) ? RECORD_TARGETS[type][0] : undefined;
  return first ? pathOf(first, id) : null;
}

/** Where a record opens for this person: the first screen whose app and action are granted, else null (no link). */
export function grantedRecordPath(apps: readonly AppDef[], granted: ReadonlySet<string>, type: string, id: string): string | null {
  if (!isKind(type)) return null;
  for (const t of RECORD_TARGETS[type]) {
    const found = findAction(apps, t[0], t[1]);
    if (found && grantsApp(granted, found.app) && grantsAction(granted, found.action)) return pathOf(t, id);
  }
  return null;
}
