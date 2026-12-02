// Invented Fabrication "server" for tests and Playwright (no company data): a small joinery workshop with two
// products and their steps, runs in every state (one open with a worker on a step, one abnormal with a line to
// check, one closed with its frozen minutes, one cancelled), material lines waiting for the office, three workers,
// two projects (one open, one closed). Items, units and locations are the Inventaire server's (withFabrication adds
// only what a shared fixture list does not answer yet). Every answer goes through the op's output schema
// (fixture() / the transport), so it cannot drift from the contract. Labour and values are null unless `costs`
// (costs.view) / `values` (+ stock_value.view) are set: the server's rule, the screens never compute them.
import {
  employeesFaces,
  productsGet,
  productsList,
  productsSave,
  productsSaveSteps,
  projectsGet,
  projectsList,
  runsCancel,
  runsClose,
  runsCreate,
  runsGet,
  runsList,
  runsOpen,
  runsSetAbnormal,
  usagesAdd,
  usagesConfirm,
  usagesLots,
  usagesReject,
  usagesReverse,
  usagesToConfirm,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';
import { INV_ITEMS, INV_LOCATIONS, INV_UNITS, invItemId, invUnitId, inventaireServer, locId, onlyMissing, type InventaireOptions } from '../inventaire/fixtures';

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const runId = (n: number) => id('8070', n);
export const prodId = (n: number) => id('8071', n);
export const stepId = (n: number) => id('8072', n);
export const usageId = (n: number) => id('8073', n);
export const workerId = (n: number) => id('8074', n);
export const projId = (n: number) => id('8075', n);
const photo = (n: number) => `file:${id('8076', n)}`;
/** W2-E: the lots usages.lots answers for any item (one the run took, one it did not). */
export const lotId = (n: number) => id('8078', n);
export const FAB_LOTS = [
  { batchId: lotId(1), batchNumber: 'LOT-A', expiryDate: '2027-01-31', outQtyBase: '2.000', stockQtyBase: '0.000' },
  { batchId: lotId(2), batchNumber: 'LOT-B', expiryDate: null, outQtyBase: '0.000', stockQtyBase: '4.000' },
];

type RunDetail = NonNullable<OpOutput<typeof runsGet>>;
type Product = NonNullable<OpOutput<typeof productsGet>>;
type Usage = RunDetail['usages'][number];
type Project = NonNullable<OpOutput<typeof projectsGet>>;

/** The runs the screens open (one per state). */
export const FAB_RUNS = { open: runId(1), abnormal: runId(2), closed: runId(3), cancelled: runId(4) } as const;
export const FAB_PRODUCTS = { table: prodId(1), vasque: prodId(2), archived: prodId(3) } as const;
export const FAB_PROJECTS = { open: projId(1), closed: projId(2) } as const;

export const FAB_WORKERS = [
  { id: workerId(1), displayName: 'Youssef', facePhotoPath: photo(91), isSelf: true },
  { id: workerId(2), displayName: 'Hamid', facePhotoPath: photo(92), isSelf: false },
  { id: workerId(3), displayName: 'Rachid', facePhotoPath: photo(93), isSelf: false },
];

function demoProducts(lotOutput = false): Product[] {
  const step = (n: number, position: number, name: string, active = true) => ({ id: stepId(n), position, name, photoPath: photo(n), active });
  return [
    {
      id: FAB_PRODUCTS.table,
      name: 'Table chêne 180',
      photoPath: photo(1),
      active: true,
      stockItem: { id: invItemId(4), code: 'IT-0104', name: 'Plinthe chêne', tracksBatches: lotOutput },
      runs: { open: 2, closed: 1, cancelled: 0 },
      steps: [step(1, 1, 'Découpe'), step(2, 2, 'Assemblage'), step(3, 3, 'Ponçage'), step(4, 4, 'Vernis'), step(5, 5, 'Ancien collage', false)],
    },
    {
      id: FAB_PRODUCTS.vasque,
      name: 'Meuble vasque',
      photoPath: photo(2),
      active: true,
      stockItem: null,
      runs: { open: 0, closed: 0, cancelled: 1 },
      steps: [step(11, 1, 'Découpe'), step(12, 2, 'Montage')],
    },
    { id: FAB_PRODUCTS.archived, name: 'Étagère pin (ancien)', photoPath: photo(3), active: false, stockItem: null, runs: { open: 0, closed: 0, cancelled: 0 }, steps: [] },
  ];
}

function project(n: number, name: string, status: Project['status']): Project {
  return {
    id: projId(n),
    number: n,
    year: 2026,
    name,
    photoPath: photo(80 + n),
    status,
    health: null,
    customerId: null,
    customerName: null,
    managerUserId: null,
    managerName: null,
    allocatedMinutes: null,
    spentMinutes: 0,
    openTaskCount: 0,
    tagIds: [],
    acceptedAt: status === 'draft' ? null : '2026-11-02T09:00:00Z',
    closedAt: status === 'closed' ? '2026-11-10T09:00:00Z' : null,
    costBasisMarker: null,
    costBasisSwitchDate: null,
    createdAt: '2026-11-01T09:00:00Z',
    description: '',
    taskLabel: null,
    cancelReason: null,
    salePriceCentimes: null,
    saleVatCentimes: null,
    taskCount: 0,
    quoteCount: null,
    orderCount: null,
    invoiceCount: null,
    documentCount: 0,
    runCount: null,
    canManage: true,
    canClose: true,
    canManageTasks: true,
    canSeeCosts: false,
  };
}

interface DemoRun {
  run: RunDetail;
  /** Who is on which step now (runs.open), by step id. */
  running: Record<string, string[]>;
}

function usage(n: number, item: number, s: Partial<Usage> & { status: Usage['status'] }): Usage {
  const it = INV_ITEMS.find((i) => i.id === invItemId(item))!;
  return {
    id: usageId(n),
    itemId: it.id,
    itemCode: it.code,
    itemName: it.name,
    unitCode: INV_UNITS[it.unit - 1]!.code,
    locationId: locId(1),
    batchId: null,
    direction: 'used',
    proposedQtyBase: '2.000',
    qtyBase: null,
    source: 'tap_count',
    checkReason: null,
    employeeId: workerId(1),
    createdAt: '2026-11-17T10:00:00Z',
    decidedAt: null,
    stockMovementId: null,
    valueCentimes: null,
    ...s,
  };
}

export interface FabricationOptions {
  /** costs.view: labour per run / step / employee; else null. */
  costs?: boolean;
  /** costs.view + stock_value.view: output value and line values; else null. */
  values?: boolean;
  /** C2: simulate a signed-in user with no linked employee row (isSelf false for all). */
  noSelfEmployee?: boolean;
  /** No run at all (the empty states). */
  empty?: boolean;
  /** Inventaire server options (items, units, locations). */
  inventaire?: InventaireOptions;
  /** W2-E: the table's finished stock item tracks lots (the close asks the lot number). */
  lotOutput?: boolean;
}

type ListIn = { filters: string[]; groupBy: string | null; search: { field: string; text: string } | null; sort: { field: string; dir: 'asc' | 'desc' }; offset: number; limit: number; groupKey?: { value: string | null } | null };
const data = (d: unknown): Answer => ({ status: 200, body: { data: d } });
const fail = (status: number, code: string): Answer => ({ status, body: { code } });

export function fabricationServer(opts: FabricationOptions = {}) {
  const products = new Map(demoProducts(opts.lotOutput).map((p) => [p.id, p]));
  const projects = new Map([project(1, 'Cuisine Villa Anfa', 'accepted'), project(2, 'Bureau Maarif', 'closed')].map((p) => [p.id, p]));
  const labour = (c: number) => (opts.costs ? c : null);
  const value = (c: number) => (opts.values ? c : null);
  const steps = (pid: string, minutes: number[]) =>
    products
      .get(pid)!
      .steps.map((s, i) => ({ stepId: s.id, position: s.position, name: s.name, photoPath: s.photoPath, active: s.active, minutes: minutes[i] ?? 0, labourCentimes: labour(Math.round((minutes[i] ?? 0) * 50)) }));
  const base = (n: number, pid: string, status: RunDetail['status'], extra: Partial<RunDetail> = {}): RunDetail => ({
    id: runId(n),
    number: n,
    year: 2026,
    status,
    productId: pid,
    productName: products.get(pid)!.name,
    quantity: '4.000',
    outputQty: null,
    isAbnormal: false,
    needsCheck: false,
    projectId: null,
    projectName: null,
    unitCode: 'Unité',
    costDeclared: false,
    createdAt: `2026-11-1${n}T08:00:00Z`,
    closedAt: null,
    abnormalReason: null,
    outputValueCentimes: null,
    minutes: 0,
    labourCentimes: labour(0),
    steps: steps(pid, []),
    work: [],
    usages: [],
    locationId: null,
    locationName: null,
    cancelReason: null,
    ...extra,
  });
  const runs = new Map<string, DemoRun>(
    opts.empty
      ? []
      : [
          {
            run: base(1, FAB_PRODUCTS.table, 'open', {
              projectId: FAB_PROJECTS.open,
              projectName: projects.get(FAB_PROJECTS.open)?.name ?? null,
              minutes: 185,
              labourCentimes: labour(9250),
              steps: steps(FAB_PRODUCTS.table, [125, 60]),
              work: [
                { stepId: stepId(1), employeeId: workerId(1), minutes: 125, labourCentimes: labour(6250) },
                { stepId: stepId(2), employeeId: workerId(2), minutes: 60, labourCentimes: labour(3000) },
              ],
              usages: [
                usage(1, 4, { status: 'proposed', proposedQtyBase: '6.000' }),
                usage(2, 2, { status: 'confirmed', qtyBase: '1.500', proposedQtyBase: '1.500', decidedAt: '2026-11-17T11:00:00Z', stockMovementId: id('8077', 1), valueCentimes: value(12000) }),
              ],
            }),
            running: { [stepId(2)]: [workerId(2), workerId(3)] },
          },
          {
            run: base(2, FAB_PRODUCTS.table, 'open', {
              quantity: '2.000',
              isAbnormal: true,
              abnormalReason: 'Bois humide, collage à refaire',
              needsCheck: true,
              minutes: 40,
              steps: steps(FAB_PRODUCTS.table, [40]),
              work: [{ stepId: stepId(1), employeeId: workerId(3), minutes: 40, labourCentimes: labour(2000) }],
              labourCentimes: labour(2000),
              usages: [usage(3, 1, { status: 'needs_check', checkReason: 'insufficient_stock', source: 'ai_photo', employeeId: workerId(3), proposedQtyBase: '12.000' })],
            }),
            running: {},
          },
          {
            run: base(3, FAB_PRODUCTS.table, 'closed', {
              quantity: '2.000',
              outputQty: '2.000',
              closedAt: '2026-11-16T17:00:00Z',
              minutes: 600,
              labourCentimes: labour(30000),
              outputValueCentimes: value(54000),
              steps: steps(FAB_PRODUCTS.table, [180, 240, 120, 60]),
              work: [
                { stepId: stepId(1), employeeId: workerId(1), minutes: 180, labourCentimes: labour(9000) },
                { stepId: stepId(2), employeeId: workerId(2), minutes: 240, labourCentimes: labour(12000) },
                { stepId: stepId(3), employeeId: workerId(1), minutes: 120, labourCentimes: labour(6000) },
                { stepId: stepId(4), employeeId: workerId(3), minutes: 60, labourCentimes: labour(3000) },
              ],
              usages: [usage(4, 4, { status: 'confirmed', qtyBase: '8.000', proposedQtyBase: '8.000', decidedAt: '2026-11-16T12:00:00Z', stockMovementId: id('8077', 2), valueCentimes: value(24000) })],
            }),
            running: {},
          },
          { run: base(4, FAB_PRODUCTS.vasque, 'cancelled', { quantity: '1.000', cancelReason: 'Créé deux fois' }), running: {} },
        ].map((r) => [r.run.id, r]),
  );
  let nextRun = 5;

  const row = (r: RunDetail) => ({
    id: r.id,
    number: r.number,
    year: r.year,
    status: r.status,
    productId: r.productId,
    projectName: r.projectName ?? null,
    unitCode: r.unitCode ?? null,
    costDeclared: r.costDeclared,
    productName: r.productName,
    quantity: r.quantity,
    outputQty: r.outputQty,
    isAbnormal: r.isAbnormal,
    needsCheck: r.needsCheck,
    projectId: r.projectId,
    createdAt: r.createdAt,
    closedAt: r.closedAt,
  });
  const findUsage = (uid: string) => {
    for (const d of runs.values()) {
      const u = d.run.usages.find((x) => x.id === uid);
      if (u) return { d, u };
    }
    return null;
  };
  const refreshCheck = (d: DemoRun) => {
    d.run.needsCheck = d.run.usages.some((u) => u.status === 'needs_check');
  };

  const entries: FixtureEntry[] = [
    fixture(runsList, (raw) => {
      const q = raw as ListIn;
      const status = q.filters.filter((f) => f === 'open' || f === 'closed' || f === 'cancelled');
      let rows = [...runs.values()]
        .map((d) => row(d.run))
        .filter((r) => (status.length === 0 || status.includes(r.status)) && (!q.filters.includes('abnormal') || r.isAbnormal) && (!q.filters.includes('needs_check') || r.needsCheck));
      if (q.search) {
        const t = q.search.text.toLowerCase();
        rows = rows.filter((r) => (q.search!.field === 'number' ? String(r.number) === t : r.productName.toLowerCase().includes(t)));
      }
      const groups: { key: string | null; label: string | null; count: number; htCentimes: null; ttcCentimes: null }[] = [];
      if (q.groupBy) {
        for (const r of rows) {
          const key = q.groupBy === 'status' ? r.status : r.productId;
          const g = groups.find((x) => x.key === key);
          if (g) g.count += 1;
          else groups.push({ key, label: q.groupBy === 'status' ? r.status : r.productName, count: 1, htCentimes: null, ttcCentimes: null });
        }
        if (q.groupKey) rows = rows.filter((r) => (q.groupBy === 'status' ? r.status : r.productId) === q.groupKey!.value);
      }
      const dir = q.sort.dir === 'asc' ? 1 : -1;
      const key = (r: ReturnType<typeof row>) => (q.sort.field === 'number' ? r.number : q.sort.field === 'product' ? r.productName : q.sort.field === 'status' ? r.status : r.createdAt);
      rows.sort((a, b) => {
        const x = key(a);
        const y = key(b);
        return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'fr'));
      });
      return { rows: rows.slice(q.offset, q.offset + q.limit), total: rows.length, groups, totals: null };
    }),
    fixture(runsGet, (q) => structuredClone(runs.get(q.runId)?.run ?? null)),
    fixture(runsOpen, () =>
      [...runs.values()]
        .filter((d) => d.run.status === 'open')
        .map((d) => ({
          runId: d.run.id,
          number: d.run.number,
          year: d.run.year,
          productId: d.run.productId,
          quantity: d.run.quantity,
          projectId: d.run.projectId,
          createdAt: d.run.createdAt,
          steps: products
            .get(d.run.productId)!
            .steps.filter((s) => s.active)
            .map((s) => ({ stepId: s.id, position: s.position, running: d.running[s.id] ?? [] })),
        })),
    ),
    {
      op: runsCreate,
      answer: (raw) => {
        const i = raw as OpInput<typeof runsCreate>;
        const p = products.get(i.productId);
        if (!p || !p.active) return fail(404, 'not_found');
        if (i.quantity <= 0) return fail(400, 'invalid_event');
        if (i.projectId) {
          const pr = projects.get(i.projectId);
          if (!pr) return fail(404, 'not_found');
          if (pr.status === 'closed' || pr.status === 'cancelled') return fail(409, 'project_closed');
        }
        const store = i.locationId ? INV_LOCATIONS.find((l) => l.id === i.locationId) : null;
        if (i.locationId && (!store || store.kind === 'damaged' || !store.active)) return fail(400, 'invalid_movement');
        const n = nextRun++;
        const r = base(n, p.id, 'open', {
          quantity: i.quantity.toFixed(3),
          projectId: i.projectId ?? null,
          projectName: i.projectId ? (projects.get(i.projectId)?.name ?? null) : null,
          createdAt: '2026-11-18T09:00:00Z',
          locationId: store?.id ?? null,
          locationName: store?.name ?? null,
        });
        runs.set(r.id, { run: r, running: {} });
        return data({ id: r.id });
      },
    },
    {
      op: runsClose,
      answer: (raw) => {
        const i = raw as OpInput<typeof runsClose>;
        const d = runs.get(i.runId);
        if (!d) return fail(404, 'not_found');
        const pending = d.run.usages.some((u) => u.status === 'proposed' || u.status === 'needs_check');
        const busy = Object.values(d.running).some((x) => x.length > 0);
        if (d.run.status !== 'open' || pending || busy) return fail(409, 'run_not_closable');
        if (i.outputQty != null && i.outputQty <= 0) return fail(400, 'invalid_quantity');
        const item = products.get(d.run.productId)!.stockItem;
        if (item?.tracksBatches && !i.outputBatchId && !i.outputBatchNumber) return fail(400, 'batch_required');
        if (i.outputBatchNumber === 'LOT-A' && i.outputExpiryDate && i.outputExpiryDate !== '2027-01-31') return fail(409, 'batch_expiry_conflict');
        const goes = item !== null;
        // G11 (0931): nothing recorded against the run (no confirmed line, no minutes) and no typed cost -> refused
        const recorded = d.run.usages.some((u) => u.status === 'confirmed') || d.run.minutes > 0;
        if (i.declaredCostCentimes != null && !goes) return fail(400, 'invalid_event');
        if (goes && !recorded && i.declaredCostCentimes == null) return fail(409, 'run_no_cost');
        d.run.status = 'closed';
        d.run.closedAt = '2026-11-18T17:00:00Z';
        d.run.costDeclared = i.declaredCostCentimes != null;
        d.run.outputQty = goes ? (i.outputQty ?? Number(d.run.quantity)).toFixed(3) : null;
        d.run.outputValueCentimes = goes ? value(i.declaredCostCentimes ?? 15000) : null;
        return data({ ok: true });
      },
    },
    {
      op: runsCancel,
      answer: (raw) => {
        const i = raw as OpInput<typeof runsCancel>;
        const d = runs.get(i.runId);
        if (!d) return fail(404, 'not_found');
        if (d.run.status !== 'open') return fail(409, 'invalid_transition');
        if (d.run.usages.some((u) => u.status === 'confirmed')) return fail(409, 'run_has_usage');
        if (Object.values(d.running).some((x) => x.length > 0)) return fail(409, 'run_not_closable');
        for (const u of d.run.usages) if (u.status === 'proposed' || u.status === 'needs_check') Object.assign(u, { status: 'rejected', checkReason: null });
        d.run.status = 'cancelled';
        d.run.cancelReason = i.reason.trim();
        refreshCheck(d);
        return data({ ok: true });
      },
    },
    {
      op: runsSetAbnormal,
      answer: (raw) => {
        const i = raw as OpInput<typeof runsSetAbnormal>;
        const d = runs.get(i.runId);
        if (!d) return fail(404, 'not_found');
        d.run.isAbnormal = i.abnormal;
        d.run.abnormalReason = i.abnormal ? (i.reason ?? null) : null;
        return data({ ok: true });
      },
    },
    fixture(usagesToConfirm, () =>
      [...runs.values()].flatMap((d) =>
        d.run.usages
          .filter((u) => u.status === 'proposed' || u.status === 'needs_check')
          .map((u) => {
            // the names the server joins (0102): the item's code / name / base unit, the place
            const it = INV_ITEMS.find((x) => x.id === u.itemId);
            return {
              id: u.id,
              runId: d.run.id,
              itemId: u.itemId,
              locationId: u.locationId,
              direction: u.direction,
              proposedQtyBase: u.proposedQtyBase,
              source: u.source,
              status: u.status as 'proposed' | 'needs_check',
              checkReason: u.checkReason,
              photoPath: null,
              employeeId: u.employeeId,
              createdAt: u.createdAt,
              runNumber: d.run.number,
              runYear: d.run.year,
              itemCode: it?.code ?? u.itemId.slice(0, 8),
              itemName: it?.name ?? products.get(d.run.productId)?.name ?? 'Article',
              unitCode: INV_UNITS.find((x) => it && x.id === invUnitId(it.unit))?.code ?? 'Unité',
              locationName: INV_LOCATIONS.find((x) => x.id === u.locationId)?.name ?? 'Stock',
              batchId: u.batchId,
            };
          }),
      ),
    ),
    {
      op: usagesConfirm,
      answer: (raw) => {
        const i = raw as OpInput<typeof usagesConfirm>;
        const f = findUsage(i.usageId);
        if (!f) return fail(404, 'not_found');
        if (f.u.status === 'confirmed' || f.u.status === 'rejected') return fail(409, 'already_decided');
        if (i.qtyBase != null && i.qtyBase <= 0) return fail(400, 'invalid_quantity');
        if (i.batchId && !FAB_LOTS.some((l) => l.batchId === i.batchId)) return fail(404, 'not_found');
        // absent = the lot on the line; null = automatic (cleared)
        if (i.batchId === null) f.u.batchId = null;
        if (f.u.checkReason === 'batch_required' && !i.batchId) return data({ status: 'needs_check' });
        if (f.d.run.status !== 'open') {
          f.u.status = 'needs_check';
          f.u.checkReason = 'run_closed';
          return data({ status: 'needs_check' });
        }
        f.u.status = 'confirmed';
        f.u.qtyBase = (i.qtyBase ?? Number(f.u.proposedQtyBase)).toFixed(3);
        f.u.checkReason = null;
        f.u.decidedAt = '2026-11-18T10:00:00Z';
        f.u.stockMovementId = id('8077', 50);
        if (i.batchId) f.u.batchId = i.batchId;
        refreshCheck(f.d);
        return data({ status: 'confirmed' });
      },
    },
    fixture(usagesLots, () => FAB_LOTS.map((l) => ({ ...l }))),
    {
      op: usagesAdd,
      answer: (raw) => {
        const i = raw as OpInput<typeof usagesAdd>;
        const d = runs.get(i.runId);
        const it = INV_ITEMS.find((x) => x.id === i.itemId);
        if (!d || !it || !FAB_WORKERS.some((w) => w.id === i.employeeId)) return fail(404, 'not_found');
        if (d.run.status !== 'open') return fail(409, 'run_closed');
        if (!(i.qty > 0)) return fail(400, 'invalid_quantity');
        const seen = d.run.usages.find((u) => u.id === i.clientEventId);
        if (seen) return data({ id: seen.id, status: seen.status });
        // the demo stock: a line over 100 waits for a check (short stock)
        const short = i.qty > 100;
        const u = usage(0, INV_ITEMS.indexOf(it) + 1, {
          id: i.clientEventId,
          status: short ? 'needs_check' : 'confirmed',
          checkReason: short ? 'insufficient_stock' : null,
          direction: i.direction,
          proposedQtyBase: i.qty.toFixed(3),
          qtyBase: short ? null : i.qty.toFixed(3),
          employeeId: i.employeeId,
          locationId: i.locationId ?? d.run.locationId ?? locId(1),
          batchId: i.batchId ?? null,
          stockMovementId: short ? null : id('8077', 60),
          decidedAt: short ? null : '2026-11-18T10:00:00Z',
        });
        d.run.usages.push(u);
        refreshCheck(d);
        return data({ id: u.id, status: u.status });
      },
    },
    {
      op: usagesReject,
      answer: (raw) => {
        const i = raw as OpInput<typeof usagesReject>;
        const f = findUsage(i.usageId);
        if (!f) return fail(404, 'not_found');
        if (f.u.status === 'confirmed' || f.u.status === 'rejected') return fail(409, 'already_decided');
        f.u.status = 'rejected';
        f.u.checkReason = null;
        refreshCheck(f.d);
        return data({ ok: true });
      },
    },
    {
      op: usagesReverse,
      answer: (raw) => {
        const i = raw as OpInput<typeof usagesReverse>;
        const f = findUsage(i.usageId);
        if (!f) return fail(404, 'not_found');
        if (f.u.status !== 'confirmed' || !f.u.stockMovementId) return fail(409, 'already_decided');
        // the reversal is a new ledger row; the line no longer counts (shown as rejected here)
        f.u.status = 'rejected';
        f.u.stockMovementId = null;
        return data({ ok: true });
      },
    },
    fixture(productsList, () =>
      [...products.values()]
        .map((p) => ({ id: p.id, name: p.name, photoPath: p.photoPath, active: p.active, stockItemId: p.stockItem?.id ?? null, steps: p.steps.map((s) => ({ ...s })) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'fr')),
    ),
    fixture(productsGet, (q) => structuredClone(products.get(q.productId) ?? null)),
    {
      op: productsSave,
      answer: (raw) => {
        const i = raw as OpInput<typeof productsSave>;
        if (!i.id) {
          // W2-E (FAB-03): a new manufactured product needs its name and picture
          if (!i.name || !i.photoPath) return fail(400, 'invalid_event');
          const np: Product = { id: prodId(10 + products.size), name: i.name, photoPath: i.photoPath, active: true, stockItem: null, runs: { open: 0, closed: 0, cancelled: 0 }, steps: [] };
          products.set(np.id, np);
          return data({ id: np.id });
        }
        const p = products.get(i.id);
        if (!p) return fail(400, 'invalid_event');
        if (i.name !== undefined) p.name = i.name;
        if (i.active !== undefined) p.active = i.active;
        if (i.stockItemId !== undefined) {
          const it = i.stockItemId ? INV_ITEMS.find((x) => x.id === i.stockItemId) : null;
          p.stockItem = it ? { id: it.id, code: it.code, name: it.name, tracksBatches: it.batches } : null;
        }
        return data({ id: p.id });
      },
    },
    {
      op: productsSaveSteps,
      answer: (raw) => {
        const i = raw as OpInput<typeof productsSaveSteps>;
        const p = products.get(i.productId);
        if (!p) return fail(404, 'not_found');
        let next = 100 + p.steps.length;
        const kept: Product['steps'] = [];
        for (const [pos, s] of i.steps.entries()) {
          if (s.id) {
            const old = p.steps.find((x) => x.id === s.id);
            if (!old) return fail(404, 'not_found');
            kept.push({ ...old, position: pos + 1, name: s.name ?? old.name, active: true });
          } else {
            if (!s.photoPath || !s.name) return fail(400, 'invalid_event');
            kept.push({ id: stepId(next++), position: pos + 1, name: s.name, photoPath: s.photoPath, active: true });
          }
        }
        const left = p.steps.filter((s) => !kept.some((k) => k.id === s.id)).map((s, j) => ({ ...s, active: false, position: kept.length + j + 1 }));
        p.steps = [...kept, ...left];
        return data({ stepIds: kept.map((s) => s.id) });
      },
    },
    fixture(employeesFaces, opts.noSelfEmployee ? FAB_WORKERS.map((w) => ({ ...w, isSelf: false })) : FAB_WORKERS),
    fixture(projectsList, (raw) => {
      const q = raw as ListIn;
      let rows = [...projects.values()].filter((p) => !q.filters.includes('open') || p.status === 'draft' || p.status === 'accepted');
      if (q.search) rows = rows.filter((p) => p.name.toLowerCase().includes(q.search!.text.toLowerCase()));
      const strip = ({ description: _d, taskLabel: _t, cancelReason: _c, salePriceCentimes: _s, saleVatCentimes: _v, taskCount: _tc, quoteCount: _q, orderCount: _o, invoiceCount: _i, documentCount: _dc, runCount: _rc, canManage: _m, canClose: _cl, canManageTasks: _mt, canSeeCosts: _sc, ...r }: Project) => r;
      return { rows: rows.slice(q.offset, q.offset + q.limit).map(strip), total: rows.length, groups: [], totals: null };
    }),
    fixture(projectsGet, (q) => structuredClone(projects.get(q.projectId) ?? null)),
    ...inventaireServer(opts.inventaire).entries,
  ];
  return { entries, runs, products, projects };
}

/** A shared fixture list plus the Fabrication answers for the ops it does not answer yet (replica gates). */
export function withFabrication(existing: FixtureEntry[], opts?: FabricationOptions): FixtureEntry[] {
  return [...existing, ...onlyMissing(fabricationServer(opts).entries, existing)];
}
