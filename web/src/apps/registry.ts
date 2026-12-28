// The apps of the home grid, their top menus and their actions (plan W6). Screens are data: an action
// points at view definitions rendered by the generic components in views/ (W7: list).
import type { Namespace } from '../i18n';
import { reports as cgncReports } from './comptabilite/ledger/model';
import type { ComponentType } from 'react';
import type { FormDef } from '../views/form/types';
import type { ActivityViewDef, AggregateViewDef, CalendarViewDef } from '../views/analysis/types';
import type { KanbanViewDef } from '../views/kanban/types';
import type { ListViewDef } from '../views/list/types';
import type { SettingsDef } from '../views/settings/types';
import { showStubs } from '../views/replica';
import { grants, type PermissionCode } from './permissions';
import { INVENTAIRE } from './inventaire/app';
import { PROJET } from './projets/app';
import { FABRICATION } from './fabrication/app';
import { VERIFICATION } from './verification/app';
import { MARCHES } from './marches/app';
import { CHANTIERS } from './chantiers/app';
import { CONTACTS } from './contacts/app';
import { EMPLOYES } from './employes/app';
import { PARAMETRES } from './parametres/app';
import { ACCUEIL } from './accueil/app';
import { POINTAGE } from './pointage/app';
import { CRM } from './crm/app';
import { INBOX } from './inbox/app';
import { POSTE } from './poste/app';
import { PAIE } from './paie/app';
import { CALCULATEUR } from './calculateur/app';
import { CAPTURE } from './capture/app';
import { FINANCE } from './finance/app';
import { MESSAGES } from './messages/app';

/** A catalogue key with its namespace, e.g. "ventes:menu.devis" (checked against the catalogue by a test). */
export type LabelKey = `${Namespace}:${string}`;
export type AppIcon = 'sales' | 'purchases' | 'stock' | 'settings' | 'documents';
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
  /** A small count drawn after the entry's label (e.g. Marchés › Recommandés: new matches of the saved searches); null = nothing. */
  badge?: ComponentType;
}

/** Shell-only capabilities from a company-scoped read, never assignable permission codes. */
export type FinanceCapability = 'finance:enabled' | 'finance:weekly' | 'finance:receivables' | 'finance:exposure' | 'finance:cash' | 'finance:taxSocial';
export type AppCapability = FinanceCapability | 'capture-enabled';

export interface ActionDef {
  titleKey: LabelKey;
  needs: PermissionCode[];
  capability?: AppCapability;
  /** At least one of these too (e.g. the Comptabilité home: any of its sections), besides `needs`. */
  anyOf?: PermissionCode[];
  /**
   * The pricing plan the screen's ops need (0420): hidden when the company's plan is lower (the shell
   * adds planLockedToken(tier) to the granted set; without it, e.g. in a test, the screen shows).
   */
  plan?: 'pro' | 'marches';
  /** A cash forecast screen (2026-12-18): hidden on Atelier and while the plan is not known (cashForecastSold). */
  forecast?: true;
  /**
   * Hidden from a site-scoped person (site codes, no sites.view_all: the server's app.stock_site_scoped, 0171), who never
   * sees money there whatever the role ticks (e.g. Calculateur money pages, 1446). The server refuses them anyway.
   */
  notSiteScoped?: true;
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
  /** A screen of its own instead of views (e.g. the Comptabilité home cards, C-01). */
  page?: ComponentType;
  /**
   * The action exists in the replica build only: in the pilot build it is unreachable even by URL (findAction answers null,
   * the route goes home). The Comptabilité stubs, among them the accountant's ledger screens, which open only after the
   * accountant's review (Codex re-review finding 6).
   */
  replicaOnly?: true;
  /**
   * The query string the action opens with when the URL has none (e.g. "g=customer": the reference's
   * group-by facet "Client" on V-16). Applied once on entry; removing the facet afterwards keeps it removed.
   */
  initialQuery?: string;
  /** Opening filters for the owner when the URL has no explicit filters. */
  ownerFilters?: string[];
  /**
   * The rights of the tabs of this action's record form, which load with the screens: first-load code (the
   * assistant's page context) must know a screen hosts pay without loading it. Kept in step with the forms by
   * assistant/__tests__/page-context-pay.test.ts.
   */
  tabNeeds?: PermissionCode[];
}

/** The heavy part of an action (its list / form definitions), per action id. */
// oxlint-disable-next-line typescript/no-explicit-any -- each action has its own op and record types (checked where written)
export type AppScreens = Record<string, Pick<ActionDef, 'list' | 'form' | 'kanban' | 'calendar' | 'pivot' | 'graph' | 'activity' | 'settings' | 'page'>>;

export interface AppDef {
  id: string;
  nameKey: LabelKey;
  icon: AppIcon;
  hue: AppHue;
  needs: PermissionCode[];
  capability?: AppCapability;
  /** At least one of these too, besides `needs` (e.g. Ventes: the office's sales.view or a rep's sales.own). */
  anyOf?: PermissionCode[];
  menu: MenuNode[];
  actions: Record<string, ActionDef>;
  /** Loads the app's screens on first use: one lazy chunk per app (bundle budget, W10b-8). */
  loadScreens?: () => Promise<AppScreens>;
  /** Small entry points for pages that can render without the rest of their app. */
  screenLoaders?: Record<string, () => Promise<AppScreens>>;
  /** Customer forms give the next task one primary button and move destructive actions into Actions. */
  recordActionMenu?: boolean;
}

const sales = (titleKey: LabelKey, views: ViewType[] = []): ActionDef => ({ titleKey, needs: ['sales.view'], views });
const salesConfig = (titleKey: LabelKey): ActionDef => ({ titleKey, needs: ['sales.manage'], views: [] });
/** V8 configuration lists: one list view, no switcher (V-21 … V-28). */
const configList = (titleKey: LabelKey): ActionDef => ({ titleKey, needs: ['sales.manage'], views: ['list'], refViews: ['list'] });

export const VENTES: AppDef = {
  id: 'ventes',
  recordActionMenu: true,
  nameKey: 'ventes:app',
  icon: 'sales',
  hue: 'indigo',
  // GW3: the office (sales.view) or a rep (sales.own: his Mes clients screen only); every action has its own needs
  needs: [],
  anyOf: ['sales.view', 'sales.own'],
  menu: [
    {
      id: 'commandes',
      labelKey: 'ventes:menu.commandes',
      children: [
        { id: 'devis', labelKey: 'ventes:menu.devis', action: 'devis' },
        { id: 'commandes-list', labelKey: 'ventes:menu.commandesList', action: 'commandes' },
        { id: 'equipes', labelKey: 'ventes:menu.equipes', action: 'equipes', replicaOnly: true },
        { id: 'clients', labelKey: 'ventes:menu.clients', action: 'clients' },
        // W5-3: debt collection reminders queue (collection.view)
        { id: 'relances', labelKey: 'ventes:menu.relances', action: 'relances' },
        // GW3 (M-V-40): the rep's phone screen (sales.own)
        { id: 'mes-clients', labelKey: 'ventes:menu.mesClients', action: 'mes-clients' },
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
        // GW2 (V-41): Produits › Listes de prix
        { id: 'listes-prix', labelKey: 'ventes:menu.listesPrix', action: 'listes-prix' },
      ],
    },
    {
      id: 'analyse',
      labelKey: 'ventes:menu.analyse',
      children: [
        { id: 'analyse-ventes', labelKey: 'ventes:menu.analyseVentes', action: 'analyse-ventes' },
        // V-14: orders.aggregate by salesperson (0166); V-15: no per-line aggregate yet (V7 gaps): replica build only
        { id: 'analyse-vendeurs', labelKey: 'ventes:menu.analyseVendeurs', action: 'analyse-vendeurs' },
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
        // GW2 (M-): the discount limits per role / person
        { id: 'limites-remise', labelKey: 'ventes:menu.limitesRemise', action: 'limites-remise' },
        // GW3 (M-): who sees which customers; GW3: the delivery zones; GW2c: the credit warning threshold
        { id: 'portee-vendeurs', labelKey: 'ventes:menu.porteeVendeurs', action: 'portee-vendeurs' },
        { id: 'zones-livraison', labelKey: 'ventes:menu.zonesLivraison', action: 'zones-livraison' },
        { id: 'alerte-credit', labelKey: 'ventes:menu.alerteCredit', action: 'alerte-credit' },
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
          children: [
            { id: 'categories-udm', labelKey: 'ventes:menu.categoriesUdm', action: 'categories-udm' },
            // GW1 (I-88 / I-90): the items' packagings and their barcodes
            { id: 'conditionnements', labelKey: 'ventes:menu.conditionnements', action: 'conditionnements' },
            { id: 'codes-barres', labelKey: 'ventes:menu.codesBarres', action: 'codes-barres' },
          ],
        },
      ],
    },
  ],
  loadScreens: () => import('./ventes/screens').then((m) => m.SCREENS),
  actions: {
    devis: { ...sales('ventes:menu.devis', ['list', 'kanban', 'calendar', 'pivot', 'graph', 'activity']), ownerFilters: [] },
    // V-05: same views as the Devis (calendar on orders.calendar since verdict V4 Brief B)
    commandes: sales('ventes:commandes.title', ['list', 'kanban', 'calendar', 'pivot', 'graph', 'activity']),
    equipes: sales('ventes:menu.equipes'),
    // V-07: kanban by default, list
    clients: { titleKey: 'ventes:menu.clients', needs: ['partners.view'], views: ['kanban', 'list'], refViews: ['kanban', 'list'] },
    // W5-3: Relances queue (accessible from Ventes and Comptabilité)
    relances: { titleKey: 'ventes:menu.relances', needs: ['collection.view'], views: [] },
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
    // wholesale GW1 / GW2: nothing of the prices without sale_prices.view; limits need pricelists.manage
    'listes-prix': { titleKey: 'ventes:menu.listesPrix', needs: ['sales.view', 'sale_prices.view'], views: ['list'], refViews: ['list', 'kanban'] },
    'limites-remise': { titleKey: 'ventes:wholesale.limits.title', needs: ['pricelists.manage'], views: [] },
    // GW3 / GW2c (M-): rep scopes (pricelists.manage, as Limites de remise), zones (partners.edit), credit % (credit.manage, PIN)
    'portee-vendeurs': { titleKey: 'ventes:reps.scopes.title', needs: ['pricelists.manage'], views: [] },
    'zones-livraison': { titleKey: 'ventes:reps.zones.title', needs: ['partners.edit'], views: [] },
    'alerte-credit': { titleKey: 'ventes:credit.settings.title', needs: ['credit.manage'], views: [] },
    // GW3 (M-V-40): Mes clients / Ma commande, phone width first, online only; rep.* ops only
    'mes-clients': { titleKey: 'ventes:reps.mine.title', needs: ['sales.own'], views: [] },
    conditionnements: configList('ventes:wholesale.lists.packagingsTitle'),
    'codes-barres': configList('ventes:wholesale.lists.barcodesTitle'),
  },
};

/** The app's `needs` and, when it has one, at least one of `anyOf`. */
export function grantsApp(granted: ReadonlySet<string>, a: Pick<AppDef, 'needs' | 'anyOf' | 'capability'>): boolean {
  if (a.capability && (showStubs() || !granted.has(a.capability))) return false;
  return grants(granted, a.needs) && (!a.anyOf || a.anyOf.some((c) => granted.has(c)));
}

/** A site person (same codes as the server's app.stock_site_scoped, 0171; an owner holds sites.view_all). */
export function siteScoped(granted: ReadonlySet<string>): boolean {
  return !granted.has('sites.view_all') && (granted.has('sites.view') || granted.has('site_requests.draft') || granted.has('attendance.draft'));
}

/** Put in the granted set by the shell when the company's plan does not include `tier` (never a permission code). */
/** planLockedToken('unknown'): put in by the shell while plan.status is not known (pending or failed); only the cash forecast reads it. */
export const planLockedToken = (tier: 'pro' | 'marches' | 'unknown'): string => `plan-locked:${tier}`;

/**
 * 2026-12-18: the cash forecast is sold in Pro and Marchés only. Absent on Atelier AND while the plan is not known
 * (fail closed: nothing drawn, nothing called). Outside the shell (no PermissionsProvider) nothing is locked.
 */
export function cashForecastSold(granted: ReadonlySet<string>): boolean {
  return !granted.has(planLockedToken('pro')) && !granted.has(planLockedToken('unknown'));
}

/** The action's `needs` and, when it has one, at least one of `anyOf`; not when its plan is locked. */
export function grantsAction(granted: ReadonlySet<string>, a: Pick<ActionDef, 'needs' | 'anyOf' | 'capability' | 'plan' | 'notSiteScoped' | 'forecast'>): boolean {
  if (a.plan && granted.has(planLockedToken(a.plan))) return false;
  if (a.forecast && !cashForecastSold(granted)) return false;
  if (a.notSiteScoped && siteScoped(granted)) return false;
  return grantsApp(granted, a);
}

// ---- Comptabilité (catalogue comptabilite.md C-00 … C-77; plan §7 W3) ---------------------------------------
// Live: the home cards (accounting.dashboard), customer invoices / credit notes / payments, vendor bills /
// refunds / supplier payments, suppliers, customers (the Ventes screens), Paramètres (owner switches) and
// Taxes (vat.rates). The working reports use the CGNC ledger (0300-0314). The reference catalogue's
// unfinished screens remain replica-only, including the original preview URLs.
const compta = (titleKey: LabelKey, needs: PermissionCode[], views: ViewType[] = [], refViews?: ViewType[]): ActionDef => ({ titleKey, needs, views, ...(refViews ? { refViews } : {}) });
/** Replica-only menu entries and their "not built" actions (hidden when stubs=false; gaps C-00). */
const COMPTA_STUBS = [
  'montants-a-regler', 'produits', 'montants-fournisseurs', 'notes-de-frais', 'produits-fournisseurs',
  'pieces', 'ecritures', 'transferts', 'analytiques', 'immobilisations', 'verrouillage',
  'bilan', 'compte-resultat', 'flux-tresorerie', 'resume-general', 'grand-livre', 'balance-generale', 'rapport-journal',
  'livre-tiers', 'analyse-factures', 'amortissement', 'charges-avance', 'produits-avance', 'rapports-analytiques',
  'conditions-paiement', 'niveaux-relance', 'incoterms', 'ajouter-banque', 'modeles-reconciliation', 'synchronisation', 'plan-comptable', 'journaux',
  'devises', 'positions-fiscales', 'groupes-journaux', 'unites-fiscales', 'fournisseurs-paiement', 'modeles-actif', 'categories-produits',
  'modeles-distribution', 'comptes-analytiques', 'plans-analytiques',
] as const;
const cs = (id: (typeof COMPTA_STUBS)[number]): MenuNode => ({ id, labelKey: `compta:menu.${id}` as LabelKey, action: id, replicaOnly: true });
const ch = (id: string, children: MenuNode[]): MenuNode => ({ id, labelKey: `compta:menu.${id}` as LabelKey, children });
const cl = (id: string): MenuNode => ({ id, labelKey: `compta:menu.${id}` as LabelKey, action: id });

export const COMPTABILITE: AppDef = {
  id: 'comptabilite',
  nameKey: 'compta:app',
  icon: 'sales',
  hue: 'teal',
  needs: [],
  menu: [
    cl('tableau-de-bord'),
    ch('clients-menu', [cl('factures'), cl('avoirs'), cs('montants-a-regler'), cl('paiements'), cl('paiements-proposes'), cl('portefeuille'), cl('remises'), cl('releve-client'), cl('relances'), cs('produits'), cl('clients')]),
    ch('fournisseurs-menu', [cl('factures-fournisseurs'), cl('remboursements'), cs('montants-fournisseurs'), cl('paiements-fournisseurs'), cl('cheques-emis'), cl('lettres-banque'), cl('carnets'), cl('factures-hors-delai'), cs('notes-de-frais'), cs('produits-fournisseurs'), cl('fournisseurs')]),
    ch('comptabilite-menu', [ch('h-journaux', [cs('pieces'), cs('ecritures')]), ch('h-gestion', [cs('transferts'), cs('analytiques'), cs('immobilisations')]), ch('h-actions', [cl('rapprocher'), cl('cloture-periode'), cs('verrouillage')])]),
    ch('analyse-menu', [
      ch('h-cgnc', [...cgncReports.map(cl), cl('declaration-tva')]),
      ch('h-releve', [cs('bilan'), cs('compte-resultat'), cs('flux-tresorerie'), cl('tresorerie-previsionnelle'), cs('resume-general'), cl('rapport-taxes')]),
      ch('h-audit', [cs('grand-livre'), cs('balance-generale'), cs('rapport-journal')]),
      ch('h-partenaires', [cs('livre-tiers'), cl('balance-clients'), cl('balance-fournisseurs')]),
      ch('h-finance-agent', [cl('lettres-finance'), cl('alertes-finance'), cl('reglages-finance')]),
      ch('h-analyse-gestion', [cs('analyse-factures'), cs('amortissement'), cs('charges-avance'), cs('produits-avance'), cs('rapports-analytiques')]),
    ]),
    ch('configuration-menu', [
      cl('parametres'),
      ch('h-facturation', [cs('conditions-paiement'), cs('niveaux-relance'), cs('incoterms')]),
      ch('h-banques', [cl('comptes-bancaires'), cs('ajouter-banque'), cs('modeles-reconciliation'), cs('synchronisation')]),
      ch('h-comptabilite', [cs('plan-comptable'), cl('taxes'), cs('journaux'), cs('devises'), cs('positions-fiscales'), cs('groupes-journaux'), cs('unites-fiscales')]),
      ch('h-paiements', [cs('fournisseurs-paiement')]),
      ch('h-config-gestion', [cs('modeles-actif'), cs('categories-produits')]),
      ch('h-analytique', [cs('modeles-distribution'), cs('comptes-analytiques'), cs('plans-analytiques')]),
    ]),
  ],
  screenLoaders: { 'tableau-de-bord': () => import('./comptabilite/dashboard').then((m) => ({ 'tableau-de-bord': { page: m.ComptaDashboard } })) },
  loadScreens: () => import('./comptabilite/screens').then((m) => m.SCREENS),
  actions: {
    ...(Object.fromEntries(COMPTA_STUBS.map((id) => [id, { ...compta(`compta:menu.${id}` as LabelKey, []), replicaOnly: true }])) as Record<string, ActionDef>),
    ...Object.fromEntries(cgncReports.map((id) => [id, compta(`compta:menu.${id}` as LabelKey, ['ledger.view'])])),
    // C-01: one card per section the person may see (accounting.dashboard answers null for the others)
    'tableau-de-bord': { titleKey: 'compta:dashboard.title', needs: [], anyOf: ['payments.view', 'purchases.view', 'cash.view'], views: [] },
    // C-10 / C-13: List · Kanban · Activity in the reference (kanban / activity: not built)
    factures: compta('compta:menu.factures', ['sales.view'], ['list'], ['list', 'kanban', 'activity']),
    avoirs: compta('compta:menu.avoirs', ['sales.view'], ['list'], ['list', 'kanban', 'activity']),
    // C-15 / C-24: List · Kanban · Graphique · Activity in the reference
    paiements: compta('compta:menu.paiements', ['payments.view'], ['list'], ['list', 'kanban', 'graph', 'activity']),
    // 1300: customer payments proposed by Mosaid IA (confirm = payments.record + PIN, or reject)
    'paiements-proposes': compta('compta:menu.paiements-proposes', ['payments.view']),
    // 1483: ordre de virement + demande de chéquier (PDF letters to the bank; no money moves, no PIN)
    'lettres-banque': compta('compta:menu.lettres-banque', ['supplier_payments.view']),
    clients: { titleKey: 'compta:menu.clients', needs: ['partners.view', 'sales.view'], views: ['kanban', 'list'], refViews: ['kanban', 'list'] },
    // C-20 / C-23
    'factures-fournisseurs': compta('compta:menu.factures-fournisseurs', ['purchases.view'], ['list'], ['list', 'kanban', 'activity']),
    remboursements: compta('compta:menu.remboursements', ['purchases.view'], ['list'], ['list', 'kanban', 'activity']),
    'paiements-fournisseurs': compta('compta:menu.paiements-fournisseurs', ['supplier_payments.view'], ['list'], ['list', 'kanban', 'graph', 'activity']),
    // C-18: kanban by default, list
    fournisseurs: { titleKey: 'compta:menu.fournisseurs', needs: ['partners.view', 'purchases.view'], views: ['kanban', 'list'], refViews: ['kanban', 'list'] },
    // Mosaid (wholesale GW4): M-C-80 Portefeuille (cheques / LCN by agreed cashing day; list + kanban by state),
    // M-C-81 Remises en banque (deposit slips), M-C-82 Relevé client (on screen), M-C-83 Factures hors délai
    rapprocher: compta('compta:menu.rapprocher', ['bank.view']),
    'cloture-periode': compta('compta:menu.cloture-periode', ['ledger.view']),
    'declaration-tva': compta('compta:menu.declaration-tva', ['ledger.view']),
    'comptes-bancaires': compta('compta:menu.comptes-bancaires', ['cash.manage']),
    // their ops (instruments.*, bank_deposits.*) need the Pro plan: hidden on Atelier
    portefeuille: { ...compta('compta:menu.portefeuille', ['payments.view'], ['list', 'kanban'], ['list', 'kanban']), plan: 'pro' },
    remises: { ...compta('compta:menu.remises', ['payments.view'], ['list'], ['list']), plan: 'pro' },
    // GCE gap row 22: issued cheques / LCN follow-up (issued.list + instruments.alerts, read only)
    'cheques-emis': { ...compta('compta:menu.cheques-emis', ['supplier_payments.view']), plan: 'pro' },
    'releve-client': compta('compta:menu.releve-client', ['payments.view']),
    relances: compta('compta:menu.relances', ['collection.view']),
    // Carnets: cheque / LCN books (instrument_books.*); the list needs the supplier payments right, « Nouveau carnet » cheques.issue
    carnets: compta('compta:menu.carnets', ['supplier_payments.view']),
    'factures-hors-delai': compta('compta:menu.factures-hors-delai', ['supplier_payments.view']),
    // audit S6: the aged balances (receivables.aging / payables.aging) and the month's VAT (vat.summary), read only
    'balance-clients': compta('compta:menu.balance-clients', ['payments.view']),
    'balance-fournisseurs': compta('compta:menu.balance-fournisseurs', ['supplier_payments.view']),
    'rapport-taxes': compta('compta:menu.rapport-taxes', ['vat.view']),
    // W5-2 (1190-1192): cash forecast + recurring fixed items (requires all 3 cash-flow read rights)
    // 2026-12-18: the cash forecast is sold in Pro and Marchés only (hidden on Atelier, not locked)
    'tresorerie-previsionnelle': { ...compta('compta:menu.tresorerie-previsionnelle', ['payments.view', 'cash.view', 'supplier_payments.view']), plan: 'pro', forecast: true },
    // Finance agent V1 (0706-0710; tightened in B1): weekly letter, nightly alerts, owner settings
    'lettres-finance': { titleKey: 'compta:menu.lettres-finance', needs: [], anyOf: ['cash.view', 'ledger.view'], views: [] },
    'alertes-finance': { titleKey: 'compta:menu.alertes-finance', needs: [], anyOf: ['cash.view', 'ledger.view', 'payments.view', 'supplier_payments.view'], views: [] },
    'reglages-finance': { titleKey: 'compta:menu.reglages-finance', needs: [], anyOf: ['cash.view', 'ledger.view'], views: [] },
    // C-60: the Comptabilité block of Paramètres (owner switches, VAT rates read only)
    parametres: compta('compta:menu.parametres', ['sales.view']),
    // C-67 on vat.rates: company.edit adds a rate and renames / (de)activates one (vat.save_rate, PIN); read only for the rest
    taxes: compta('compta:menu.taxes', ['sales.view'], ['list'], ['list']),
  },
};

// ---- Achats (catalogue achats.md A-00 to A-34; plan new-apps §7 W4) -------------------------------------------
// Live: Demandes de prix / Bons de commande (purchase_orders.*, KPI header), the order form with its receipts
// (receipts.*), Fournisseurs (the Comptabilité screens), Produits / Variantes (the Ventes screens + purchase
// history), Analyse (purchase_orders.aggregate), Unités de mesure (units.*). Stubs of the replica build only:
// Paramètres (no purchase setting in the database), Listes de prix du fournisseur (no supplier price list),
// Attributs / Catégories de produits (no such table). Site requests -> PO is a later step (CW).
const achats = (titleKey: LabelKey, views: ViewType[], refViews?: ViewType[], needs: PermissionCode[] = ['purchases.view']): ActionDef => ({ titleKey, needs, views, ...(refViews ? { refViews } : {}) });
const PO_VIEWS: ViewType[] = ['list', 'kanban', 'pivot', 'graph', 'calendar', 'activity'];

export const ACHATS: AppDef = {
  id: 'achats',
  recordActionMenu: true,
  nameKey: 'achats:app',
  icon: 'purchases',
  hue: 'violet',
  needs: ['purchases.view'],
  menu: [
    {
      id: 'commandes',
      labelKey: 'achats:menu.commandes',
      children: [
        { id: 'demandes', labelKey: 'achats:menu.demandes', action: 'demandes' },
        { id: 'bons', labelKey: 'achats:menu.bons', action: 'bons' },
        { id: 'fournisseurs', labelKey: 'achats:menu.fournisseurs', action: 'fournisseurs' },
      ],
    },
    {
      id: 'produits-menu',
      labelKey: 'achats:menu.produitsMenu',
      children: [
        { id: 'produits', labelKey: 'achats:menu.produits', action: 'produits' },
        { id: 'variantes', labelKey: 'achats:menu.variantes', action: 'variantes' },
      ],
    },
    { id: 'analyse-menu', labelKey: 'achats:menu.analyseMenu', children: [{ id: 'analyse', labelKey: 'achats:menu.analyse', action: 'analyse' }] },
    {
      id: 'configuration',
      labelKey: 'achats:menu.configuration',
      children: [
        { id: 'parametres', labelKey: 'achats:menu.parametres', action: 'parametres', replicaOnly: true },
        { id: 'listes-prix', labelKey: 'achats:menu.listesPrix', action: 'listes-prix', replicaOnly: true },
        {
          id: 'config-produits',
          labelKey: 'achats:menu.configProduits',
          children: [
            { id: 'attributs', labelKey: 'achats:menu.attributs', action: 'attributs', replicaOnly: true },
            { id: 'categories-produits', labelKey: 'achats:menu.categoriesProduits', action: 'categories-produits', replicaOnly: true },
          ],
        },
        { id: 'unites-mesure', labelKey: 'achats:menu.unitesMesure', children: [{ id: 'categories-udm', labelKey: 'achats:menu.categoriesUdm', action: 'categories-udm' }] },
      ],
    },
  ],
  loadScreens: () => import('./achats/screens').then((m) => m.SCREENS),
  actions: {
    // A-01 / A-02: List · Kanban · Pivot · Graphique · Calendrier · Activity
    demandes: achats('achats:menu.demandes', PO_VIEWS, PO_VIEWS),
    bons: achats('achats:menu.bons', PO_VIEWS, PO_VIEWS),
    // the receipts of an order (smart button "Reçu N"); no menu entry: Inventaire is a later step
    receptions: achats('achats:receipts.title', ['list', 'kanban'], ['list', 'kanban']),
    // A-05 = the Comptabilité Fournisseurs (kanban by default, list)
    fournisseurs: achats('achats:menu.fournisseurs', ['kanban', 'list'], ['kanban', 'list'], ['partners.view', 'purchases.view']),
    produits: achats('achats:menu.produits', ['kanban', 'list'], ['kanban', 'list', 'activity']),
    variantes: achats('achats:menu.variantes', ['list', 'kanban'], ['list', 'kanban', 'activity']),
    // A-20: Graphique (default) · Tableau croisé dynamique
    analyse: achats('achats:analyse.title', ['graph', 'pivot'], ['graph', 'pivot']),
    parametres: achats('achats:menu.parametres', []),
    'listes-prix': achats('achats:menu.listesPrix', []),
    attributs: achats('achats:menu.attributs', ['list'], ['list']),
    'categories-produits': achats('achats:menu.categoriesProduits', ['list'], ['list']),
    'categories-udm': achats('achats:menu.categoriesUdm', ['list'], ['list']),
  },
};

// ---- Documents (Drive; catalogue documents.md DO-00 to DO-90; plan new-apps §3, Verdict D1 web brief W5) ------------
// Live: Documents (DO-01 kanban / DO-02 list with the workspace panel, the inspector, versions, bin, log, the
// storage meter M-DO-30), Pièces de la société (M-DO-31), Espaces de travail (DO-10 / DO-11 / DO-12), Étiquettes
// (DO-20), Paramètres (DO-90: Délai de suppression read only). Stubs of the replica build only: Actions (DO-21),
// Partages & Emails (DO-22), Modèles de feuille de calcul (DO-23); Types / Plans d'activité drawn inert.
const docs = (titleKey: LabelKey, needs: PermissionCode[], views: ViewType[] = [], refViews?: ViewType[]): ActionDef => ({ titleKey, needs, views, ...(refViews ? { refViews } : {}) });

export const DOCUMENTS: AppDef = {
  id: 'documents',
  nameKey: 'documents:app',
  icon: 'documents',
  hue: 'blue',
  needs: ['drive.view'],
  menu: [
    { id: 'documents', labelKey: 'documents:menu.documents', action: 'documents' },
    // Mosaid (M-DO-31): the company's papers with their expiry (used by Marchés)
    { id: 'pieces', labelKey: 'documents:menu.pieces', action: 'pieces' },
    {
      id: 'configuration',
      labelKey: 'documents:menu.configuration',
      children: [
        { id: 'parametres', labelKey: 'documents:menu.parametres', action: 'parametres' },
        { id: 'espaces', labelKey: 'documents:menu.espaces', action: 'espaces' },
        { id: 'etiquettes', labelKey: 'documents:menu.etiquettes', action: 'etiquettes' },
        { id: 'actions', labelKey: 'documents:menu.actions', action: 'actions', replicaOnly: true },
        { id: 'partages', labelKey: 'documents:menu.partages', action: 'partages', replicaOnly: true },
        { id: 'types-activites', labelKey: 'documents:menu.typesActivites', drop: true },
        { id: 'plans-activite', labelKey: 'documents:menu.plansActivite', drop: true },
        { id: 'modeles', labelKey: 'documents:menu.modeles', action: 'modeles', replicaOnly: true },
      ],
    },
  ],
  loadScreens: () => import('./documents/screens').then((m) => m.SCREENS),
  actions: {
    // DO-01 / DO-02: Kanban (default) · Liste · Activité (stub)
    documents: docs('documents:title', ['drive.view'], ['kanban', 'list'], ['kanban', 'list', 'activity']),
    pieces: docs('documents:pieces.title', ['drive.view'], ['list'], ['list']),
    espaces: docs('documents:menu.espaces', ['drive.manage'], ['list'], ['list']),
    etiquettes: docs('documents:menu.etiquettes', ['drive.manage'], ['list'], ['list']),
    parametres: docs('documents:menu.parametres', ['drive.manage']),
    actions: docs('documents:menu.actions', ['drive.manage'], ['list'], ['list']),
    partages: docs('documents:menu.partages', ['drive.manage'], ['list'], ['list']),
    modeles: docs('documents:menu.modeles', ['drive.manage'], ['list'], ['list']),
  },
};

/** Built apps only (plan Block 3: the home grid shows only built apps). */
export const APPS: readonly AppDef[] = [ACCUEIL, FINANCE, VENTES, CRM, COMPTABILITE, ACHATS, INVENTAIRE, FABRICATION, DOCUMENTS, PROJET, MARCHES, VERIFICATION, CHANTIERS, CONTACTS, EMPLOYES, PARAMETRES, POINTAGE, INBOX, CAPTURE, MESSAGES, POSTE, PAIE, CALCULATEUR];

/** The menu without the entries whose action is not granted (or named in `hidden`); empty sections dropped. */
export function visibleMenu(app: AppDef, granted: ReadonlySet<string>, stubs = false, hidden: ReadonlySet<string> = new Set()): MenuNode[] {
  if (stubs && app.capability) return [];
  const walk = (nodes: MenuNode[]): MenuNode[] =>
    nodes.flatMap((n) => {
      if (n.drop) return stubs ? [n] : [];
      if (n.replicaOnly && !stubs) return [];
      if (n.action) {
        const a = app.actions[n.action];
        return a && !hidden.has(n.action) && grantsAction(granted, a) ? [n] : [];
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
  return apps.filter((a) => grantsApp(granted, a) && firstAction(a, granted) !== null);
}

/** The app and action of a route; null for an unknown one, and for a replica-only action outside the replica build. */
export function findAction(apps: readonly AppDef[], appId: string, actionId: string, stubs = showStubs()): { app: AppDef; action: ActionDef } | null {
  const app = apps.find((a) => a.id === appId);
  if (stubs && app?.capability) return null;
  const action = app && Object.hasOwn(app.actions, actionId) ? app.actions[actionId] : undefined;
  if (action?.replicaOnly && !stubs) return null;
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
