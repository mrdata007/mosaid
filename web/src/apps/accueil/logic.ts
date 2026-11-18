// Accueil (owner home, plan 4b Block 4 L3, Ali decision 19 "just make it simple"): the pure part. Which figures
// to ask for (by right only, so no call is refused), the tiles made from the server's answers (a null section or
// a figure not asked = no tile, never a 0), the list each tile opens, and the "page d'accueil" preference.
import type { accountingDashboard, OpOutput, purchaseOrdersKpis, tendersList } from '@erp/contract';
import { readPref, writePref } from '../../lib/prefs';
import { grants } from '../permissions';
import { findAction, grantsAction, type AppDef } from '../registry';

export type Dashboard = OpOutput<typeof accountingDashboard>;
export type PoKpis = OpOutput<typeof purchaseOrdersKpis>;
export type TenderRow = OpOutput<typeof tendersList>['rows'][number];

export type TileId = 'owed' | 'owe' | 'cash' | 'check' | 'tenders' | 'purchases' | 'stock' | 'sites';
export const TILE_ORDER: readonly TileId[] = ['owed', 'owe', 'cash', 'check', 'tenders', 'purchases', 'stock', 'sites'];

export type TileIcon = 'invoice' | 'bill' | 'cash' | 'check' | 'clock' | 'truck' | 'layers' | 'building';
export const TILE_ICON: Readonly<Record<TileId, TileIcon>> = {
  owed: 'invoice',
  owe: 'bill',
  cash: 'cash',
  check: 'check',
  tenders: 'clock',
  purchases: 'truck',
  stock: 'layers',
  sites: 'building',
};

/** One small line under the big figure; the page words it (accueil:line.<key>). */
export interface TileLine {
  key: 'invoices' | 'bills' | 'late' | 'cashRegisters' | 'bank' | 'checks' | 'orders' | 'lowStock' | 'sites';
  count?: number;
  centimes?: number;
  date?: string;
  danger?: boolean;
}

export interface Deadline {
  id: string;
  reference: string;
  buyerName: string;
  daysLeft: number;
  chip: TenderRow['deadlineChip'];
}

export interface Tile {
  id: TileId;
  /** The big figure: an amount or a count (null: the tile is a short list, e.g. the tender dates). */
  big: { kind: 'money'; centimes: number } | { kind: 'count'; n: number } | null;
  /** The big figure in red (something is late). */
  danger?: boolean;
  lines: TileLine[];
  deadlines?: Deadline[];
  /** The existing list this tile opens; null when that screen is not built or not granted. */
  to: string | null;
}

/** Which ops this person may call (the server's own rule for each, contract comments). */
export interface Wanted {
  dashboard: boolean;
  checks: boolean;
  kpis: boolean;
  tenders: boolean;
  stock: boolean;
  sites: boolean;
}

/**
 * The codes a shared shop phone (or a site device account) may hold: db/src/permissions.ts `shopSafe: true`
 * (a test keeps them equal). The web has no "is shop" flag, so a person holding only these may be such a device:
 * the ops guarded "every member but the shop phone" (projects.list, stock.reorder) are then never asked.
 */
export const SHOP_SAFE_CODES: readonly string[] = ['stock.view_movements', 'production.draft', 'purchases.draft', 'expenses.draft', 'site_requests.draft', 'attendance.draft'];

/** Holds a code no shop phone can hold: an office member for sure. */
export const isOfficeMember = (granted: ReadonlySet<string>): boolean => [...granted].some((c) => !SHOP_SAFE_CODES.includes(c));

export function wanted(granted: ReadonlySet<string>): Wanted {
  const office = isOfficeMember(granted);
  return {
    // every member but the shop phone; its sections come back null without their right (compta home rule)
    dashboard: ['payments.view', 'purchases.view', 'cash.view', 'supplier_payments.view'].some((c) => granted.has(c)),
    checks: granted.has('text.check'),
    kpis: granted.has('purchases.view'),
    tenders: granted.has('tenders.view'),
    // stock.reorder: every member but the shop phone; the tile is for those who may open Inventaire
    stock: office && granted.has('stock.view_movements'),
    // projects.list: every member but the shop phone
    sites: office,
  };
}

/** What came back; undefined = not asked, still loading or failed (then no tile). */
export interface Sources {
  dashboard?: Dashboard;
  checks?: number;
  kpis?: PoKpis;
  tenders?: TenderRow[];
  /** Items below their minimum (stock.reorder rows). */
  lowStock?: number;
  sites?: number;
}

interface Target {
  app: string;
  action: string;
  query?: string;
}

/** The list each tile opens (the filter that shows the same documents as the figure). */
export const TARGETS: Readonly<Record<TileId, Target>> = {
  owed: { app: 'comptabilite', action: 'factures', query: 'f=unpaid' },
  owe: { app: 'comptabilite', action: 'factures-fournisseurs', query: 'f=unpaid' },
  cash: { app: 'comptabilite', action: 'tableau-de-bord' },
  check: { app: 'verification', action: 'attente' },
  // Marchés › Échéances (M-MP-03): the tenders' dates
  tenders: { app: 'marches', action: 'echeances' },
  purchases: { app: 'achats', action: 'bons', query: 'f=to_receive' },
  stock: { app: 'inventaire', action: 'reassort' },
  sites: { app: 'projet', action: 'projets', query: 'f=accepted' },
};

export function targetUrl(apps: readonly AppDef[], granted: ReadonlySet<string>, t: Target): string | null {
  const found = findAction(apps, t.app, t.action);
  // the app's own right too (e.g. Marchés needs tenders.view, its actions need nothing more)
  if (!found || !grants(granted, found.app.needs) || !grantsAction(granted, found.action)) return null;
  return `/a/${t.app}/${t.action}${t.query ? `?${t.query}` : ''}`;
}

/** The next tender deadlines still to come (the server's daysLeft and chip), soonest first, three at most. */
export function nextDeadlines(rows: readonly TenderRow[], max = 3): Deadline[] {
  return rows
    .filter((r): r is TenderRow & { daysLeft: number } => r.daysLeft !== null && r.daysLeft >= 0)
    .sort((a, b) => a.daysLeft - b.daysLeft)
    .slice(0, max)
    .map((r) => ({ id: r.id, reference: r.reference, buyerName: r.buyerName, daysLeft: r.daysLeft, chip: r.deadlineChip }));
}

/** The tiles of the figures the server sent, in a fixed order. Pure: every number is the server's. */
export function homeTiles(s: Sources, to: (id: TileId) => string | null): Tile[] {
  const tiles: Tile[] = [];
  const d = s.dashboard;
  if (d?.sales) {
    const { unpaid, overdue } = d.sales;
    tiles.push({
      id: 'owed',
      big: { kind: 'money', centimes: unpaid.centimes },
      lines: [{ key: 'invoices', count: unpaid.count }, ...(overdue.count > 0 ? [{ key: 'late' as const, count: overdue.count, centimes: overdue.centimes, danger: true }] : [])],
      to: to('owed'),
    });
  }
  if (d?.bills?.unpaid) {
    const { unpaid, overdue } = d.bills;
    tiles.push({
      id: 'owe',
      big: { kind: 'money', centimes: unpaid.centimes },
      lines: [{ key: 'bills', count: unpaid.count }, ...(overdue && overdue.count > 0 ? [{ key: 'late' as const, count: overdue.count, centimes: overdue.centimes, danger: true }] : [])],
      to: to('owe'),
    });
  }
  if (d?.cash) {
    const c = d.cash;
    tiles.push({
      id: 'cash',
      big: { kind: 'money', centimes: c.cashCentimes },
      // the last bank balance typed; none typed = no line, never 0
      lines: [{ key: 'cashRegisters' }, ...(c.bankCentimes !== null ? [{ key: 'bank' as const, centimes: c.bankCentimes, date: c.bankAsOf ?? '' }] : [])],
      to: to('cash'),
    });
  }
  if (s.checks !== undefined) tiles.push({ id: 'check', big: { kind: 'count', n: s.checks }, lines: [{ key: 'checks', count: s.checks }], to: to('check') });
  if (s.tenders !== undefined) tiles.push({ id: 'tenders', big: null, lines: [], deadlines: nextDeadlines(s.tenders), to: to('tenders') });
  if (s.kpis) {
    const k = s.kpis;
    const n = k.waiting + k.late;
    tiles.push({
      id: 'purchases',
      big: { kind: 'count', n },
      danger: k.late > 0,
      lines: [{ key: 'orders', count: n }, ...(k.late > 0 ? [{ key: 'late' as const, count: k.late, danger: true }] : [])],
      to: to('purchases'),
    });
  }
  if (s.lowStock !== undefined) tiles.push({ id: 'stock', big: { kind: 'count', n: s.lowStock }, danger: s.lowStock > 0, lines: [{ key: 'lowStock', count: s.lowStock }], to: to('stock') });
  if (s.sites !== undefined) tiles.push({ id: 'sites', big: { kind: 'count', n: s.sites }, lines: [{ key: 'sites', count: s.sites }], to: to('sites') });
  return tiles;
}

// ---- "page d'accueil" (lib/prefs.ts: a screen setting kept in this browser) ----------------------------------

export type HomeStart = 'apps' | 'accueil';
const isStart = (v: unknown): v is HomeStart => v === 'apps' || v === 'accueil';

/** The start page of this browser: the app grid (default) or Accueil. */
export const readHomeStart = (): HomeStart => readPref<HomeStart>(`home.start`, 'apps', isStart);
export const writeHomeStart = (v: HomeStart): void => writePref(`home.start`, v);

export const ACCUEIL_PATH = '/a/accueil/accueil';

/**
 * The home route sends to Accueil until Accueil has been seen once in this page load (after sign-in); then the
 * app grid stays one click away (the navbar's home button). Marked by the Accueil page itself (an effect), so a
 * double render never loses the redirect.
 */
let seen = false;
export const startOnAccueil = (): boolean => !seen && readHomeStart() === 'accueil';
export function markAccueilSeen(): void {
  seen = true;
}
/** Tests only: a fresh page load. */
export function resetAccueilSeen(): void {
  seen = false;
}
