// The apps of the home grid, their top menus and their actions (plan W6). Screens are data: an action
// points at view definitions rendered by the generic components in views/ (W7: list).
import type { Namespace } from '../i18n';
import type { FormDef } from '../views/form/types';
import type { ActivityViewDef, AggregateViewDef, CalendarViewDef } from '../views/analysis/types';
import type { KanbanViewDef } from '../views/kanban/types';
import type { ListViewDef } from '../views/list/types';
import type { SettingsDef } from '../views/settings/types';
import { grants, type PermissionCode } from './permissions';

/** A catalogue key with its namespace, e.g. "ventes:menu.devis" (checked against the catalogue by a test). */
export type LabelKey = `${Namespace}:${string}`;
export type AppIcon = 'sales' | 'purchases' | 'stock' | 'settings';
export type AppHue = 'indigo' | 'violet' | 'blue' | 'teal' | 'pink' | 'slate';
export type ViewType = 'list' | 'kanban' | 'calendar' | 'pivot' | 'graph' | 'activity';

export interface MenuNode {
  id: string;
  labelKey: LabelKey;
  /** Leaf: the action it opens. */
  action?: string;
  /** Section header in a dropdown (not clickable) with its indented items. */
  children?: MenuNode[];
  /**
   * Odoo-only entry classed `drop` (W-D4; e.g. "Paiements en ligne": online payment providers, W10c-7):
   * drawn inert in the replica build so the menu box matches the reference, never in the pilot build.
   */
  drop?: true;
  /**
   * Entry kept as a stub in the replica build only (it opens the "not built" page there) and absent from the
   * pilot build, e.g. Équipes commerciales (no sales team in the database; verdict V4 §7).
   */
  replicaOnly?: true;
}

export interface ActionDef {
  titleKey: LabelKey;
  needs: PermissionCode[];
  /** Views this action offers, first = default. Empty = not built yet (empty state). */
  views: ViewType[];
  /** The reference's view buttons in its order (default: list, kanban, calendar, pivot, graph, activity). */
  refViews?: ViewType[];
  /** The list view definition when views has 'list'. */
  // oxlint-disable-next-line typescript/no-explicit-any -- each action has its own op; the def is checked where it is written (defineList)
  list?: ListViewDef<any>;
  /** The kanban cards when views has 'kanban' (W13). */
  // oxlint-disable-next-line typescript/no-explicit-any -- checked where written (defineKanban)
  kanban?: KanbanViewDef<any>;
  /** W14 views, each from its fixed op. */
  // oxlint-disable-next-line typescript/no-explicit-any -- row type checked where written
  calendar?: CalendarViewDef<any>;
  pivot?: AggregateViewDef;
  graph?: AggregateViewDef;
  activity?: ActivityViewDef;
  /** The record screen (/a/:app/:action/:recordId). */
  // oxlint-disable-next-line typescript/no-explicit-any -- typed in its definition
  form?: FormDef<any, any, any>;
  /** A settings page instead of views (catalogue V-20 Paramètres). */
  settings?: SettingsDef;
  /**
   * The query string the action opens with when the URL has none (e.g. "g=customer": the reference's
   * group-by facet "Client" on V-16). Applied once on entry; removing the facet afterwards keeps it removed.
   */
  initialQuery?: string;
}

/** The heavy part of an action (its list / form definitions), per action id. */
// oxlint-disable-next-line typescript/no-explicit-any -- each action has its own op and record types (checked where written)
export type AppScreens = Record<string, Pick<ActionDef, 'list' | 'form' | 'kanban' | 'calendar' | 'pivot' | 'graph' | 'activity' | 'settings'>>;

export interface AppDef {
  id: string;
  nameKey: LabelKey;
  icon: AppIcon;
  hue: AppHue;
  needs: PermissionCode[];
  menu: MenuNode[];
  actions: Record<string, ActionDef>;
  /** Loads the app's screens on first use: one lazy chunk per app (bundle budget, W10b-8). */
  loadScreens?: () => Promise<AppScreens>;
}

const sales = (titleKey: LabelKey, views: ViewType[] = []): ActionDef => ({ titleKey, needs: ['sales.view'], views });
const salesConfig = (titleKey: LabelKey): ActionDef => ({ titleKey, needs: ['sales.manage'], views: [] });
/** V8 configuration lists: one list view, no switcher (V-21 … V-28). */
const configList = (titleKey: LabelKey): ActionDef => ({ titleKey, needs: ['sales.manage'], views: ['list'], refViews: ['list'] });

export const VENTES: AppDef = {
  id: 'ventes',
  nameKey: 'ventes:app',
  icon: 'sales',
  hue: 'indigo',
  needs: ['sales.view'],
  menu: [
    {
      id: 'commandes',
      labelKey: 'ventes:menu.commandes',
      children: [
        { id: 'devis', labelKey: 'ventes:menu.devis', action: 'devis' },
        { id: 'commandes-list', labelKey: 'ventes:menu.commandesList', action: 'commandes' },
        { id: 'equipes', labelKey: 'ventes:menu.equipes', action: 'equipes', replicaOnly: true },
        { id: 'clients', labelKey: 'ventes:menu.clients', action: 'clients' },
      ],
    },
    {
      id: 'a-facturer',
      labelKey: 'ventes:menu.aFacturer',
      children: [
        { id: 'commandes-a-facturer', labelKey: 'ventes:menu.commandesAFacturer', action: 'a-facturer' },
        { id: 'ventes-incitatives', labelKey: 'ventes:menu.ventesIncitatives', action: 'ventes-incitatives' },
        // Mosaid (V5): posted delivery notes not invoiced yet (no such entry in the reference menu)
        { id: 'livraisons-a-facturer', labelKey: 'ventes:menu.livraisonsAFacturer', action: 'livraisons-a-facturer' },
      ],
    },
    {
      id: 'produits',
      labelKey: 'ventes:menu.produits',
      children: [
        { id: 'produits-list', labelKey: 'ventes:menu.produitsList', action: 'produits' },
        { id: 'variantes', labelKey: 'ventes:menu.variantes', action: 'variantes' },
      ],
    },
    {
      id: 'analyse',
      labelKey: 'ventes:menu.analyse',
      children: [
        { id: 'analyse-ventes', labelKey: 'ventes:menu.analyseVentes', action: 'analyse-ventes' },
        // V-14 / V-15: no salesperson dimension, no per-line aggregate yet (V7 gaps): replica build only
        { id: 'analyse-vendeurs', labelKey: 'ventes:menu.analyseVendeurs', action: 'analyse-vendeurs', replicaOnly: true },
        { id: 'analyse-produits', labelKey: 'ventes:menu.analyseProduits', action: 'analyse-produits', replicaOnly: true },
        { id: 'analyse-clients', labelKey: 'ventes:menu.analyseClients', action: 'analyse-clients' },
      ],
    },
    {
      id: 'configuration',
      labelKey: 'ventes:menu.configuration',
      children: [
        { id: 'parametres', labelKey: 'ventes:menu.parametres', action: 'parametres' },
        { id: 'config-equipes', labelKey: 'ventes:menu.configEquipes', action: 'config-equipes', replicaOnly: true },
        {
          id: 'bons-de-commandes',
          labelKey: 'ventes:menu.bonsDeCommandes',
          children: [
            // V8: no shipping-method / sales-tag table in the database (gaps): replica build only
            { id: 'modes-expedition', labelKey: 'ventes:menu.modesExpedition', action: 'modes-expedition', replicaOnly: true },
            { id: 'etiquettes', labelKey: 'ventes:menu.etiquettes', action: 'etiquettes', replicaOnly: true },
          ],
        },
        {
          id: 'config-produits',
          labelKey: 'ventes:menu.configProduits',
          children: [
            // V8: no product attribute / category table (gaps): replica build only
            { id: 'attributs', labelKey: 'ventes:menu.attributs', action: 'attributs', replicaOnly: true },
            { id: 'categories-produits', labelKey: 'ventes:menu.categoriesProduits', action: 'categories-produits', replicaOnly: true },
          ],
        },
        {
          id: 'paiements-en-ligne',
          labelKey: 'ventes:menu.paiementsEnLigne',
          drop: true,
          children: [
            { id: 'fournisseurs-paiement', labelKey: 'ventes:menu.fournisseursPaiement', drop: true },
            { id: 'modes-paiement', labelKey: 'ventes:menu.modesPaiement', drop: true },
          ],
        },
        {
          id: 'unites-mesure',
          labelKey: 'ventes:menu.unitesMesure',
          children: [{ id: 'categories-udm', labelKey: 'ventes:menu.categoriesUdm', action: 'categories-udm' }],
        },
      ],
    },
  ],
  loadScreens: () => import('./ventes/screens').then((m) => m.SCREENS),
  actions: {
    devis: sales('ventes:menu.devis', ['list', 'kanban', 'calendar', 'pivot', 'graph', 'activity']),
    // V-05: same views as the Devis (calendar on orders.calendar since verdict V4 Brief B)
    commandes: sales('ventes:commandes.title', ['list', 'kanban', 'calendar', 'pivot', 'graph', 'activity']),
    equipes: sales('ventes:menu.equipes'),
    // V-07: kanban by default, list
    clients: { titleKey: 'ventes:menu.clients', needs: ['partners.view'], views: ['kanban', 'list'], refViews: ['kanban', 'list'] },
    // V-08: the reference's view order (Activity = stub); V5 dialog on the selection and on the order form
    'a-facturer': { ...sales('ventes:menu.commandesAFacturer', ['list', 'calendar', 'graph', 'pivot', 'kanban']), refViews: ['list', 'calendar', 'graph', 'pivot', 'kanban', 'activity'] },
    // V-09: always empty (no upsell rule in the database), the reference's help box
    'ventes-incitatives': { ...sales('ventes:menu.ventesIncitatives', ['list']), refViews: ['list', 'calendar', 'graph', 'pivot', 'kanban', 'activity'] },
    'livraisons-a-facturer': { ...sales('ventes:aFacturer.deliveries.title', ['list']), refViews: ['list'] },
    // V5: the invoices made from orders / delivery notes (breadcrumb of the invoice form; not in the menu)
    factures: { ...sales('ventes:factures.title', ['list']), refViews: ['list'] },
    // V-10: kanban by default, list (Activité = stub); V-12: list by default, kanban (one item = one variant)
    produits: { ...sales('ventes:menu.produitsList', ['kanban', 'list']), refViews: ['kanban', 'list', 'activity'] },
    variantes: { ...sales('ventes:menu.variantes', ['list', 'kanban']), refViews: ['list', 'kanban', 'activity'] },
    // V7 (V-13 … V-16): graph by default, pivot; V-13's list of order lines has no op yet (stub button)
    'analyse-ventes': { ...sales('ventes:analyse.title.ventes', ['graph', 'pivot']), refViews: ['graph', 'pivot', 'list'] },
    'analyse-vendeurs': { ...sales('ventes:analyse.title.vendeurs', ['graph', 'pivot']), refViews: ['graph', 'pivot'] },
    'analyse-produits': { ...sales('ventes:analyse.title.produits', ['graph', 'pivot']), refViews: ['graph', 'pivot'] },
    'analyse-clients': { ...sales('ventes:analyse.title.clients', ['graph', 'pivot']), refViews: ['graph', 'pivot'], initialQuery: 'g=customer' },
    parametres: salesConfig('ventes:menu.parametres'),
    // V8 (V-21 … V-25): stub lists, replica build only (the pilot build shows "not built" on a direct link)
    'config-equipes': configList('ventes:menu.configEquipes'),
    'modes-expedition': configList('ventes:menu.modesExpedition'),
    etiquettes: configList('ventes:menu.etiquettes'),
    attributs: configList('ventes:menu.attributs'),
    'categories-produits': configList('ventes:menu.categoriesProduits'),
    // V-28 on units.list / units.save: one row per unit (no unit categories in the database)
    'categories-udm': configList('ventes:configuration.units.title'),
  },
};

/** Built apps only (plan Block 3: the home grid shows only built apps). */
export const APPS: readonly AppDef[] = [VENTES];

/** The menu without the entries whose action is not granted; empty sections dropped. */
export function visibleMenu(app: AppDef, granted: ReadonlySet<string>, stubs = false): MenuNode[] {
  const walk = (nodes: MenuNode[]): MenuNode[] =>
    nodes.flatMap((n) => {
      if (n.drop) return stubs ? [n] : [];
      if (n.replicaOnly && !stubs) return [];
      if (n.action) {
        const a = app.actions[n.action];
        return a && grants(granted, a.needs) ? [n] : [];
      }
      const children = walk(n.children ?? []);
      // a drop entry alone never keeps a section on screen
      return children.some((c) => !c.drop) ? [{ ...n, children }] : [];
    });
  return walk(app.menu);
}

/** First action reachable from the visible menu (the app tile opens it). */
export function firstAction(app: AppDef, granted: ReadonlySet<string>): string | null {
  const find = (nodes: MenuNode[]): string | null => {
    for (const n of nodes) {
      if (n.action) return n.action;
      const c = find(n.children ?? []);
      if (c) return c;
    }
    return null;
  };
  return find(visibleMenu(app, granted));
}

/** Apps whose `needs` are granted and that have at least one granted action. */
export function visibleApps(apps: readonly AppDef[], granted: ReadonlySet<string>): AppDef[] {
  return apps.filter((a) => grants(granted, a.needs) && firstAction(a, granted) !== null);
}

export function findAction(apps: readonly AppDef[], appId: string, actionId: string): { app: AppDef; action: ActionDef } | null {
  const app = apps.find((a) => a.id === appId);
  const action = app && Object.hasOwn(app.actions, actionId) ? app.actions[actionId] : undefined;
  return app && action ? { app, action } : null;
}

export function allLabelKeys(apps: readonly AppDef[]): LabelKey[] {
  const keys: LabelKey[] = [];
  const walk = (nodes: MenuNode[]) => {
    for (const n of nodes) {
      keys.push(n.labelKey);
      walk(n.children ?? []);
    }
  };
  for (const a of apps) {
    keys.push(a.nameKey);
    walk(a.menu);
    for (const act of Object.values(a.actions)) keys.push(act.titleKey);
  }
  return keys;
}
