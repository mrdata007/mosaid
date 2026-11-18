// Fabrication (catalogue fabrication.md F-00 … F-52; plan new apps §7 W7b, workshop pilot gate). The tile, its
// menus and actions; the screens load on first use (screens.ts, one lazy chunk). Ali's Odoo app is empty: the
// reference is the empty states and the new forms.
// Live: Ordres de fabrication = production runs (runs.list / runs.get; Nouveau = runs.create, Clôturer =
// runs.close, Anormal = runs.set_abnormal; production.manage), the run's Vue d'ensemble (step minutes for every
// reader, labour only with costs.view: the server sends null without it), Rebut (the Inventaire screen), Produits /
// Variantes (the Inventaire product screens), Produits fabriqués (products.* with their steps; catalog.edit).
// Mosaid only (no reference): Consommations à valider (usages.to_confirm / confirm / reject; production.confirm),
// Atelier en direct (runs.open: who is on which step now). The shop-floor screens of the workers are Block 4.
// Replica build only (no op; gaps F-00): Ordres de déconstruction, Nomenclatures (no BoM table), Analyse de la
// production (no runs aggregate), Paramètres.
// Who sees the tile: production.manage or production.confirm (the office side of the production template; every
// member may read runs through the API, but the tile is for the people who run the workshop).
import type { PermissionCode } from '../permissions';
import type { ActionDef, AppDef, LabelKey, MenuNode, ViewType } from '../registry';

const m = (id: string): LabelKey => `fabrication:menu.${id}` as LabelKey;
const leaf = (id: string, action = id, replicaOnly = false): MenuNode => ({ id, labelKey: m(id), action, ...(replicaOnly ? { replicaOnly: true as const } : {}) });
const head = (id: string, children: MenuNode[]): MenuNode => ({ id, labelKey: m(id), children });

/** The office side of production: either code opens the app. */
export const PRODUCTION_OFFICE: PermissionCode[] = ['production.manage', 'production.confirm'];
const act = (titleKey: LabelKey, needs: PermissionCode[], views: ViewType[] = [], refViews?: ViewType[]): ActionDef => ({
  titleKey,
  needs,
  anyOf: PRODUCTION_OFFICE,
  views,
  ...(refViews ? { refViews } : {}),
});

/** F-01: List · Kanban · Calendar · Tableau croisé dynamique · Graphique · Activity. */
const MO_VIEWS: ViewType[] = ['list', 'kanban', 'calendar', 'pivot', 'graph', 'activity'];

export const FABRICATION: AppDef = {
  id: 'fabrication',
  nameKey: 'fabrication:app',
  icon: 'stock',
  hue: 'teal',
  needs: [],
  menu: [
    head('operations', [
      leaf('ordres'),
      leaf('deconstruction', 'deconstruction', true),
      leaf('rebut'),
      // Mosaid: the office side of the shop floor (no reference entry)
      leaf('consommations'),
      leaf('atelier'),
    ]),
    head('produits-menu', [leaf('produits'), leaf('variantes'), leaf('nomenclatures', 'nomenclatures', true), leaf('fiches')]),
    head('analyse-menu', [leaf('analyse', 'analyse', true)]),
    head('configuration-menu', [leaf('parametres', 'parametres', true)]),
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    ordres: act(m('ordres'), [], ['list', 'kanban'], MO_VIEWS),
    // F-03: opened from the run's "Vue d'ensemble" button (?run=<id>), no menu entry
    'vue-ensemble': act('fabrication:overview.title', []),
    deconstruction: act(m('deconstruction'), [], ['list'], ['list', 'kanban', 'activity']),
    rebut: act('fabrication:scrap.title', ['stock.view_movements'], ['list'], ['list', 'kanban', 'pivot', 'graph']),
    consommations: act(m('consommations'), ['production.confirm']),
    atelier: act(m('atelier'), []),
    // F-20 kanban by default, list; F-22 list, kanban
    produits: act(m('produits'), [], ['kanban', 'list'], ['kanban', 'list']),
    variantes: act(m('variantes'), [], ['list', 'kanban'], ['list', 'kanban']),
    nomenclatures: act(m('nomenclatures'), [], ['list'], ['list', 'kanban']),
    fiches: act(m('fiches'), [], ['list'], ['list']),
    analyse: act(m('analyse'), [], [], ['graph', 'pivot']),
    parametres: act(m('parametres'), []),
  },
};
