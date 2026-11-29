// Inventaire (catalogue inventaire.md I-00 … I-57; plan web-next W7a). The tile, its menus and actions; the screens
// load on first use (screens.ts, one lazy chunk). Live: Vue d'ensemble (operation-type cards), Réceptions
// (receipts.*), Livraisons (deliveries.*), Interne (transfers.list + stock.transfer), Rebut (transfers.list
// to_damaged + stock.scrap), Réassort (stock.reorder), Produits / Variantes (the Ventes screens + stock smart
// buttons from items.get), Analyse › Stock (stock.items), Emplacements (stock.on_hand), Historique des
// déplacements (stock.moves), Configuration › Entrepôts / Emplacements (locations.*), Catégories UdM (units.*).
// L3 (2026-11-25): Ajustements (count sheets), Retours fournisseurs, Analyse › Lots. Replica build only (no op or no
// data; gaps I-00): Fabrications (other app), Vieillissement / Performance, Paramètres, Types d'opérations, Stratégies de rangement,
// Catégories de produits, Attributs, Conditionnements, Règles de réassort, Modes d'expédition.
// Who sees what is the server's: levels and locations every member (a site store only for those its row rule lets
// in), the ledger and transfers stock.view_movements, receipts purchases.view, delivery notes sales.view. The tile
// needs stock.view_movements: the code every stock template holds (magasin, production, chef de chantier); the
// other people read stock levels on the product screens of Ventes / Achats.
import type { PermissionCode } from '../permissions';
import type { ActionDef, AppDef, LabelKey, MenuNode, ViewType } from '../registry';

const m = (id: string): LabelKey => `inventaire:menu.${id}` as LabelKey;
const leaf = (id: string, action = id, replicaOnly = false): MenuNode => ({ id, labelKey: m(id), action, ...(replicaOnly ? { replicaOnly: true as const } : {}) });
const head = (id: string, children: MenuNode[]): MenuNode => ({ id, labelKey: m(id), children });
const act = (titleKey: LabelKey, needs: PermissionCode[], views: ViewType[] = [], refViews?: ViewType[]): ActionDef => ({ titleKey, needs, views, ...(refViews ? { refViews } : {}) });

/** Transfer lists of the reference (I-10): List · Kanban · Calendar · Activity. */
const PICKING_VIEWS: ViewType[] = ['list', 'kanban', 'calendar', 'activity'];

export const INVENTAIRE: AppDef = {
  id: 'inventaire',
  recordActionMenu: true,
  nameKey: 'inventaire:app',
  icon: 'stock',
  hue: 'blue',
  needs: ['stock.view_movements'],
  menu: [
    leaf('apercu'),
    head('operations', [
      head('h-transferts', [leaf('receptions'), leaf('livraisons'), leaf('retours'), leaf('retours-fournisseurs'), leaf('interne'), leaf('fabrications', 'fabrications', true)]),
      head('h-ajustements', [leaf('ajustements'), leaf('rebut')]),
      head('h-approvisionnement', [leaf('reassort')]),
    ]),
    head('produits-menu', [leaf('produits'), leaf('variantes')]),
    head('analyse-menu', [leaf('stock'), leaf('emplacements'), leaf('lots'), leaf('historique'), leaf('vieillissement', 'vieillissement', true), leaf('performance', 'performance', true)]),
    head('configuration-menu', [
      leaf('parametres', 'parametres', true),
      head('h-entrepot', [leaf('entrepots'), leaf('config-emplacements'), leaf('types-operations', 'types-operations', true), leaf('strategies', 'strategies', true)]),
      head('h-produits', [leaf('categories-produits', 'categories-produits', true), leaf('attributs', 'attributs', true), leaf('conditionnements', 'conditionnements', true), leaf('regles-reassort', 'regles-reassort', true)]),
      head('h-udm', [leaf('categories-udm')]),
      head('h-livraison', [leaf('modes-expedition', 'modes-expedition', true)]),
    ]),
  ],
  screenLoaders: { reassort: () => import('./reassort.screen').then((x) => x.REASSORT_SCREEN) },
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    // I-01: the operation-type cards; one card per document kind the person may see
    apercu: act('inventaire:overview.title', []),
    receptions: act(m('receptions'), ['purchases.view'], ['list', 'kanban'], PICKING_VIEWS),
    livraisons: act(m('livraisons'), ['sales.view'], ['list', 'kanban'], PICKING_VIEWS),
    // GW5: bons de retour (delivery_returns.list / get, sales.view); born on a posted delivery note
    retours: act(m('retours'), ['sales.view'], ['list', 'kanban'], PICKING_VIEWS),
    // I-16: List · Kanban · Calendar in the reference
    interne: act('inventaire:transfers.title', ['stock.view_movements'], ['list'], ['list', 'kanban', 'calendar']),
    fabrications: act(m('fabrications'), [], [], ['list', 'kanban', 'calendar', 'activity']),
    // L3: count sheets (stock_counts.*); Nouveau with stock.post, Valider with stock.correct + PIN
    ajustements: act('inventaire:counts.title', ['stock.view_movements'], ['list'], ['list']),
    // L3: returns to the supplier from a posted receipt (supplier_returns.*, purchases.view)
    'retours-fournisseurs': act(m('retours-fournisseurs'), ['purchases.view'], ['list'], ['list']),
    // L3: lots by place, FEFO order (stock_lots.list)
    lots: act(m('lots'), ['stock.view_movements'], ['list'], ['list']),
    // I-21: List · Kanban · Pivot · Graphique
    rebut: act('inventaire:scrap.title', ['stock.view_movements'], ['list'], ['list', 'kanban', 'pivot', 'graph']),
    reassort: act(m('reassort'), [], ['list'], ['list']),
    // I-30 kanban by default, list; I-32 list, kanban
    produits: act(m('produits'), [], ['kanban', 'list'], ['kanban', 'list']),
    variantes: act(m('variantes'), [], ['list', 'kanban'], ['list', 'kanban']),
    stock: act(m('stock'), [], ['list'], ['list']),
    // I-41: List · Tableau croisé dynamique · Graphique
    emplacements: act(m('emplacements'), [], ['list'], ['list', 'pivot', 'graph']),
    // I-42: List · Kanban · Tableau croisé dynamique
    historique: act(m('historique'), ['stock.view_movements'], ['list'], ['list', 'kanban', 'pivot']),
    vieillissement: act(m('vieillissement'), [], [], ['pivot', 'list', 'graph']),
    performance: act('inventaire:performance.title', [], [], ['graph', 'pivot']),
    parametres: act(m('parametres'), []),
    entrepots: act(m('entrepots'), [], ['list'], ['list']),
    'config-emplacements': act(m('config-emplacements'), [], ['list'], ['list']),
    'types-operations': act(m('types-operations'), [], ['list'], ['list']),
    strategies: act(m('strategies'), [], ['list'], ['list']),
    'categories-produits': act(m('categories-produits'), [], ['list'], ['list']),
    attributs: act(m('attributs'), [], ['list'], ['list']),
    conditionnements: act(m('conditionnements'), [], ['list'], ['list']),
    'regles-reassort': act(m('regles-reassort'), [], ['list'], ['list']),
    'categories-udm': act(m('categories-udm'), [], ['list'], ['list']),
    'modes-expedition': act(m('modes-expedition'), [], ['list'], ['list']),
  },
};
