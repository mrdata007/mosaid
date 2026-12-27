// Accueil (owner home, plan 4b Block 4 L3, Ali decision 19 "just make it simple"): the pure part. Which figures
// to ask for (by right only, so no call is refused), the tiles made from the server's answers (a null section or
// a figure not asked = no tile, never a 0), the list each tile opens, and the "page d'accueil" preference.
import type { accountingDashboard, marchesRecoDigest, OpOutput, purchaseOrdersKpis, receivablesAging, tendersList } from '@erp/contract';
import { findAction, grantsAction, grantsApp, type AppDef } from '../registry';
// the app's own Casablanca day and calendar arithmetic (same as Comptabilité money.tsx todayIso), not a new helper
import { addDays } from '../pointage/logic';
import { stripNoticeHtml } from '../marches/notice-text';

export type Dashboard = OpOutput<typeof accountingDashboard>;
export type PoKpis = OpOutput<typeof purchaseOrdersKpis>;
export type TenderRow = OpOutput<typeof tendersList>['rows'][number];
/** Marchés recommandés (plan 2026-11-19 marches-recommendations §3.5): the tile's one call. */
export type RecoDigest = OpOutput<typeof marchesRecoDigest>;

export type TileId = 'owed' | 'owe' | 'cash' | 'check' | 'activities' | 'attendance' | 'requests' | 'papers' | 'tenders' | 'reco' | 'purchases' | 'stock' | 'expiry' | 'sites' | 'photos';
export const TILE_ORDER: readonly TileId[] = ['owed', 'owe', 'cash', 'check', 'activities', 'attendance', 'requests', 'papers', 'tenders', 'reco', 'purchases', 'stock', 'expiry', 'sites', 'photos'];

export type TileIcon = 'invoice' | 'bill' | 'cash' | 'check' | 'clock' | 'star' | 'truck' | 'layers' | 'building' | 'person' | 'paperclip';
export const TILE_ICON: Readonly<Record<TileId, TileIcon>> = {
  owed: 'invoice',
  owe: 'bill',
  cash: 'cash',
  check: 'check',
  activities: 'clock',
  attendance: 'person',
  requests: 'truck',
  papers: 'paperclip',
  tenders: 'clock',
  reco: 'star',
  purchases: 'truck',
  stock: 'layers',
  expiry: 'clock',
  sites: 'building',
  photos: 'person',
};

/** One small line under the big figure; the page words it (accueil:line.<key>). */
export interface TileLine {
  key:
    | 'invoices'
    | 'bills'
    | 'late'
    | 'cashRegisters'
    | 'bankMissing'
    | 'bank'
    | 'bankAsOf'
    | 'checks'
    | 'orders'
    | 'lowStock'
    | 'lotsExpiring'
    | 'lotsExpired'
    | 'sites'
    | 'photos'
    | 'papersToRenew'
    | 'busyWeeks'
    | 'cautions'
    | 'cautionsBlocked'
    | 'setProfile'
    | 'alertsNew'
    | 'activitiesOverdue'
    | 'activitiesToday'
    | 'sheets'
    | 'requests'
    | 'papersExpiring';
  count?: number;
  centimes?: number;
  date?: string;
  danger?: boolean;
  /** cautions: the ceiling beside the blocked amount ("blocked / ceiling"). */
  ceilingCentimes?: number;
}

/** One pick of the week on the reco tile (score and J-n from the server). */
export interface Pick {
  id: string;
  object: string;
  score: number;
  daysLeft: number | null;
  chip: TenderRow['deadlineChip'];
  /** Tender agent V1 (only while the company's switch is on): lifted by an AI trade; when the portal page was read / re-read. */
  ia?: boolean;
  readAtLocal?: string;
  rereadAtLocal?: string | null;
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
  big: { kind: 'money'; centimes: number } | { kind: 'count'; n: number; atLeast?: boolean } | null;
  /** The big figure in red (something is late). */
  danger?: boolean;
  lines: TileLine[];
  deadlines?: Deadline[];
  /** reco: the top 3 picks of the week. */
  picks?: Pick[];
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
  /** 0198 employees.missing_photo: employees.edit (who may add the photo). */
  photos: boolean;
  /** activities.my_summary: every member but the shop phone (guard member_no_shop). */
  activities: boolean;
  /** attendance.list (guard attendance.draft) for the sheets to validate (Pointage › À valider: attendance.approve). */
  attendance: boolean;
  /** site_requests.list: every member; the tile for who may open Chantiers › Demandes (sites.view). */
  requests: boolean;
  /** drive_documents.list (drive.view): papers expiring within 30 days or expired. */
  papers: boolean;
  /** EPI-005 stock_lots.list (stock.view_movements): lots expiring within 30 days / already expired, sellable places only. */
  expiry: boolean;
}

/**
 * The codes a shared shop phone (or a site device account) may hold: db/src/permissions.ts `shopSafe: true`
 * (a test keeps them equal). The web has no "is shop" flag, so a person holding only these may be such a device:
 * the ops guarded "every member but the shop phone" (projects.list, stock.reorder) are then never asked.
 */
export const SHOP_SAFE_CODES: readonly string[] = ['stock.view_movements', 'production.draft', 'purchases.draft', 'expenses.draft', 'site_requests.draft', 'attendance.draft', 'inbox.submit'];

/** Holds a code no shop phone can hold: an office member for sure. The shell's plan tokens (plan-locked:*) are not codes. */
export const isOfficeMember = (granted: ReadonlySet<string>): boolean => [...granted].some((c) => !c.startsWith('plan-locked:') && !SHOP_SAFE_CODES.includes(c));

/** The codes that open the Comptabilité home (registry: tableau-de-bord anyOf), the cash tile's target. */
export const DASHBOARD_CODES: readonly string[] = ['payments.view', 'purchases.view', 'cash.view'];

export function wanted(granted: ReadonlySet<string>): Wanted {
  const office = isOfficeMember(granted);
  return {
    // every member but the shop phone; its sections come back null without their right (compta home rule).
    // B5: the codes of the Comptabilité home (registry anyOf); supplier_payments.view alone fills no section
    // (the bills need purchases.view), so it does not ask it on its own.
    dashboard: DASHBOARD_CODES.some((c) => granted.has(c)),
    checks: granted.has('text.check'),
    kpis: granted.has('purchases.view'),
    tenders: granted.has('tenders.view'),
    // stock.reorder: every member but the shop phone; the tile is for those who may open Inventaire
    stock: office && granted.has('stock.view_movements'),
    // chantiers.list: who may open Chantiers
    sites: granted.has('sites.view'),
    photos: granted.has('employees.edit'),
    activities: office,
    attendance: granted.has('attendance.approve') && granted.has('attendance.draft'),
    requests: granted.has('sites.view'),
    papers: granted.has('drive.view'),
    // EPI-005: the near-expiry lots, for who runs the stock (the owner holds it): same rule as Stock bas
    expiry: office && granted.has('stock.view_movements'),
  };
}

/** attendance.list answers at most this many sheets (its limit): a count at the cap is "at least". */
export const SHEETS_CAP = 200;

/** The caller's activities due now (activities.my_summary, one row per record type): overdue and today, summed. */
export function dueActivities(rows: readonly { overdue: number; today: number }[]): { overdue: number; today: number } {
  return rows.reduce((a, r) => ({ overdue: a.overdue + r.overdue, today: a.today + r.today }), { overdue: 0, today: 0 });
}

/** What came back; undefined = not asked, still loading or failed (then no tile). */
export interface Sources {
  dashboard?: Dashboard;
  checks?: number;
  kpis?: PoKpis;
  tenders?: TenderRow[];
  /** marches_reco.digest (asked with tenders.view, like tenders.list). */
  reco?: RecoDigest;
  /** Items below their minimum (stock.reorder rows). */
  lowStock?: number;
  sites?: number;
  /** Active employees still on the silhouette (employees.missing_photo count). */
  photos?: number;
  /** My activities overdue / due today (activities.my_summary, summed). */
  activities?: { overdue: number; today: number };
  /** Signed roll-call sheets waiting for validation (attendance.list statuses signe). */
  sheets?: number;
  /** Material requests still waiting for an answer (site_requests.list 'demande' total). */
  requests?: number;
  /** Papers expiring within 30 days or expired (drive_documents.list total). */
  papers?: number;
  /** Of those, the papers already expired (drive_documents.list 'expired' total): the tile is red only then. */
  papersExpired?: number;
  /** EPI-005: lot rows in a sellable place expiring within 30 days (stock_lots.list 'expiring' total). */
  lotsExpiring?: number;
  /** EPI-005: lot rows in a sellable place already expired (stock_lots.list 'expired' total): the tile is red then. */
  lotsExpired?: number;
}

interface Target {
  app: string;
  action: string;
  query?: string;
}

/** The list each tile opens (the filter that shows the same documents as the figure). */
export const TARGETS: Readonly<Record<TileId, Target | null>> = {
  owed: { app: 'comptabilite', action: 'factures', query: 'f=unpaid' },
  owe: { app: 'comptabilite', action: 'factures-fournisseurs', query: 'f=unpaid' },
  cash: { app: 'comptabilite', action: 'tableau-de-bord' },
  check: { app: 'verification', action: 'attente' },
  // no screen lists every activity of the person: the systray clock opens them (static tile)
  activities: null,
  // Pointage › À valider opens on the signed sheets
  attendance: { app: 'pointage', action: 'a-valider' },
  requests: { app: 'chantiers', action: 'demandes', query: 'f=demande' },
  // Documents › Pièces de la société, on "Expire bientôt" or "Expiré"
  papers: { app: 'documents', action: 'pieces', query: 'f=expiring,expired' },
  // Marchés › Échéances (M-MP-03): the tenders' dates
  tenders: { app: 'marches', action: 'echeances' },
  // Marchés › Recommandés (M-MP-07)
  reco: { app: 'marches', action: 'recommandes' },
  purchases: { app: 'achats', action: 'bons', query: 'f=to_receive' },
  stock: { app: 'inventaire', action: 'reassort' },
  // Inventaire › Lots on "Expirent sous 30 jours" (EPI-005)
  expiry: { app: 'inventaire', action: 'lots', query: 'f=expiring' },
  // Chantiers on "En cours": the same sites as the figure
  sites: { app: 'chantiers', action: 'chantiers', query: 'f=ongoing' },
  // Employés › Photo manquante (0198)
  photos: { app: 'employes', action: 'photo-manquante' },
};

/** The most urgent money item of the strip on top: the overdue customer invoices, only when the dashboard sent them. */
export function urgentStrip(sales: { overdue: { count: number; centimes: number } } | null | undefined): { count: number; centimes: number } | null {
  return sales && sales.overdue.count > 0 ? { count: sales.overdue.count, centimes: sales.overdue.centimes } : null;
}

export function targetUrl(apps: readonly AppDef[], granted: ReadonlySet<string>, t: Target | null): string | null {
  if (!t) return null;
  const found = findAction(apps, t.app, t.action);
  // the app's own right too (e.g. Marchés needs tenders.view, its actions need nothing more)
  if (!found || !grantsApp(granted, found.app) || !grantsAction(granted, found.action)) return null;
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

/** How the page shows the tiles. */
export interface HomeTileOptions {
  /**
   * G5 (UI review 2026-11-30, lead decision): the overdue customer invoices are said once, by the red strip on top.
   * When the strip is drawn, "Créances clients" keeps its total and invoice count but not the late line again.
   */
  lateInStrip?: boolean;
}

/**
 * FW2 (MOS-UX-010): "Trésorerie" = the banks + the cash boxes (app.cash_position: the cash registers' balance, and the
 * bank's last statement balance, or the last balance typed, with its date). The two server figures are added for the
 * headline and both are shown under it; a bank never entered is said ("Solde bancaire à renseigner"), never a 0, and
 * then the headline is the cash boxes alone.
 */
export function treasury(c: { cashCentimes: number; bankCentimes: number | null; bankAsOf: string | null }): { big: Tile['big']; lines: TileLine[] } {
  // the first line is the tile's corner note: the statement's date, or the bank still to enter
  const bank: TileLine[] = c.bankCentimes !== null ? [{ key: 'bankAsOf', date: c.bankAsOf ?? '' }, { key: 'bank', centimes: c.bankCentimes }] : [{ key: 'bankMissing' }];
  return {
    big: { kind: 'money', centimes: c.cashCentimes + (c.bankCentimes ?? 0) },
    lines: [...bank, { key: 'cashRegisters', centimes: c.cashCentimes }],
  };
}

/** The tiles of the figures the server sent, in a fixed order. Pure: every number is the server's. */
export function homeTiles(s: Sources, to: (id: TileId) => string | null, opts: HomeTileOptions = {}): Tile[] {
  const tiles: Tile[] = [];
  const d = s.dashboard;
  if (d?.sales) {
    const { unpaid, overdue } = d.sales;
    tiles.push({
      id: 'owed',
      big: { kind: 'money', centimes: unpaid.centimes },
      lines: [{ key: 'invoices', count: unpaid.count }, ...(overdue.count > 0 && !opts.lateInStrip ? [{ key: 'late' as const, count: overdue.count, centimes: overdue.centimes, danger: true }] : [])],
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
  // B5: the cash tile only for someone who can open its target (no dead tile)
  const cashTo = d?.cash ? to('cash') : null;
  if (d?.cash && cashTo) {
    tiles.push({ id: 'cash', ...treasury(d.cash), to: cashTo });
  }
  if (s.checks !== undefined) tiles.push({ id: 'check', big: { kind: 'count', n: s.checks }, lines: [{ key: 'checks', count: s.checks }], to: to('check') });
  // the four reminders below: a tile only while there is something to do (never a 0)
  const due = s.activities;
  if (due && due.overdue + due.today > 0)
    tiles.push({
      id: 'activities',
      big: { kind: 'count', n: due.overdue + due.today },
      danger: due.overdue > 0,
      lines: [...(due.overdue > 0 ? [{ key: 'activitiesOverdue' as const, count: due.overdue, danger: true }] : []), ...(due.today > 0 ? [{ key: 'activitiesToday' as const, count: due.today }] : [])],
      to: to('activities'),
    });
  for (const [id, n, key, danger] of [
    ['attendance', s.sheets, 'sheets', false],
    ['requests', s.requests, 'requests', false],
    ['papers', s.papers, 'papersExpiring', (s.papersExpired ?? 0) > 0],
  ] as const) {
    // the tile opens a list: only for who may open it (no dead tile)
    const target = n !== undefined && n > 0 ? to(id) : null;
    // the sheets read stop at the list's cap: then the figure says "200+", never a false exact number
    const big = id === 'attendance' && n! >= SHEETS_CAP ? { kind: 'count' as const, n: n!, atLeast: true } : { kind: 'count' as const, n: n! };
    if (target) tiles.push({ id, big, danger, lines: [{ key, count: n! }], to: target });
  }
  if (s.tenders !== undefined) tiles.push({ id: 'tenders', big: null, lines: [], deadlines: nextDeadlines(s.tenders), to: to('tenders') });
  if (s.reco !== undefined) tiles.push(recoTile(s.reco, to('reco')));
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
  // EPI-005: only while some lot is about to expire or already expired in a sellable place (no empty reminder)
  if (s.lotsExpiring !== undefined && s.lotsExpired !== undefined && s.lotsExpiring + s.lotsExpired > 0) {
    const n = s.lotsExpiring + s.lotsExpired;
    tiles.push({
      id: 'expiry',
      big: { kind: 'count', n },
      danger: s.lotsExpired > 0,
      lines: [...(s.lotsExpiring > 0 ? [{ key: 'lotsExpiring' as const, count: s.lotsExpiring }] : []), ...(s.lotsExpired > 0 ? [{ key: 'lotsExpired' as const, count: s.lotsExpired, danger: true }] : [])],
      to: to('expiry'),
    });
  }
  if (s.sites !== undefined) tiles.push({ id: 'sites', big: { kind: 'count', n: s.sites }, lines: [{ key: 'sites', count: s.sites }], to: to('sites') });
  // a reminder, not a figure to watch: only while some photo is still to take
  if (s.photos !== undefined && s.photos > 0) tiles.push({ id: 'photos', big: { kind: 'count', n: s.photos }, lines: [{ key: 'photos', count: s.photos }], to: to('photos') });
  return tiles;
}

/** A notice's object cut on a word for the tile after stripping portal HTML. */
export function cutObject(text: string | null, max = 48): string {
  const s = stripNoticeHtml(text ?? '');
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * Marchés recommandés: big figure = the picks of the week (tier at least À étudier), the top 3 with score and J-n,
 * then new matches of the saved searches, papers to renew, busy weeks, cautions blocked / ceiling. No profile = one line, no figure.
 */
export function recoTile(d: RecoDigest, to: string | null): Tile {
  const alerts: TileLine[] = d.alertsNew > 0 ? [{ key: 'alertsNew', count: d.alertsNew }] : [];
  if (!d.hasProfile) return { id: 'reco', big: null, lines: [{ key: 'setProfile' }, ...alerts], to };
  const c = d.cautions;
  const lines: TileLine[] = [
    ...alerts,
    ...(d.paperAlerts > 0 ? [{ key: 'papersToRenew' as const, count: d.paperAlerts, danger: true }] : []),
    ...(d.busyWeeks > 0 ? [{ key: 'busyWeeks' as const, count: d.busyWeeks }] : []),
    ...(c.ceilingCentimes !== null
      ? [{ key: 'cautions' as const, centimes: c.blockedCentimes, ceilingCentimes: c.ceilingCentimes, danger: c.headroomCentimes !== null && c.headroomCentimes < 0 }]
      : c.blockedCentimes > 0
        ? [{ key: 'cautionsBlocked' as const, centimes: c.blockedCentimes }]
        : []),
  ];
  const picks = d.picks.slice(0, 3).map((p) => ({
    id: p.noticeId,
    object: cutObject(p.object),
    score: p.score,
    daysLeft: p.daysLeft,
    chip: p.deadlineChip,
    // tender agent V1: present only while the switch is on (the tile is unchanged otherwise)
    ...(p.ia !== undefined ? { ia: p.ia } : {}),
    ...(p.readAtLocal !== undefined ? { readAtLocal: p.readAtLocal, rereadAtLocal: p.rereadAtLocal ?? null } : {}),
  }));
  return { id: 'reco', big: { kind: 'count', n: d.picks.length + d.morePicks }, lines, picks, to };
}

// ---- G5 "Prochains encaissements" (receivables.aging, no new database function) -----------------------------

export type AgingRows = OpOutput<typeof receivablesAging>;

/** The two dates receivables.aging is read at: today + 7 and today + 30 (see upcomingReceipts). */
export const upcomingAsOf = (today: string) => ({ week: addDays(today, 7), month: addDays(today, 30) });

/** What customers still owe and is not late yet, by when it falls due (centimes, never negative). */
export interface UpcomingReceipts {
  /** Due today .. today + 6 (the next 7 days). */
  week: number;
  /** Due today .. today + 29 (the next 30 days, the week included). */
  month: number;
  /** Due today + 30 or later. */
  later: number;
}

const sum = (rows: AgingRows, pick: (r: AgingRows[number]) => number) => rows.reduce((a, r) => a + pick(r), 0);

/**
 * receivables.aging read at a future day ages today's open invoices against that day (app._aging: notDue = due >= asOf,
 * d1To30 = due in [asOf - 30, asOf - 1]). Read at today + 30: d1To30 = due in the next 30 days, notDue = later.
 * Read at today + 7: notDue = due from today + 7, so the next 7 days = (next 30 days + later) - that.
 * The late invoices (due before today) are left out: the strip on top says them.
 */
export function upcomingReceipts(at7: AgingRows, at30: AgingRows): UpcomingReceipts {
  const month = Math.max(0, sum(at30, (r) => r.d1To30Centimes));
  const later = Math.max(0, sum(at30, (r) => r.notDueCentimes));
  // two reads: a payment landing between them must not make the week negative nor larger than the month
  const week = Math.min(month, Math.max(0, month + later - sum(at7, (r) => r.notDueCentimes)));
  return { week, month, later };
}

// ---- "page d'accueil": start-pref.ts (first load: the home route reads it) ----------------------------------

export { ACCUEIL_PATH, markAccueilSeen, readHomeStart, resetAccueilSeen, startOnAccueil, writeHomeStart, type HomeStart } from './start-pref';
