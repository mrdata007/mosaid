// W3-C review (PR #71): search at a real company's size. A live company holds 13 056 products; here 13 056 items
// (with barcodes) and 3 000 customers are seeded, then the four searches the screens make are timed through the
// API (executor, RLS, the registry's SQL): items.pick, stock.items 'all', customers.list 'all', and the old
// items.list for comparison. The median of 5 calls is printed ([search-volume]) and bounded loosely (the CI runner
// is slow and PGlite is WASM: the 500 ms bound catches a fall back to folding every row per call, ~0.5-1 s here
// measure). PGlite here; on Postgres 16 set TEST_DATABASE_URL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

const ITEMS = 13_056;
const CUSTOMERS = 3_000;
let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${L.co.companyId}.${role}`;
  contexts.set(k, { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false });
  return k;
};
async function timed(name: string, payload: object): Promise<{ ms: number; rows: number }> {
  const runs: number[] = [];
  let rows = 0;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(tok('owner')), payload });
    runs.push(performance.now() - t0);
    expect(res.statusCode, res.body).toBe(200);
    const d = (res.json() as { data: unknown }).data;
    rows = Array.isArray(d) ? d.length : (d as { total: number }).total;
  }
  return { ms: runs.sort((a, b) => a - b)[2]!, rows };
}
const list = { filters: ['active'], groupBy: null, offset: 0, limit: 80, groupKey: null };

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste 13 000');
  await t.asAdmin(async (q) => {
    await q(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id)
       SELECT $1, 'TEST-' || lpad(g::text, 5, '0'),
              (ARRAY['Tige filetée', 'Vis laiton', 'Écrou hexagonal', 'Rondelle plate', 'Boulon acier zingué'])[1 + g % 5]
                || ' M' || (4 + g % 30) || ' × ' || (10 + g % 90) || ' mm — boîte de ' || (50 * (1 + g % 4)),
              'placeholder:web', $2
         FROM generate_series(1, ${ITEMS}) g`,
      [L.co.companyId, L.cat.piece],
    );
    await q(
      `INSERT INTO item_barcodes (company_id, item_id, code, created_by)
       SELECT i.company_id, i.id, '611' || lpad(substr(i.code, 6), 10, '0'), $2 FROM items i WHERE i.company_id = $1 AND i.code LIKE 'TEST-%'`,
      [L.co.companyId, L.co.userIds.owner],
    );
    await q(
      `INSERT INTO customers (company_id, name, photo_path, created_by, city, phone, ice)
       SELECT $1, (ARRAY['Établissements', 'Quincaillerie', 'Société', 'Comptoir'])[1 + g % 4] || ' Atlas ' || g, 'placeholder:web', $2,
              (ARRAY['Casablanca', 'Fès', 'Meknès', 'Marrakech', 'Agadir', 'Tanger', 'Rabat', 'Oujda'])[1 + g % 8],
              '+2126' || lpad(g::text, 8, '0'), '9' || lpad(g::text, 14, '0')
         FROM generate_series(1, ${CUSTOMERS}) g`,
      [L.co.companyId, L.co.userIds.owner],
    );
    await q('ANALYZE items');
    await q('ANALYZE customers');
    await q('ANALYZE item_barcodes');
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe(`search at volume: ${ITEMS} items, ${CUSTOMERS} customers`, () => {
  it('times the picker and the list searches (median of 5)', async () => {
    const out: Record<string, { ms: number; rows: number }> = {
      'items.pick "" (picker opened)': await timed('items.pick', { text: '' }),
      'items.pick "tige filetee m9"': await timed('items.pick', { text: 'tige filetee m9' }),
      'items.pick "TEST-07999"': await timed('items.pick', { text: 'TEST-07999' }),
      'items.pick "ecrou"': await timed('items.pick', { text: 'ecrou' }),
      'stock.items no search': await timed('stock.items', { ...list, search: null, sort: { field: 'code', dir: 'asc' } }),
      'stock.items all "tige filetee"': await timed('stock.items', { ...list, search: { field: 'all', text: 'tige filetee' }, sort: { field: 'code', dir: 'asc' } }),
      'stock.items all barcode': await timed('stock.items', { ...list, search: { field: 'all', text: '6110000007999' }, sort: { field: 'code', dir: 'asc' } }),
      'customers.list no search': await timed('customers.list', { ...list, search: null, sort: { field: 'name', dir: 'asc' } }),
      'customers.list all "etablissements"': await timed('customers.list', { ...list, search: { field: 'all', text: 'etablissements' }, sort: { field: 'name', dir: 'asc' } }),
      'customers.list all phone': await timed('customers.list', { ...list, search: { field: 'all', text: '0600002999' }, sort: { field: 'name', dir: 'asc' } }),
      'items.list (old picker, whole catalogue)': await timed('items.list', {}),
    };
    console.info(`[search-volume] ${process.env.TEST_DATABASE_URL ? 'Postgres' : 'PGlite'}: ` + Object.entries(out).map(([k, v]) => `${k}: ${v.ms.toFixed(0)} ms (${v.rows})`).join('; '));
    expect(out['items.pick "TEST-07999"']!.rows).toBe(1);
    expect(out['stock.items all barcode']!.rows).toBe(1);
    expect(out['customers.list all phone']!.rows).toBe(1);
    expect(out['items.pick "tige filetee m9"']!.rows).toBe(20);
    for (const [k, v] of Object.entries(out)) if (k.includes('"') || k.includes('phone') || k.includes('barcode')) expect(v.ms, k).toBeLessThan(500);
  }, 300_000);
});
