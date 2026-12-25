// BUG-9: the opening-stock dry run once stock exists. readOpenings used to page through stock.moves
// (80 rows a page, each page rebuilding the whole filtered ledger) once per 100-line chunk, so a dry run
// grew with the square of the ledger. It now reads stock.openings once per lookups call (one grouped
// query). Invented company, articles and values only.
//   - 400 articles x 2 depots: dry run on an empty ledger, run, 1,200 more receipts, dry run again ->
//     every line already imported, in under max(3 x the empty dry run, 10 s)
//   - stock.openings = what the stock.moves paging gave (same pairs, summed quantity, first id), a pair
//     with two openings included
//   - stock.view_movements required (forbidden_role without it); another company sees none; a site
//     chief does not see the store of a site he is not on (the site-store wall, RLS)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, type SeededCatalog } from '../../db/src/seed.js';
import { csvFile, setPermission, startHarness, type Harness } from './fixtures/imports-harness.js';

let h: Harness;
let cat: SeededCatalog;
const N = 400;
const HEADER = ['Code article', 'Dépôt', 'Quantité', 'Coût unitaire', 'Valeur totale'];
const MAPPING = { location: 1, item: 0, qty: 2, unitCost: 3, totalValue: 4 };
const code = (i: number) => `PERF-${String(i).padStart(4, '0')}`;
const lines = (): (string | number)[][] => {
  const out: (string | number)[][] = [];
  for (let i = 1; i <= N; i++) out.push([code(i), 'Dépôt', '5', '2,00', ''], [code(i), 'Camion', '3', '1,50', '']);
  return out;
};
type Opening = { itemId: string; locationId: string; id: string; qtyBase: string };

async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await h.op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
/** The old readOpenings, through stock.moves pages (articles whose code holds `text`): pair -> first id, summed quantity. */
async function openingsByPaging(token: string, text: string): Promise<Map<string, { id: string; qty: number }>> {
  const out = new Map<string, { id: string; qty: number }>();
  for (let page = 0; ; page++) {
    const r = await data<{ rows: { id: string; type: string; itemId: string; locationId: string | null; qtyBase: string }[]; total: number }>('stock.moves', token, {
      filters: ['receipts', 'incoming'],
      search: { field: 'item', text },
      offset: page * 80,
      limit: 80,
    });
    for (const m of r.rows) {
      if (m.type !== 'opening' || m.locationId === null) continue;
      const k = `${m.itemId}|${m.locationId}`;
      const seen = out.get(k);
      out.set(k, seen ? { id: seen.id, qty: seen.qty + Number(m.qtyBase) } : { id: m.id, qty: Number(m.qtyBase) });
    }
    if ((page + 1) * 80 >= r.total || r.rows.length < 80) return out;
  }
}
const asMap = (rows: Opening[]) => new Map(rows.map((r) => [`${r.itemId}|${r.locationId}`, { id: r.id, qty: Number(r.qtyBase) }]));

async function dryRun(token: string): Promise<{ ms: number; counts: Record<string, number>; jobId: string; hash: string }> {
  const jobId = randomUUID();
  const up = await h.upload(token, jobId, csvFile(HEADER, lines()), 'stock_opening');
  expect(up.status, JSON.stringify(up.body)).toBe(200);
  const hash = await h.mapJob(token, jobId, MAPPING);
  const t0 = performance.now();
  const r = await h.checkAll(token, jobId);
  return { ms: Math.round(performance.now() - t0), counts: r.counts as Record<string, number>, jobId, hash };
}

beforeAll(async () => {
  h = await startHarness(['Perf Stock A', 'Perf Stock B']);
  cat = await seedCatalog(h.t, h.A.companyId);
  await seedCatalog(h.t, h.B.companyId);
  await h.t.asAdmin((q) =>
    q(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id)
       SELECT $1, 'PERF-' || lpad(g::text, 4, '0'), 'Article perf ' || g, 'test/p.jpg', $2 FROM generate_series(1, $3::int) g`,
      [h.A.companyId, cat.piece, N],
    ),
  );
}, 240_000);
afterAll(async () => {
  await h.close();
});

describe('BUG-9: opening-stock dry run once stock exists', () => {
  let empty = 0;

  it(`${N} articles x 2 depots: dry run on an empty ledger, then the run`, async () => {
    const owner = h.tok(h.A, 'owner');
    const d = await dryRun(owner);
    empty = d.ms;
    expect(d.counts).toEqual({ ok: 2 * N });
    const t0 = performance.now();
    expect((await h.runAll(owner, d.jobId, d.hash)).counts).toEqual({ created: 2 * N });
    console.log(`[BUG-9] dry run, empty ledger: ${empty} ms; run: ${Math.round(performance.now() - t0)} ms`);
  }, 600_000);

  it('1,200 more receipts, dry run again: every line already imported, in under max(3 x empty, 10 s)', async () => {
    const owner = h.tok(h.A, 'owner');
    await h.t.asUser({ userId: h.A.userIds.owner, companyId: h.A.companyId }, (q) =>
      q(
        `SELECT app.post_stock_movement_once(NULL, i.id, CASE WHEN g < 3 THEN $2::uuid ELSE $3::uuid END, NULL, 'receipt', 1, 100, 'test', NULL)
           FROM items i, generate_series(1, 3) g
          WHERE i.company_id = $1 AND i.code LIKE 'PERF-%'
          ORDER BY i.code, g`,
        [h.A.companyId, cat.warehouse, cat.vehicle],
      ),
    );
    expect(await h.count(`SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1`, [h.A.companyId])).toBeGreaterThanOrEqual(2 * N + 3 * N);
    const d = await dryRun(owner);
    console.log(`[BUG-9] dry run, ${2 * N} openings + ${3 * N} receipts: ${d.ms} ms (empty: ${empty} ms)`);
    expect(d.counts).toEqual({ warning: 2 * N });
    const codes = new Set<string | null>();
    for (let offset = 0; offset < 2 * N; offset += 200) {
      const r = await data<{ rows: { code: string | null }[] }>('imports.rows', owner, { jobId: d.jobId, offset, limit: 200 });
      for (const row of r.rows) codes.add(row.code);
    }
    expect([...codes]).toEqual(['already_imported']);
    expect(d.ms).toBeLessThan(Math.max(3 * empty, 10_000));
  }, 600_000);

  it('stock.openings = the stock.moves paging (pairs, summed quantity, first id), a pair with two openings included', async () => {
    const owner = h.tok(h.A, 'owner');
    const item = (await h.t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM items WHERE company_id = $1 AND code = 'PERF-0001'`, [h.A.companyId])))[0]!.id;
    const second = await data<{ id: string }>('stock.post', owner, { itemId: item, locationId: cat.warehouse, type: 'opening', qtyBase: 2, totalValueCentimes: 400 });
    const rows = await data<Opening[]>('stock.openings', owner);
    expect(rows).toHaveLength(2 * N);
    // the paging on PERF-000x only (the whole ledger takes minutes that way: the bug itself)
    const ids = new Set((await h.t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM items WHERE company_id = $1 AND code LIKE 'PERF-000%'`, [h.A.companyId]))).map((r) => r.id));
    const paged = await openingsByPaging(owner, 'PERF-000');
    expect(paged.size).toBe(2 * 9);
    expect(asMap(rows.filter((r) => ids.has(r.itemId)))).toEqual(paged);
    expect(rows.find((r) => r.itemId === item && r.locationId === cat.warehouse)).toEqual({ itemId: item, locationId: cat.warehouse, id: second.id, qtyBase: '7.000' });
  }, 600_000);

  it('stock.view_movements required; another company sees none; a chief does not see the store of a site he is not on', async () => {
    const owner = h.tok(h.A, 'owner');
    expect(await h.op('stock.openings', h.tok(h.A, 'worker'))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data<Opening[]>('stock.openings', h.tok(h.B, 'owner'))).toEqual([]);
    const store = async (name: string) => {
      const projectId = (await data<{ id: string }>('chantiers.create', owner, { clientEventId: randomUUID(), name, siteMode: 'suivi', lots: [] })).id;
      return { projectId, store: (await data<{ siteLocationId: string }>('chantiers.get', owner, { projectId })).siteLocationId };
    };
    const a = await store('Villa Perf');
    const b = await store('Riad Perf');
    const item = (await h.t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM items WHERE company_id = $1 AND code = 'PERF-0002'`, [h.A.companyId])))[0]!.id;
    for (const s of [a, b]) await data('stock.post', owner, { itemId: item, locationId: s.store, type: 'opening', qtyBase: 4, totalValueCentimes: 400 });
    await data('chantiers.set_members', owner, { projectId: a.projectId, members: [{ userId: h.A.userIds.chef_chantier, role: 'chef' }] });
    await setPermission(h, h.A, 'chef_chantier', 'stock.view_movements', true);
    const chief = (await data<Opening[]>('stock.openings', h.tok(h.A, 'chef_chantier'))).map((r) => r.locationId);
    expect([chief.includes(a.store), chief.includes(b.store)]).toEqual([true, false]);
    const all = (await data<Opening[]>('stock.openings', owner)).map((r) => r.locationId);
    expect([all.includes(a.store), all.includes(b.store)]).toEqual([true, true]);
  }, 600_000);
});
