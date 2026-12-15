// Invented answers of the Accueil figures (unit tests and e2e): accounting.dashboard with its sections null as
// the server does for a person without the right, checks.waiting, purchase_orders.kpis, tenders.list,
// stock.reorder, projects.list. Each fixture is parsed by its op's output schema (api/transport fixture), so it cannot drift.
import { accountingDashboard, activitiesMine, checksCount, activitiesMySummary, attendanceList, driveDocumentsList, employeesMissingPhoto, marchesRecoDigest, moneyWeekly, moneyWeeklyEmail, projectsList, purchaseOrdersKpis, receivablesAging, siteRequestsList, stockLotsList, stockReorder, tendersList, type OpOutput } from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';
import { checksWaitingAny } from '../verification/logic';
import type { AgingRows, RecoDigest, TenderRow } from './logic';

/** Marchés recommandés (marches_reco.digest): four picks this week (three shown), two papers, one busy week, cautions. */
export const DIGEST: RecoDigest = {
  hasProfile: true,
  profileComplete: true,
  picks: [
    { noticeId: '00000000-0000-4000-8690-000000000011', object: 'Réfection de la voirie et des trottoirs du quartier Hay Riad', score: 92, tier: 'tres_bon', daysLeft: 13, deadlineChip: 'neutral' },
    { noticeId: '00000000-0000-4000-8690-000000000012', object: 'Aménagement d’un espace vert et éclairage public', score: 70, tier: 'a_etudier', daysLeft: 16, deadlineChip: 'green' },
    { noticeId: '00000000-0000-4000-8690-000000000013', object: 'Fourniture et pose de bordures et pavés', score: 64, tier: 'a_etudier', daysLeft: 4, deadlineChip: 'orange' },
    { noticeId: '00000000-0000-4000-8690-000000000018', object: 'Assainissement liquide du centre', score: 62, tier: 'a_etudier', daysLeft: 20, deadlineChip: 'green' },
  ],
  morePicks: 0,
  paperAlerts: 2,
  busyWeeks: 1,
  cautions: { blockedCentimes: 12_000_000, toSetUpCentimes: 1_500_000, ceilingCentimes: 20_000_000, headroomCentimes: 6_500_000 },
  alertsNew: 2,
};
/** No profile yet: the tile says "Réglez votre profil de recherche". */
export const DIGEST_NO_PROFILE: RecoDigest = { ...DIGEST, hasProfile: false, profileComplete: false, picks: [], paperAlerts: 0, busyWeeks: 0, alertsNew: 0 };

/** "Today" of the fixtures (Casablanca morning). */
export const ACCUEIL_NOW = '2026-11-18T09:00:00.000Z';

export const OWNER = [
  'sales.view',
  'payments.view',
  'purchases.view',
  'supplier_payments.view',
  'cash.view',
  'text.check',
  'tenders.view',
  'partners.view',
  'sites.view',
  'projects.manage',
  'stock.view_movements',
];
export const VENTES_ONLY = ['sales.view', 'sales.manage', 'partners.view', 'payments.view'];
export const CHECKER_ONLY = ['text.check', 'partners.view', 'sales.view', 'employees.view'];

const has = (granted: readonly string[], c: string) => granted.includes(c);

/** The server's rule (contract accounting.dashboard): a section the person may not see is null, never 0. */
export function dashboardFor(granted: readonly string[]): OpOutput<typeof accountingDashboard> {
  return {
    sales: has(granted, 'sales.view') && has(granted, 'payments.view') ? { draft: { count: 3, centimes: 1_284_000 }, unpaid: { count: 7, centimes: 4_517_550 }, overdue: { count: 2, centimes: 960_000 } } : null,
    bills: has(granted, 'purchases.view')
      ? {
          toValidate: { count: 4, centimes: 2_130_400 },
          unpaid: has(granted, 'supplier_payments.view') ? { count: 5, centimes: 3_401_000 } : null,
          overdue: has(granted, 'supplier_payments.view') ? { count: 1, centimes: 250_000 } : null,
        }
      : null,
    cash: has(granted, 'cash.view') ? { cashCentimes: 1_250_000, bankCentimes: 18_640_000, bankAsOf: '2026-11-17' } : null,
  };
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function tenderRow(n: number, p: { reference: string; buyer: string; daysLeft: number | null; chip: TenderRow['deadlineChip']; stage?: TenderRow['stage'] }): TenderRow {
  return {
    id: id(9100 + n),
    reference: p.reference,
    object: 'Travaux de menuiserie aluminium',
    buyerName: p.buyer,
    buyerCustomerId: null,
    nature: 'travaux',
    procedure: 'aoo',
    stage: p.stage ?? 'preparation',
    estimateCentimes: 85_000_000,
    cautionCentimes: 1_500_000,
    submissionDeadline: null,
    submissionDeadlineLocal: null,
    daysLeft: p.daysLeft,
    deadlineChip: p.chip,
    openingLocal: null,
    place: null,
    qualificationText: null,
    papersReady: 2,
    papersTotal: 6,
    papersRing: 'orange',
    bidTtcCentimes: 0,
    goDecision: null,
    responsibleUserId: null,
    responsibleName: null,
    portalUrl: null,
    createdAt: '2026-10-01T09:00:00.000Z',
    // MP1b list fields (0103).
    activityState: 'none',
    submittedLateEntry: false,
    siteVisitLocal: null,
    cautionFromLots: false,
  };
}

/** Sorted by deadline as the server does; one already passed (left out by the tile), one without a date. */
export const TENDERS: TenderRow[] = [
  tenderRow(1, { reference: 'AO 12/2026', buyer: 'Commune de Témara', daysLeft: -2, chip: 'grey' }),
  tenderRow(2, { reference: 'AO 31/2026', buyer: 'ONEE Branche Eau', daysLeft: 0, chip: 'red' }),
  tenderRow(3, { reference: 'AO 07/2026/DRE', buyer: 'Direction régionale de l’équipement', daysLeft: 3, chip: 'orange' }),
  tenderRow(4, { reference: 'AO 44/2026', buyer: 'Université Mohammed V', daysLeft: 12, chip: 'green' }),
  tenderRow(5, { reference: 'AO 50/2026', buyer: 'Préfecture de Salé', daysLeft: 20, chip: 'neutral' }),
  tenderRow(6, { reference: 'AO 51/2026', buyer: 'Agence urbaine', daysLeft: null, chip: null }),
];

export const KPIS: OpOutput<typeof purchaseOrdersKpis> = {
  toSend: 2,
  waiting: 4,
  late: 1,
  mine: { toSend: 1, waiting: 2, late: 0 },
  avgOrderCentimes: 1_820_000,
  bought7dCentimes: 5_460_000,
  leadDays: 1.5,
  sent7d: 3,
};

function waitingChecks(n: number): OpOutput<typeof checksWaitingAny> {
  return Array.from({ length: n }, (_, i) => ({
    id: id(9200 + i),
    subjectType: 'customer',
    subjectId: id(9300 + i),
    requestedAt: '2026-11-17T10:00:00.000Z',
    requestedBy: id(9400),
    requestedByName: 'Karim Démo',
    bill: null,
  }));
}

export interface AccueilOptions {
  upcoming?: OpOutput<typeof activitiesMine>['rows'];
  checks?: number;
  tenders?: TenderRow[];
  digest?: RecoDigest;
  sites?: number;
  kpis?: OpOutput<typeof purchaseOrdersKpis>;
  lowStock?: number;
  /** 0198: employees still on the silhouette. */
  photos?: number;
  /** activities.my_summary rows (default: none planned). */
  activities?: OpOutput<typeof activitiesMySummary>;
  /** Signed sheets waiting (attendance.list rows; default 0). */
  sheets?: number;
  /** Requests still 'demande' (site_requests.list total; default 0). */
  requests?: number;
  /** Papers expiring or expired (drive_documents.list total; default 0). */
  papers?: number;
  /** Of those, expired (the 'expired' only total; default 0). */
  papersExpired?: number;
  /** EPI-005: lots expiring within 30 days / already expired (stock_lots.list totals; default 0 = no tile). */
  lotsExpiring?: number;
  lotsExpired?: number;
  /** G5: the day the page thinks is today ('YYYY-MM-DD'; default the day of ACCUEIL_NOW): receivables.aging at today + 7 / + 30. */
  today?: string;
  /** G5: receivables.aging rows at today + 7 and today + 30 (default AGING_AT7 / AGING_AT30). */
  aging?: { at7: AgingRows; at30: AgingRows };
}

/** 'YYYY-MM-DD' + n days (logic.addDays; not imported: e2e loads this file without the app's registry). */
const plusDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const agingRow = (n: number, name: string, notDue: number, d1To30: number): AgingRows[number] => ({
  partnerId: id(n),
  partnerName: name,
  totalOpenCentimes: notDue + d1To30,
  notDueCentimes: notDue,
  d1To30Centimes: d1To30,
  d31To60Centimes: 0,
  d61To90Centimes: 0,
  d90PlusCentimes: 0,
  pendingInstrumentsCentimes: 0,
  unallocatedCentimes: 0,
  creditCentimes: 0,
});
/**
 * G5 "Prochains encaissements": read at today + 30, 15 500,00 DH falls due in the next 30 days and 20 075,50 DH later
 * (the not-late part of "On vous doit": 45 175,50 - 9 600,00 = 35 575,50); read at today + 7, 31 075,50 DH is due from
 * today + 7, so 4 500,00 DH falls due this week. (The late 9 600,00 sit in d31To60 / d1To30 at those days: left out here.)
 */
export const AGING_AT30: AgingRows = [agingRow(9901, 'Client Atlas', 2_007_550, 1_250_000), agingRow(9902, 'Client Souss', 0, 300_000)];
export const AGING_AT7: AgingRows = [agingRow(9901, 'Client Atlas', 2_007_550 + 1_100_000, 0), agingRow(9902, 'Client Souss', 0, 0)];

function signedSheets(n: number): OpOutput<typeof attendanceList> {
  return Array.from({ length: n }, (_, i) => ({
    id: id(9600 + i),
    projectId: id(9700),
    projectName: 'Chantier Démo',
    workDate: '2026-11-17',
    status: 'signe' as const,
    headCount: 8,
    present: 7,
    halfDay: 1,
    pendingProposals: 0,
    signedByName: 'Chef Démo',
    signedAt: '2026-11-17T17:00:00.000Z',
    signedAtLocal: '2026-11-17T18:00',
    validatedAt: null,
    rejectNote: null,
    updatedAt: '2026-11-17T17:00:00.000Z',
  }));
}

function lowStock(n: number): OpOutput<typeof stockReorder> {
  return Array.from({ length: n }, (_, i) => ({ itemId: id(9500 + i), code: `PRF-${100 + i}`, name: `Profilé aluminium ${i + 1}`, unitCode: 'm', qtyBase: '4.000', minQtyBase: '20.000' }));
}

/** The ops of the page (marches_reco.digest too), answered for this set of rights (an op the person may not call is never asked). */
export function accueilServer(granted: readonly string[], o: AccueilOptions = {}): FixtureEntry[] {
  return [
    fixture(moneyWeekly, { state: 'off', today: '2026-11-18', monday: '2026-11-16', facts: [] }),
    fixture(moneyWeeklyEmail, { state: 'unavailable' }),
    fixture(accountingDashboard, dashboardFor(granted)),
    fixture(checksWaitingAny, waitingChecks(o.checks ?? 3)),
    // L2: the rail counter reads checks.count (same number as the waiting list)
    fixture(checksCount, { waiting: o.checks ?? 3 }),
    fixture(purchaseOrdersKpis, o.kpis ?? KPIS),
    fixture(tendersList, { rows: o.tenders ?? TENDERS, total: (o.tenders ?? TENDERS).length, groups: [], totals: null }),
    fixture(marchesRecoDigest, o.digest ?? DIGEST),
    fixture(stockReorder, lowStock(o.lowStock ?? 2)),
    fixture(projectsList, { rows: [], total: o.sites ?? 4, groups: [], totals: null }),
    fixture(employeesMissingPhoto, { count: o.photos ?? 3, rows: [] }),
    fixture(activitiesMine, { rows: o.upcoming ?? [], total: o.upcoming?.length ?? 0, groups: [], totals: null }),
    fixture(activitiesMySummary, o.activities ?? []),
    fixture(attendanceList, signedSheets(o.sheets ?? 0)),
    fixture(siteRequestsList, { rows: [], total: o.requests ?? 0, groups: [], totals: null }),
    fixture(driveDocumentsList, (i) => {
      const total = (i.filters ?? []).join() === 'expired' ? (o.papersExpired ?? 0) : (o.papers ?? 0);
      const expired = (o.papersExpired ?? 0) > 0;
      const rows: OpOutput<typeof driveDocumentsList>['rows'] =
        total > 0
          ? [
              {
                id: id(9801),
                folderId: id(9800),
                folderName: 'Pièces',
                name: 'Attestation CNSS.pdf',
                currentVersion: 1,
                fileId: id(9802),
                mime: 'application/pdf',
                bytes: 1200,
                ownerId: id(9400),
                ownerName: 'Samir Démo',
                linkedType: null,
                linkedId: null,
                linkedRecordState: null,
                deletable: false,
                source: 'upload',
                docType: 'cnss',
                issuedOn: '2026-01-01',
                expiresOn: expired ? '2026-11-01' : '2026-12-01',
                expiryState: expired ? 'expired' : 'soon',
                locked: false,
                trashedAt: null,
                createdAt: '2026-01-01T09:00:00.000Z',
                updatedAt: '2026-01-01T09:00:00.000Z',
                tagIds: [],
              },
            ]
          : [];
      return { rows, total, groups: [], totals: null };
    }),
    fixture(stockLotsList, (i) => ({ rows: [], total: (i.filters ?? []).join() === 'expired' ? (o.lotsExpired ?? 0) : (o.lotsExpiring ?? 0), groups: [], totals: null })),
    fixture(receivablesAging, (i) => {
      const week = plusDays(o.today ?? ACCUEIL_NOW.slice(0, 10), 7);
      const a = o.aging ?? { at7: AGING_AT7, at30: AGING_AT30 };
      return i.asOf !== null && i.asOf <= week ? a.at7 : a.at30;
    }),
  ];
}
