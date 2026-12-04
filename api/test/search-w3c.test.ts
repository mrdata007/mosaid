// W3-C (Grossiste Atlas swarm, 0721) through the API:
//   GA-05 accents and case ignored on stock.items, customers.list, suppliers.list and the product picker
//         ("Tige filetee" = "Tige filetée", "Etablissements" = "Établissements"); Arabic kept as typed
//   GA-06 search field 'all' (the default of Enter): products by name, internal reference or barcode;
//         customers / suppliers by name, phone (written any way), ICE or city; the other fields still work
//   GA-04 items.pick: a few ACTIVE items with their packaging (the items.packaging answer), limit kept,
//         exact code first (a barcode is the scan's), other company never seen; items.names: one call
//         for the names of saved lines (archived items too)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role, isShop = false) => {
  const k = `${c.co.companyId}.${role}.${isShop}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop });
  return k;
};
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

const list = { filters: [], groupBy: null, offset: 0, limit: 80, groupKey: null };
type Page = { rows: { id: string; name: string }[]; total: number };
const ids: Record<string, string> = {};

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste Atlas Recherche');
  B = await seedInvoicing(t, 'Voisin Recherche');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  const owner = tok(L, 'owner');
  const item = async (key: string, code: string, name: string, extra: object = {}) => {
    ids[key] = (await data<{ id: string }>('items.save', owner, { code, name, baseUnitId: L.cat.piece, ...extra })).id;
  };
  await item('tige', 'TEST-0001', 'Tige filetée M8 — 1 m');
  await item('tige10', 'TEST-0002', 'Tige filetée M10 — 1 m');
  await item('vis', 'TEST-0799', 'Vis laiton 8 × 60 mm — boîte de 200', {
    packagings: [{ unitId: L.cat.box, factorToBase: 200, label: 'Boîte de 200', forSale: true }],
    barcodes: [{ code: '6111234567890' }],
  });
  await item('arabic', 'TEST-0900', 'مسمار ملولب');
  await item('old', 'TEST-0500', 'Tige filetée ancienne', { active: false });
  // the neighbour's item of the same name is never seen
  await data('items.save', tok(B, 'owner'), { code: 'TEST-0001', name: 'Tige filetée voisine', baseUnitId: B.cat.piece });

  const customer = async (key: string, name: string, legal: object) => {
    ids[key] = (await data<{ id: string }>('customers.create', owner, { name, legal })).id;
  };
  await customer('etab', 'Établissements Atlas', { city: 'Fès', phone: '+212600000088', ice: '000000000000088' });
  await customer('quinc', 'Quincaillerie du Nord', { city: 'Casablanca', phone: '0522 11 22 33', ice: '000000000000099' });
  ids.sup = (await data<{ id: string }>('suppliers.create', owner, { name: 'Établissements Méknès Métal', legal: { city: 'Meknès', phone: '06 61 00 00 01', ice: '000000000000077' } })).id;

});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const stock = (field: string, text: string) =>
  data<Page>('stock.items', tok(L, 'owner'), { ...list, filters: ['active'], search: { field, text }, sort: { field: 'code', dir: 'asc' } });
const customers = (field: string, text: string) =>
  data<Page>('customers.list', tok(L, 'owner'), { ...list, search: { field, text }, sort: { field: 'name', dir: 'asc' } });
const suppliers = (field: string, text: string) =>
  data<Page>('suppliers.list', tok(L, 'owner'), { ...list, search: { field, text }, sort: { field: 'name', dir: 'asc' } });
const names = (p: Page) => p.rows.map((r) => r.name);

describe('GA-05 accents and case ignored', () => {
  it('stock.items: "Tige filetee" finds the products written "Tige filetée", by name and by all', async () => {
    expect(names(await stock('name', 'Tige filetee'))).toEqual(['Tige filetée M8 — 1 m', 'Tige filetée M10 — 1 m']);
    expect(names(await stock('all', 'TIGE FILETEE'))).toEqual(['Tige filetée M8 — 1 m', 'Tige filetée M10 — 1 m']);
    expect(names(await stock('name', 'boite'))).toEqual(['Vis laiton 8 × 60 mm — boîte de 200']);
  });

  it('customers.list / suppliers.list: "Etablissements" finds "Établissements", city "Fes" finds "Fès"', async () => {
    expect(names(await customers('name', 'Etablissements'))).toEqual(['Établissements Atlas']);
    expect(names(await customers('city', 'fes'))).toEqual(['Établissements Atlas']);
    // 'name' = the text as one piece; 'all' = every word, in any order
    expect(names(await suppliers('name', 'meknes etablissements'))).toEqual([]);
    expect(names(await suppliers('all', 'meknes etablissements'))).toEqual(['Établissements Méknès Métal']);
    expect(names(await suppliers('city', 'Meknes'))).toEqual(['Établissements Méknès Métal']);
  });

  it('Arabic is matched as typed', async () => {
    expect(names(await stock('all', 'ملولب'))).toEqual(['مسمار ملولب']);
  });
});

describe('GA-06 default search (all)', () => {
  it('products: internal reference and barcode, with the name', async () => {
    expect(names(await stock('all', 'TEST-0799'))).toEqual(['Vis laiton 8 × 60 mm — boîte de 200']);
    expect(names(await stock('all', 'test-0799'))).toEqual(['Vis laiton 8 × 60 mm — boîte de 200']);
    expect(names(await stock('all', '6111234567890'))).toEqual(['Vis laiton 8 × 60 mm — boîte de 200']);
    expect(names(await stock('all', 'vis 0799'))).toEqual(['Vis laiton 8 × 60 mm — boîte de 200']);
    // the field choice still works: 'code' alone, 'name' alone
    expect(names(await stock('code', 'TEST-0799'))).toEqual(['Vis laiton 8 × 60 mm — boîte de 200']);
    expect((await stock('name', 'TEST-0799')).total).toBe(0);
  });

  it('customers: phone written any way, ICE, city, name', async () => {
    expect(names(await customers('all', '+212600000088'))).toEqual(['Établissements Atlas']);
    expect(names(await customers('all', '0600000088'))).toEqual(['Établissements Atlas']);
    expect(names(await customers('all', '0522112233'))).toEqual(['Quincaillerie du Nord']);
    expect(names(await customers('all', '000000000000088'))).toEqual(['Établissements Atlas']);
    expect(names(await customers('all', 'Casablanca'))).toContain('Quincaillerie du Nord');
    expect(names(await customers('all', 'Casablanca'))).not.toContain('Établissements Atlas');
    expect(names(await customers('all', 'quincaillerie'))).toEqual(['Quincaillerie du Nord']);
    expect(names(await customers('phone', '06 00 00 00 88'))).toEqual(['Établissements Atlas']);
    expect(names(await customers('ice', '000000000000099'))).toEqual(['Quincaillerie du Nord']);
    // a short number is not a phone search (no list of every number holding "88")
    expect((await customers('all', '88')).total).toBe(1);
  });

  it('suppliers: phone and ICE', async () => {
    expect(names(await suppliers('all', '+212661000001'))).toEqual(['Établissements Méknès Métal']);
    expect(names(await suppliers('all', '000000000000077'))).toEqual(['Établissements Méknès Métal']);
  });
});

type Pick = { id: string; code: string; name: string; baseUnitId: string; packaging: { itemId: string; packagings: { unitId: string; label: string | null }[]; barcodes: { code: string }[] } };

describe('GA-04 items.pick and items.names', () => {
  it('active items only, accents ignored, never the neighbour, each with its packaging (same as items.packaging)', async () => {
    const hits = await data<Pick[]>('items.pick', tok(L, 'owner'), { text: 'tige filetee' });
    // both names start with the text: then by name ("m10" before "m8")
    expect(hits.map((h) => h.code)).toEqual(['TEST-0002', 'TEST-0001']);
    const vis = (await data<Pick[]>('items.pick', tok(L, 'owner'), { text: 'TEST-0799' }))[0]!;
    expect(vis.id).toBe(ids.vis);
    expect(vis.packaging).toEqual(await data('items.packaging', tok(L, 'owner'), { itemId: ids.vis }));
    expect(vis.packaging.packagings.map((p) => p.label)).toEqual(['Boîte de 200']);
  });

  it('exact code first, a barcode is for the scan (not a pick hit), empty text = the first items by name; the limit is kept', async () => {
    expect(await data<Pick[]>('items.pick', tok(L, 'owner'), { text: '6111234567890' })).toEqual([]);
    const first = await data<Pick[]>('items.pick', tok(L, 'owner'), { text: 'TEST-000' });
    expect(first.map((h) => h.code).sort()).toEqual(['TEST-0001', 'TEST-0002']);
    const exact = await data<Pick[]>('items.pick', tok(L, 'owner'), { text: 'test-0002' });
    expect(exact[0]!.code).toBe('TEST-0002');
    const two = await data<Pick[]>('items.pick', tok(L, 'owner'), { text: '', limit: 2 });
    expect(two).toHaveLength(2);
    const all = await data<Pick[]>('items.pick', tok(L, 'owner'), {});
    expect(all.some((h) => h.id === ids.old)).toBe(false);
    expect(all.length).toBeGreaterThanOrEqual(4);
  });

  it('limit above 50 refused; the shop phone may read it (as items.list)', async () => {
    expect((await call('items.pick', tok(L, 'owner'), { text: '', limit: 51 })).status).toBe(400);
    expect((await call('items.pick', tok(L, 'worker', true), { text: 'tige' })).status).toBe(200);
  });

  it('items.names: one call for several ids, archived kept, unknown and neighbour ids left out', async () => {
    const neighbour = (await data<Pick[]>('items.pick', tok(B, 'owner'), { text: 'voisine' }))[0]!.id;
    const got = await data<{ id: string; code: string; name: string }[]>('items.names', tok(L, 'owner'), {
      ids: [ids.vis, ids.old, neighbour, '00000000-0000-4000-8000-000000000000'],
    });
    expect(got).toEqual([
      { id: ids.old, code: 'TEST-0500', name: 'Tige filetée ancienne' },
      { id: ids.vis, code: 'TEST-0799', name: 'Vis laiton 8 × 60 mm — boîte de 200' },
    ]);
  });
});
