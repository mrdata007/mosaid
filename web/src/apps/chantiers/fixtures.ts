// Invented Chantiers "server" for tests and Playwright (no company data): three sites (one direct-mode villa where
// the caller is the site chief, one tracked-store building, one archived), their lots, members, site stores with
// levels, 'site_direct' moves, and three material requests (asked, ordered, refused). Every answer goes through the
// op's output schema (fixture() / the transport), so it cannot drift from the contract. What it derives (levels
// after a use / count / transfer, progress from the lots) stands in for the database in tests only: the screens
// never compute them. Writes with a clientEventId replay as 0079 does (same id + same content -> same answer;
// other content -> invalid_event). Rights and the site row rule follow the caller's codes (`codes`).
import {
  chantiersAssignLot,
  chantiersCostsByLot,
  chantiersCreate,
  chantiersGet,
  chantiersList,
  chantiersSetMembers,
  chantiersUpdate,
  employeesFaces,
  itemsList,
  locationsList,
  membersPick,
  projectLotsList,
  projectLotsSave,
  projectLotsSetProgress,
  projectsList,
  siteRequestsDecide,
  siteRequestsDraft,
  siteRequestsGet,
  siteRequestsList,
  siteRequestsToPurchaseOrder,
  siteRequestsToTransfer,
  siteStockCancelDirectReceipt,
  siteStockCount,
  siteStockUse,
  stockMoves,
  stockOnHand,
  suppliersList,
  transfersGet,
  unitsList,
  vatRates,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';
import { DEMO_USER_ID } from '../fixtures';

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const siteId = (n: number) => id('8090', n);
export const receiptId = (n: number) => id('8082', n);
export const lotId = (n: number) => id('8091', n);
export const reqId = (n: number) => id('8092', n);
export const itemId = (n: number) => id('8093', n);
export const unitId = (n: number) => id('8094', n);
export const locId = (n: number) => id('8095', n);
export const moveId = (n: number) => id('8096', n);
export const supplierId = (n: number) => id('8097', n);
export const userId = (n: number) => id('8098', n);
export const empId = (n: number) => id('8099', n);
const PHOTO = 'web:placeholder';

/** Template roles of db/src/permissions.ts, Chantiers codes only (0079: chef_chantier, achats; owner holds all). */
export const OWNER_CODES = [
  'sites.view',
  'sites.view_all',
  'sites.manage',
  'site_requests.draft',
  'projects.manage',
  'purchases.view',
  'purchases.manage',
  'purchases.post',
  'stock.post',
  'stock.correct',
  'stock.view_movements',
  'costs.view',
  'employees.view',
  'partners.view',
];
export const ROLE_CODES = {
  owner: OWNER_CODES,
  // admin: no costs.view
  admin: OWNER_CODES.filter((c) => c !== 'costs.view'),
  chef: ['sites.view', 'site_requests.draft', 'purchases.draft', 'expenses.draft', 'stock.view_movements'],
  achats: ['sites.view', 'sites.view_all', 'purchases.view', 'purchases.manage', 'partners.view'],
  // a site storekeeper (member magasinier) who holds stock.post
  magasinier: ['sites.view', 'site_requests.draft', 'stock.post', 'stock.view_movements'],
} as const;

export const MEMBERS = [
  { userId: DEMO_USER_ID, displayName: 'Samir Démo', facePhotoPath: null },
  { userId: userId(1), displayName: 'Nadia Bennani', facePhotoPath: null },
  { userId: userId(2), displayName: 'Youssef Alami', facePhotoPath: null },
];
export const EMPLOYEES = [
  { id: empId(1), displayName: 'Samir Démo', facePhotoPath: PHOTO },
  { id: empId(2), displayName: 'Hamid Tazi', facePhotoPath: PHOTO },
];
export const UNITS = [
  { id: unitId(1), code: 'sac', icon: null },
  { id: unitId(2), code: 'm³', icon: null },
  { id: unitId(3), code: 'barre', icon: null },
  { id: unitId(4), code: 'm²', icon: null },
];
export const ITEMS = [
  { n: 1, code: 'CIM-45', name: 'Ciment CPJ45 50 kg', unit: 1 },
  { n: 2, code: 'SAB-01', name: 'Sable de rivière', unit: 2 },
  { n: 3, code: 'FER-12', name: 'Fer à béton HA12', unit: 3 },
  { n: 4, code: 'CAR-60', name: 'Carrelage 60x60', unit: 4 },
];

type ChantierRec = NonNullable<OpOutput<typeof chantiersGet>>;
type Lot = ChantierRec['lots'][number];
type Member = ChantierRec['members'][number];
type RequestRec = NonNullable<OpOutput<typeof siteRequestsGet>>;
type Level = OpOutput<typeof stockOnHand>['rows'][number];
type Move = OpOutput<typeof stockMoves>['rows'][number];

export interface ChantiersOptions {
  /** The caller's codes (default: the owner's). */
  codes?: readonly string[];
  /** No site at all (the empty state). */
  empty?: boolean;
  /** FW3: the sites exist but the caller is in no team (the first site loses its chief, the caller's seat). */
  noTeam?: boolean;
}

const at = (day: string, h: number, m = 0) => `${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;

export function chantiersServer(opts: ChantiersOptions = {}) {
  const codes = new Set(opts.codes ?? OWNER_CODES);
  const has = (c: string) => codes.has(c);
  const calls: { name: string; input: unknown }[] = [];
  const events = new Map<string, { content: string; answer: unknown }>();
  let n = 50;
  let clock = Date.UTC(2026, 10, 18, 9, 0);
  const now = () => new Date((clock += 60_000)).toISOString();
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  const ok = (data: unknown): Answer => ({ status: 200, body: { data } });

  type Site = Omit<ChantierRec, 'myRole' | 'memberCount' | 'progressBp' | 'openRequests' | 'progress' | 'siteChiefName' | 'lots'> & { lots: Lot[] };
  const lot = (k: number, no: number, name: string, progressBp: number | null, planned: number | null): Lot => ({ id: lotId(k), no, name, position: no, plannedAmountCentimes: planned, progressBp, progressAt: progressBp === null ? null : at('2026-11-15', 10) });
  const site = (k: number, name: string, extra: Partial<Site>): Site => ({
    projectId: siteId(k),
    number: k,
    year: 2026,
    name,
    projectStatus: 'accepted',
    city: '',
    address: '',
    archived: false,
    siteMode: 'direct',
    siteLocationId: locId(10 + k),
    siteChiefEmployeeId: null,
    plannedStart: null,
    plannedEnd: null,
    region: '',
    latitude: null,
    longitude: null,
    clientContact: '',
    architect: '',
    designOffice: '',
    controlOffice: '',
    safetyOfficer: '',
    progressMode: 'lots',
    driveFolderId: null,
    createdAt: at('2026-11-01', 9, k),
    members: [],
    lots: [],
    ...extra,
  });
  const sites: Site[] = opts.empty
    ? []
    : [
        site(1, 'Villa Bouskoura', {
          city: 'Bouskoura',
          address: 'Lot Al Fath, villa 12',
          region: 'Casablanca-Settat',
          siteChiefEmployeeId: empId(1),
          plannedStart: '2026-10-01',
          plannedEnd: '2027-03-31',
          architect: 'Cabinet Démo Architectes',
          members: [
            { userId: DEMO_USER_ID, displayName: 'Samir Démo', role: 'chef' },
            { userId: userId(1), displayName: 'Nadia Bennani', role: 'conducteur' },
          ],
          lots: [lot(1, 1, 'Terrassement', 10000, 4_000_000), lot(2, 2, 'Gros œuvre', 4000, 12_000_000), lot(3, 3, 'Électricité', null, 2_000_000)],
        }),
        site(2, 'Immeuble Maarif', {
          city: 'Casablanca',
          address: 'Rue Démo 45',
          siteMode: 'suivi',
          plannedStart: '2026-09-15',
          members: [{ userId: userId(2), displayName: 'Youssef Alami', role: 'magasinier' }],
          lots: [lot(4, 1, 'Gros œuvre', 7000, null), lot(5, 2, 'Revêtements', 1000, null)],
        }),
        site(3, 'Hangar Ain Sebaa', { city: 'Casablanca', archived: true, projectStatus: 'closed', lots: [] }),
      ];
  type AssignableCost = NonNullable<OpOutput<typeof chantiersCostsByLot>['assignableCosts']>[number];
  // A billed supplier credit is a genuine negative unassigned amount.
  const villaCosts: AssignableCost[] = [
    { source: 'stock_movement', sourceId: moveId(91), label: 'Planche bois', occurredOn: '2026-11-15',
      actualCentimes: 30_000, lotId: lotId(2) },
    { source: 'supplier_invoice_line', sourceId: moveId(92), label: 'Avoir fournisseur', occurredOn: '2026-11-12',
      actualCentimes: -2_000, lotId: null },
  ];
  if (opts.noTeam) for (const s of sites) s.members = s.members.filter((m) => m.userId !== DEMO_USER_ID);
  const siteOf = (pid: string) => sites.find((s) => s.projectId === pid);
  const myRole = (s: Site) => s.members.find((m) => m.userId === DEMO_USER_ID)?.role ?? null;
  const visible = (s: Site) => has('sites.view_all') || myRole(s) !== null;
  const locations = [
    { id: locId(1), kind: 'warehouse' as const, name: 'Dépôt principal', photoPath: null, isDefault: true, active: true },
    { id: locId(2), kind: 'vehicle' as const, name: 'Camion 1', photoPath: null, isDefault: false, active: true },
    ...sites.map((s) => ({ id: s.siteLocationId!, kind: 'site' as const, name: `Chantier ${s.year}-${String(s.number).padStart(4, '0')} ${s.name}`, photoPath: null, isDefault: false, active: !s.archived })),
  ];
  const item = (k: number) => ITEMS.find((i) => i.n === k)!;
  const unitCode = (u: number) => UNITS.find((x) => x.id === unitId(u))!.code;
  const levelRow = (loc: string, k: number, qty: number): Level => {
    const l = locations.find((x) => x.id === loc)!;
    const it = item(k);
    return { itemId: itemId(k), itemCode: it.code, itemName: it.name, unitCode: unitCode(it.unit), locationId: loc, locationName: l.name, locationKind: l.kind, batchId: null, batchNumber: null, expiryDate: null, qtyBase: qty.toFixed(3) };
  };
  const levels: Level[] = opts.empty
    ? []
    : [levelRow(locId(1), 1, 200), levelRow(locId(1), 3, 500), levelRow(locId(12), 3, 120), levelRow(locId(12), 4, 45), levelRow(locId(11), 1, 4)];
  const moves: Move[] = opts.empty
    ? []
    : [
        { id: moveId(1), occurredAt: at('2026-11-12', 8, 30), type: 'issue_production', itemId: itemId(2), itemCode: 'SAB-01', itemName: 'Sable de rivière', unitCode: 'm³', locationId: locId(11), locationName: locations[2]!.name, batchId: null, batchNumber: null, qtyBase: '-6.000', sourceType: 'site_direct', sourceId: moveId(101), transferId: null, projectId: siteId(1), reversesId: null, reason: null, valueCentimes: null, receiptId: receiptId(1) },
        { id: moveId(2), occurredAt: at('2026-11-14', 9), type: 'issue_production', itemId: itemId(1), itemCode: 'CIM-45', itemName: 'Ciment CPJ45 50 kg', unitCode: 'sac', locationId: locId(11), locationName: locations[2]!.name, batchId: null, batchNumber: null, qtyBase: '-40.000', sourceType: 'site_direct', sourceId: moveId(102), transferId: null, projectId: siteId(1), reversesId: null, reason: null, valueCentimes: null, receiptId: receiptId(2) },
      ];

  const cancelled = new Set<string>();

  type Req = Omit<RequestRec, 'projectName' | 'askedByName' | 'lineCount' | 'decidedByName'>;
  const reqs: Req[] = opts.empty
    ? []
    : [
        {
          id: reqId(1),
          number: 1,
          year: 2026,
          displayNumber: 'DM-2026-0001',
          projectId: siteId(1),
          status: 'demande',
          askedBy: DEMO_USER_ID,
          neededOn: '2026-11-20',
          note: 'Pour le coulage de la dalle',
          purchaseOrderId: null,
          createdAt: at('2026-11-17', 7, 45),
          decidedAt: null,
          decisionNote: null,
          transferIds: [],
          lines: [
            { position: 1, itemId: itemId(1), itemName: 'Ciment CPJ45 50 kg', text: '', photoPath: null, qty: '20.000', unitId: unitId(1), unitCode: 'sac' },
            { position: 2, itemId: null, itemName: null, text: 'Treillis soudé', photoPath: null, qty: '5.000', unitId: null, unitCode: null },
          ],
        },
        {
          id: reqId(2),
          number: 2,
          year: 2026,
          displayNumber: 'DM-2026-0002',
          projectId: siteId(2),
          status: 'commande',
          askedBy: userId(2),
          neededOn: null,
          note: '',
          purchaseOrderId: id('8080', 7),
          createdAt: at('2026-11-15', 8),
          decidedAt: at('2026-11-15', 11),
          decisionNote: null,
          transferIds: [],
          lines: [{ position: 1, itemId: itemId(4), itemName: 'Carrelage 60x60', text: '', photoPath: null, qty: '80.000', unitId: unitId(4), unitCode: 'm²' }],
        },
        {
          id: reqId(3),
          number: 3,
          year: 2026,
          displayNumber: 'DM-2026-0003',
          projectId: siteId(1),
          status: 'refuse',
          askedBy: DEMO_USER_ID,
          neededOn: null,
          note: '',
          purchaseOrderId: null,
          createdAt: at('2026-11-10', 8),
          decidedAt: at('2026-11-10', 15),
          decisionNote: 'Déjà livré la semaine dernière',
          transferIds: [],
          lines: [{ position: 1, itemId: itemId(2), itemName: 'Sable de rivière', text: '', photoPath: null, qty: '6.000', unitId: unitId(2), unitCode: 'm³' }],
        },
      ];
  const reqVisible = (r: Req) => {
    const s = siteOf(r.projectId);
    return s !== undefined && visible(s);
  };
  const person = (uid: string) => MEMBERS.find((m) => m.userId === uid)?.displayName ?? null;

  // ---- derived (database stand-ins) ----
  /** app.chantier_progress: lots' typed progress weighted by planned amount, equal weights if any lot has none. */
  function progressOf(s: Site): ChantierRec['progress'] {
    if (s.lots.length === 0) return { physicalBp: null, financialBp: null, physicalSource: null };
    const equal = s.lots.some((l) => l.plannedAmountCentimes === null);
    const w = (l: Lot) => (equal ? 1 : l.plannedAmountCentimes!);
    const total = s.lots.reduce((a, l) => a + w(l), 0);
    const sum = s.lots.reduce((a, l) => a + w(l) * (l.progressBp ?? 0), 0);
    return { physicalBp: total === 0 ? 0 : Math.round(sum / total), financialBp: null, physicalSource: 'lots' };
  }
  const openRequests = (s: Site) => reqs.filter((r) => r.projectId === s.projectId && r.status === 'demande').length;
  const lotOut = (l: Lot): Lot => ({ ...l, plannedAmountCentimes: has('costs.view') ? l.plannedAmountCentimes : null });
  function getOf(s: Site): ChantierRec {
    return {
      ...s,
      siteChiefName: s.siteChiefEmployeeId && has('employees.view') ? (EMPLOYEES.find((e) => e.id === s.siteChiefEmployeeId)?.displayName ?? null) : null,
      myRole: has('sites.view_all') ? null : myRole(s),
      memberCount: s.members.length,
      progressBp: progressOf(s).physicalBp,
      openRequests: openRequests(s),
      progress: progressOf(s),
      lots: s.lots.map(lotOut),
    };
  }
  function rowOf(s: Site): OpOutput<typeof chantiersList>['rows'][number] {
    const g = getOf(s);
    return {
      projectId: g.projectId,
      number: g.number,
      year: g.year,
      name: g.name,
      projectStatus: g.projectStatus,
      city: g.city,
      address: g.address,
      archived: g.archived,
      siteMode: g.siteMode,
      siteLocationId: g.siteLocationId,
      siteChiefEmployeeId: g.siteChiefEmployeeId,
      siteChiefName: g.siteChiefName,
      myRole: g.myRole,
      memberCount: g.memberCount,
      plannedStart: g.plannedStart,
      plannedEnd: g.plannedEnd,
      progressBp: g.progressBp,
      openRequests: g.openRequests,
    };
  }
  const reqOut = (r: Req): RequestRec => ({
    ...r,
    projectName: siteOf(r.projectId)!.name,
    askedByName: person(r.askedBy),
    lineCount: r.lines.length,
    decidedByName: r.decidedAt ? 'Samir Démo' : null,
  });
  const reqRow = (r: Req): OpOutput<typeof siteRequestsList>['rows'][number] => {
    const { decisionNote: _n, transferIds: _t, lines: _l, decidedByName: _d, ...rest } = reqOut(r);
    return rest;
  };

  function page<R>(rows: R[], q: { offset: number; limit: number }, groups: { key: string | null; label: string | null; count: number }[] = []) {
    return { rows: rows.slice(q.offset, q.offset + q.limit), total: rows.length, groups: groups.map((g) => ({ ...g, htCentimes: null, ttcCentimes: null })), totals: null };
  }
  function groupsOf<R>(rows: R[], keyOf: (r: R) => string | null, labelOf: (r: R) => string | null) {
    const out = new Map<string | null, { key: string | null; label: string | null; count: number }>();
    for (const r of rows) {
      const k = keyOf(r);
      const g = out.get(k) ?? { key: k, label: labelOf(r), count: 0 };
      g.count++;
      out.set(k, g);
    }
    return [...out.values()];
  }
  const contains = (hay: string | null, text: string) => (hay ?? '').toLocaleLowerCase('fr').includes(text.toLocaleLowerCase('fr'));

  function listSites(q: OpInput<typeof chantiersList>) {
    const f = q.filters ?? [];
    let rows = sites.filter(visible);
    const st = f.filter((x) => x !== 'mine');
    const state = { ongoing: 'accepted', draft: 'draft', closed: 'closed' } as const;
    if (st.length) rows = rows.filter((s) => st.some((x) => (x === 'archived' ? s.archived : !s.archived && (x === 'active' || s.projectStatus === state[x as keyof typeof state]))));
    if (f.includes('mine')) rows = rows.filter((s) => myRole(s) !== null);
    if (q.search) rows = rows.filter((s) => contains(q.search!.field === 'name' ? s.name : s.city, q.search!.text));
    const dir = q.sort.dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => dir * (q.sort.field === 'name' ? a.name.localeCompare(b.name, 'fr') : q.sort.field === 'city' ? a.city.localeCompare(b.city, 'fr') : q.sort.field === 'planned_start' ? (a.plannedStart ?? '').localeCompare(b.plannedStart ?? '') : a.number - b.number));
    const g = q.groupBy;
    const key = (s: Site) => (g === 'city' ? s.city || null : g === 'status' ? s.projectStatus : null);
    const groups = g ? groupsOf(rows, key, key) : [];
    if (g && q.groupKey) rows = rows.filter((s) => key(s) === q.groupKey!.value);
    return page(rows.map(rowOf), q, groups);
  }
  function listReqs(q: OpInput<typeof siteRequestsList>) {
    const f = q.filters ?? [];
    let rows = reqs.filter(reqVisible);
    if (q.projectId) rows = rows.filter((r) => r.projectId === q.projectId);
    const st = f.filter((x) => x !== 'mine');
    if (st.length) rows = rows.filter((r) => st.includes(r.status));
    if (f.includes('mine')) rows = rows.filter((r) => r.askedBy === DEMO_USER_ID);
    if (q.search) rows = rows.filter((r) => (q.search!.field === 'project' ? contains(siteOf(r.projectId)!.name, q.search!.text) : r.lines.some((l) => contains(l.text, q.search!.text) || contains(l.itemName, q.search!.text))));
    const dir = q.sort.dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => dir * (q.sort.field === 'number' ? a.number - b.number : q.sort.field === 'needed_on' ? (a.neededOn ?? '').localeCompare(b.neededOn ?? '') : a.createdAt.localeCompare(b.createdAt)));
    const g = q.groupBy;
    const key = (r: Req) => (g === 'status' ? r.status : g === 'project' ? r.projectId : null);
    const lab = (r: Req) => (g === 'project' ? siteOf(r.projectId)!.name : key(r));
    const groups = g ? groupsOf(rows, key, lab) : [];
    if (g && q.groupKey) rows = rows.filter((r) => key(r) === q.groupKey!.value);
    return page(rows.map(reqRow), q, groups);
  }

  /** 0079 replay: same event + same content -> the first answer; other content -> invalid_event. */
  function once(eventId: string, input: unknown, run: () => Answer): Answer {
    const { clientEventId: _e, ...rest } = input as Record<string, unknown>;
    const content = JSON.stringify(rest);
    const seen = events.get(eventId);
    if (seen) return seen.content === content ? ok(seen.answer) : fail(409, 'invalid_event');
    const a = run();
    if (a.status === 200) events.set(eventId, { content, answer: (a.body as { data: unknown }).data });
    return a;
  }
  const transfers: { id: string; itemId: string; qtyBase: number; fromLocationId: string; toLocationId: string }[] = [];
  const guard = (code: string): Answer | null => (has(code) ? null : fail(403, 'forbidden_role'));
  /** The site row rule + open project: unknown or not visible -> not_found; closed / archived -> project_closed. */
  function openSite(pid: string): Site | Answer {
    const s = siteOf(pid);
    if (!s || !visible(s)) return fail(404, 'not_found');
    if (s.archived || s.projectStatus === 'closed' || s.projectStatus === 'cancelled') return fail(409, 'project_closed');
    return s;
  }
  const isAnswer = (x: unknown): x is Answer => typeof x === 'object' && x !== null && 'status' in x && 'body' in x;
  function addLevel(loc: string, iid: string, qty: number) {
    const k = ITEMS.find((i) => itemId(i.n) === iid)!.n;
    const l = levels.find((x) => x.locationId === loc && x.itemId === iid);
    if (l) l.qtyBase = (Number(l.qtyBase) + qty).toFixed(3);
    else levels.push(levelRow(loc, k, qty));
  }

  const call = (name: string, run: (input: never) => Answer) => (input: unknown) => {
    calls.push({ name, input });
    return run(input as never);
  };
  const entry = (op: { name: string }, run: (input: never) => Answer): FixtureEntry => ({ op: op as never, answer: call(op.name, run) });

  const entries: FixtureEntry[] = [
    // the transfers made by site_requests.to_transfer, read back one by one (stock.view_movements)
    fixture(transfersGet, (q) => {
      const t = transfers.find((x) => x.id === q.transferId);
      if (!t) return null;
      const it = ITEMS.find((x) => itemId(x.n) === t.itemId)!;
      const loc = (lid: string) => locations.find((x) => x.id === lid)!.name;
      return { id: t.id, occurredAt: now(), toDamaged: false, itemId: t.itemId, itemCode: it.code, itemName: it.name, unitCode: unitCode(it.unit), fromLocationId: t.fromLocationId, fromLocationName: loc(t.fromLocationId), toLocationId: t.toLocationId, toLocationName: loc(t.toLocationId), batchId: null, batchNumber: null, qtyBase: t.qtyBase.toFixed(3), reason: null };
    }),
    fixture(employeesFaces, () => EMPLOYEES),
    fixture(membersPick, (q) => MEMBERS.filter((m) => !q.q || contains(m.displayName, q.q))),
    fixture(unitsList, () => UNITS),
    fixture(vatRates, () => [
      { rateBp: 2000, label: '20 %', active: true },
      { rateBp: 1400, label: '14 %', active: true },
      { rateBp: 1000, label: '10 %', active: true },
    ]),
    fixture(itemsList, () =>
      ITEMS.map((i) => ({ id: itemId(i.n), code: i.code, name: i.name, photoPath: PHOTO, baseUnitId: unitId(i.unit), minQtyBase: null, tracksBatches: false, active: true, qtyBase: '0.000', salePriceCentimes: null, saleVatRateBp: null, invoicePolicy: 'order' as const })),
    ),
    fixture(locationsList, () => locations),
    fixture(suppliersList, () => page([{ id: supplierId(1), name: 'Matériaux Démo SARL', photoPath: PHOTO, legalName: null, ice: null, city: 'Casablanca', phone: null, active: true }], { offset: 0, limit: 80 })),
    fixture(projectsList, () =>
      page(
        [{ id: id('8070', 9), number: 9, year: 2026, name: 'Résidence Démo', photoPath: PHOTO, status: 'accepted' as const, health: null, customerId: null, customerName: null, managerUserId: null, managerName: null, allocatedMinutes: null, spentMinutes: 0, openTaskCount: 0, tagIds: [], acceptedAt: null, closedAt: null, costBasisMarker: null, costBasisSwitchDate: null, createdAt: at('2026-11-02', 9) }],
        { offset: 0, limit: 80 },
      ),
    ),
    fixture(stockOnHand, (q) => {
      let rows = levels.filter((l) => Number(l.qtyBase) > 0 || !(q.filters ?? []).includes('in_stock'));
      const kinds = (q.filters ?? []).filter((f) => f !== 'in_stock');
      if (kinds.length) rows = rows.filter((l) => kinds.includes(l.locationKind));
      if (q.search?.field === 'location') rows = rows.filter((l) => contains(l.locationName, q.search!.text));
      if (q.locationId) rows = rows.filter((l) => l.locationId === q.locationId);
      return page(rows, q);
    }),
    {
      op: stockMoves,
      answer: call('stock.moves', (q: OpInput<typeof stockMoves>) => {
        if (!has('stock.view_movements')) return fail(403, 'forbidden_role');
        let rows = moves;
        if (q.search?.field === 'location') rows = rows.filter((m) => contains(m.locationName, q.search!.text));
        if (q.locationId) rows = rows.filter((m) => m.locationId === q.locationId);
        return ok(page(rows, q));
      }),
    },
    entry(chantiersList, (q: OpInput<typeof chantiersList>) => (has('sites.view') ? ok(listSites(q)) : fail(403, 'forbidden_role'))),
    fixture(chantiersGet, (i) => {
      const s = siteOf(i.projectId);
      return s && visible(s) ? getOf(s) : null;
    }),
    entry(chantiersCreate, (i: OpInput<typeof chantiersCreate>) =>
      guard('sites.manage') ??
      (i.projectId === null ? guard('projects.manage') : null) ??
      once(i.clientEventId, i, () => {
        const k = n++;
        const s = site(k, i.name ?? 'Résidence Démo', {
          projectId: i.projectId ?? siteId(k),
          city: i.details.city ?? '',
          address: i.details.address ?? '',
          siteMode: i.siteMode,
          lots: i.lots.map((name, j) => lot(100 + k * 10 + j, j + 1, name, null, null)),
          members: [],
        });
        sites.push(s);
        locations.push({ id: s.siteLocationId!, kind: 'site', name: `Chantier ${s.year}-${String(s.number).padStart(4, '0')} ${s.name}`, photoPath: null, isDefault: false, active: true });
        return ok({ id: s.projectId });
      }),
    ),
    entry(chantiersUpdate, (i: OpInput<typeof chantiersUpdate>) => {
      const g = guard('sites.manage');
      if (g) return g;
      const s = siteOf(i.projectId);
      if (!s || !visible(s)) return fail(404, 'not_found');
      const f = i.fields as Record<string, unknown>;
      const texts = ['address', 'city', 'region', 'clientContact', 'architect', 'designOffice', 'controlOffice', 'safetyOfficer'];
      for (const [k, v] of Object.entries(f)) (s as Record<string, unknown>)[k] = v === null && texts.includes(k) ? '' : v;
      return ok({ ok: true });
    }),
    entry(chantiersSetMembers, (i: OpInput<typeof chantiersSetMembers>) => {
      const g = guard('sites.manage');
      if (g) return g;
      const s = openSite(i.projectId);
      if (isAnswer(s)) return s;
      s.members = i.members.map((m): Member => ({ userId: m.userId, displayName: person(m.userId), role: m.role }));
      return ok({ ok: true });
    }),
    entry(chantiersCostsByLot, (i: OpInput<typeof chantiersCostsByLot>) => {
      const g = guard('costs.view');
      if (g) return g;
      const s = siteOf(i.projectId);
      if (!s || !visible(s)) return fail(404, 'not_found');
      if (!has('sites.view')) return fail(403, 'forbidden_role');
      if (i.includeAssignable && !has('sites.manage')) return fail(403, 'forbidden_role');
      const costs = s.projectId === siteId(1) ? villaCosts : [];
      const amount = (lot: string | null) => costs.filter((row) => row.lotId === lot)
        .reduce((sum, row) => sum + (row.actualCentimes ?? 0), 0);
      return ok({
        lots: s.lots.map((l) => ({
          lotId: l.id, name: l.name, plannedAmountCentimes: l.plannedAmountCentimes, actualCentimes: amount(l.id),
        })),
        unassignedCentimes: amount(null),
        totalCentimes: costs.reduce((sum, row) => sum + (row.actualCentimes ?? 0), 0),
        ...(i.includeAssignable ? { assignableCosts: costs } : {}),
      });
    }),
    entry(chantiersAssignLot, (i: OpInput<typeof chantiersAssignLot>) => {
      const g = guard('sites.manage');
      if (g) return g;
      const s = siteOf(i.projectId);
      if (!s || !visible(s)) return fail(404, 'not_found');
      const row = s.projectId === siteId(1) ? villaCosts.find((cost) => cost.source === i.source && cost.sourceId === i.sourceId) : undefined;
      if (!row || (i.lotId && !s.lots.some((lot) => lot.id === i.lotId))) return fail(404, 'not_found');
      row.lotId = i.lotId;
      return ok({ ok: true });
    }),
    entry(projectLotsList, (i: OpInput<typeof projectLotsList>) => {
      const s = siteOf(i.projectId);
      return ok(s && visible(s) ? s.lots.map(lotOut) : []);
    }),
    entry(projectLotsSave, (i: OpInput<typeof projectLotsSave>) => {
      const g = guard('sites.manage');
      if (g) return g;
      if (i.plannedAmountCentimes !== undefined && !has('costs.view')) return fail(403, 'forbidden_role');
      const s = openSite(i.projectId);
      if (isAnswer(s)) return s;
      if (i.name && s.lots.some((l) => l.name === i.name && l.id !== i.id)) return fail(409, 'code_taken');
      if (i.id === null) {
        const no = s.lots.length + 1;
        const l = lot(200 + n++, no, i.name ?? `Lot ${no}`, null, i.plannedAmountCentimes ?? null);
        s.lots.push(l);
        return ok({ id: l.id });
      }
      const l = s.lots.find((x) => x.id === i.id);
      if (!l) return fail(404, 'not_found');
      if (i.name) l.name = i.name;
      return ok({ id: l.id });
    }),
    entry(projectLotsSetProgress, (i: OpInput<typeof projectLotsSetProgress>) => {
      const s = sites.find((x) => x.lots.some((l) => l.id === i.lotId));
      if (!s || !visible(s)) return fail(404, 'not_found');
      const role = myRole(s);
      if (!has('sites.manage') && role !== 'chef' && role !== 'conducteur') return fail(403, 'forbidden_role');
      const open = openSite(s.projectId);
      if (isAnswer(open)) return open;
      const l = s.lots.find((x) => x.id === i.lotId)!;
      l.progressBp = i.progressBp;
      l.progressAt = now();
      return ok({ ok: true });
    }),
    entry(siteRequestsList, (q: OpInput<typeof siteRequestsList>) => ok(listReqs(q))),
    fixture(siteRequestsGet, (i) => {
      const r = reqs.find((x) => x.id === i.requestId);
      return r && reqVisible(r) ? reqOut(r) : null;
    }),
    entry(siteRequestsDraft, (i: OpInput<typeof siteRequestsDraft>) => {
      const g = guard('site_requests.draft');
      if (g) return g;
      return once(i.clientEventId, i, () => {
        const s = openSite(i.projectId);
        if (isAnswer(s)) return s;
        if (i.lines.some((l) => !l.itemId && !l.text && !l.photoPath)) return fail(400, 'invalid_input');
        const k = n++;
        reqs.push({
          id: reqId(k),
          number: k,
          year: 2026,
          displayNumber: `DM-2026-${String(k).padStart(4, '0')}`,
          projectId: s.projectId,
          status: 'demande',
          askedBy: DEMO_USER_ID,
          neededOn: i.neededOn,
          note: i.note,
          purchaseOrderId: null,
          createdAt: now(),
          decidedAt: null,
          decisionNote: null,
          transferIds: [],
          lines: i.lines.map((l, j) => {
            const it = ITEMS.find((x) => itemId(x.n) === l.itemId);
            const u = UNITS.find((x) => x.id === l.unitId);
            return { position: j + 1, itemId: l.itemId, itemName: it?.name ?? null, text: l.text, photoPath: l.photoPath, qty: l.qty.toFixed(3), unitId: l.unitId, unitCode: u?.code ?? null };
          }),
        });
        return ok({ id: reqId(k) });
      });
    }),
    entry(siteRequestsDecide, (i: OpInput<typeof siteRequestsDecide>) => {
      const g = guard('sites.manage');
      if (g) return g;
      const r = reqs.find((x) => x.id === i.requestId);
      if (!r || !reqVisible(r)) return fail(404, 'not_found');
      if (r.status !== 'demande') return fail(409, 'invalid_transition');
      r.status = 'refuse';
      r.decisionNote = i.note;
      r.decidedAt = now();
      return ok({ ok: true });
    }),
    entry(siteRequestsToPurchaseOrder, (i: OpInput<typeof siteRequestsToPurchaseOrder>) => {
      const g = guard('purchases.manage');
      if (g) return g;
      return once(i.clientEventId, i, () => {
        const r = reqs.find((x) => x.id === i.requestId);
        if (!r || !reqVisible(r)) return fail(404, 'not_found');
        const s = openSite(r.projectId);
        if (isAnswer(s)) return s;
        if (r.status !== 'demande') return fail(409, 'invalid_transition');
        r.status = 'commande';
        r.purchaseOrderId = id('8080', n++);
        r.decidedAt = now();
        return ok({ id: r.purchaseOrderId });
      });
    }),
    entry(siteRequestsToTransfer, (i: OpInput<typeof siteRequestsToTransfer>) => {
      const g = guard('stock.post');
      if (g) return g;
      return once(i.clientEventId, i, () => {
        const r = reqs.find((x) => x.id === i.requestId);
        if (!r || !reqVisible(r)) return fail(404, 'not_found');
        const s = openSite(r.projectId);
        if (isAnswer(s)) return s;
        if (r.status !== 'demande') return fail(409, 'invalid_transition');
        for (const l of i.lines) {
          const from = levels.find((x) => x.locationId === i.fromLocationId && x.itemId === l.itemId);
          if (!from || Number(from.qtyBase) < l.qtyBase) return fail(409, 'insufficient_stock');
        }
        for (const l of i.lines) {
          addLevel(i.fromLocationId, l.itemId, -l.qtyBase);
          addLevel(s.siteLocationId!, l.itemId, l.qtyBase);
          const tid = id('8081', n++);
          r.transferIds.push(tid);
          transfers.push({ id: tid, itemId: l.itemId, qtyBase: l.qtyBase, fromLocationId: i.fromLocationId, toLocationId: s.siteLocationId! });
        }
        r.status = 'transfere';
        r.decidedAt = now();
        return ok({ id: r.id });
      });
    }),
    entry(siteStockUse, (i: OpInput<typeof siteStockUse>) => {
      const g = guard('stock.post');
      if (g) return g;
      return once(i.clientEventId, i, () => {
        const s = openSite(i.projectId);
        if (isAnswer(s)) return s;
        const l = levels.find((x) => x.locationId === s.siteLocationId && x.itemId === i.itemId);
        if (!l || Number(l.qtyBase) < i.qtyBase) return fail(409, 'insufficient_stock');
        addLevel(s.siteLocationId!, i.itemId, -i.qtyBase);
        return ok({ id: moveId(n++) });
      });
    }),
    entry(siteStockCancelDirectReceipt, (i: OpInput<typeof siteStockCancelDirectReceipt>) => {
      if (!has('stock.correct') || !has('purchases.post')) return fail(403, 'forbidden_role');
      return once(i.clientEventId, i, () => {
        const m = moves.find((x) => x.receiptId === i.receiptId);
        if (!m) return cancelled.has(i.receiptId) ? fail(409, 'already_decided') : fail(404, 'not_found');
        if (i.receiptId === receiptId(2)) return fail(409, 'stock_moved_after');
        cancelled.add(i.receiptId);
        moves.splice(moves.indexOf(m), 1);
        return ok({ id: i.receiptId });
      });
    }),
    entry(siteStockCount, (i: OpInput<typeof siteStockCount>) => {
      const g = guard('stock.post');
      if (g) return g;
      return once(i.clientEventId, i, () => {
        const s = openSite(i.projectId);
        if (isAnswer(s)) return s;
        const l = levels.find((x) => x.locationId === s.siteLocationId && x.itemId === i.itemId);
        const before = l ? Number(l.qtyBase) : 0;
        if (before === i.countedQtyBase) return ok({ movementId: null });
        addLevel(s.siteLocationId!, i.itemId, i.countedQtyBase - before);
        return ok({ movementId: moveId(n++) });
      });
    }),
  ];

  return { entries, sites, reqs, levels, calls };
}
