// W3-D (GA-07 & GA-08) API tests:
//   1. deliveries.set_location on draft BL + deliveries.post from 2nd store (FEFO + BL returns)
//   2. stock.transfer_batch (20 lines, replay-safe, PIN step-up, transfers.list & transfers.get by doc id or line movement id)
//   3. stock.by_location (per-store breakdown respecting costs.view & stock_value.view permissions)
//   4. stock.reorder counts open confirmed POs (onOrderQtyBase, suggestedQtyBase = max(min - (usable + onOrder), 0))
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { catalog, copyBusinessRows, deleteBusinessRows, deletionTables, prepareCopy, withoutBusinessTriggers } from '../src/cli/company-copy-data.js';
import { copyTables } from '../src/cli/company-copy-policy.js';
import { newDataKey, wrapKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'> & { pin?: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  const { pin, ...rest } = c;
  return { ...rest, pinVerifiedAt: pin === false ? null : new Date() };
};

const tok = (c: InvoicingCo, role: Role, pin = true) => {
  const k = `${c.co.companyId}.${role}.${pin ? 'pin' : 'nopin'}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false, pin });
  return k;
};
const as = (c: InvoicingCo, role: Role): UserCtx => ({ userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId });
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

let customPhoneSeq = 700;
async function makeUserWithPerms(c: InvoicingCo, roleName: string, perms: string[]): Promise<string> {
  const roleId = (await t.asUser(as(c, 'owner'), (q) => q<{ id: string }>(`SELECT app.create_role($1)::text AS id`, [roleName])))[0]!.id;
  await t.asUser(as(c, 'owner'), (q) => q(`SELECT app.set_role_permissions($1, $2::text[])`, [roleId, perms]));
  const phone = `+212600000${++customPhoneSeq}`;
  const userId = (await t.asUser(as(c, 'owner'), (q) => q<{ id: string }>(`SELECT app.create_member($1, $2, $3, $4)::text AS id`, [roleName, phone, roleId, `file:${randomUUID()}`])))[0]!.id;
  const key = `${c.co.companyId}.custom.${roleName.replace(/\s+/g, '_')}`;
  contexts.set(key, { userId, companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false, pin: true });
  return key;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste API W3D A');
  B = await seedInvoicing(t, 'Grossiste API W3D B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('1. BL source store via API', () => {
  it('creates draft BL, changes source store with deliveries.set_location, posts from 2nd store, and returns to 2nd store', async () => {
    const owner = tok(L, 'owner');
    const store2 = (await data<{ id: string }>('locations.save', owner, { kind: 'warehouse', name: 'Dépôt Marrakech API', isDefault: false, active: true })).id;
    const item = (await sql<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'BL2-1', 'Écrou M8', 'test/e.jpg', $2) RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    ))[0]!.id;
    await t.asUser(as(L, 'owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 15, 15000, 'test', NULL)`, [item, store2]));

    // Create draft BL on default store (no stock there).
    const dn = (await data<{ id: string }>('deliveries.create', tok(L, 'ventes'), {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      lines: [{ itemId: item, qty: 5 }],
    })).id;
    expect((await op('deliveries.post', tok(L, 'office'), { deliveryNoteId: dn })).body.code).toBe('insufficient_stock');

    // Switch draft BL to store2, then post -> succeeds!
    await data('deliveries.set_location', tok(L, 'ventes'), { deliveryNoteId: dn, locationId: store2 });
    const draft = await data<{ locationId: string; lines: { id: string }[] }>('deliveries.get', tok(L, 'ventes'), { deliveryNoteId: dn });
    expect(draft.locationId).toBe(store2);

    const posted = await data<{ number: number }>('deliveries.post', tok(L, 'office'), { deliveryNoteId: dn });
    expect(posted.number).toBeGreaterThan(0);

    // Changing store after posting is refused (409 already_decided).
    expect(await op('deliveries.set_location', tok(L, 'ventes'), { deliveryNoteId: dn, locationId: L.cat.warehouse })).toMatchObject({
      status: 409,
      body: { code: 'already_decided' },
    });

    // Delivery return defaults to store2 and restores stock there.
    const br = (await data<{ id: string }>('delivery_returns.create', tok(L, 'ventes'), {
      clientEventId: randomUUID(),
      deliveryNoteId: dn,
      reason: 'erreur',
      lines: [{ deliveryNoteLineId: draft.lines[0]!.id, qty: 2, returnTo: 'stock' }],
    })).id;
    await data('delivery_returns.post', tok(L, 'office'), { clientEventId: randomUUID(), deliveryReturnId: br });
    const byLoc = await data<{ locationId: string; qtyBase: string }[]>('stock.by_location', owner, { itemIds: [item] });
    expect(byLoc).toEqual([expect.objectContaining({ locationId: store2, qtyBase: '12.000' })]);
  });
});

describe('2. Multi-line internal transfers via API', () => {
  it('posts a 20-line transfer (PIN required, replay-safe), lists it as 1 doc, gets all 20 lines by doc id or movement id', async () => {
    const owner = tok(L, 'owner');
    const ownerNoPin = tok(L, 'owner', false);
    const dest = (await data<{ id: string }>('locations.save', owner, { kind: 'warehouse', name: 'Dépôt Fès API', isDefault: false, active: true })).id;

    const itemIds: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const id = (await sql<{ id: string }>(
        `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, $2, $3, 'test/x.jpg', $4) RETURNING id::text AS id`,
        [L.co.companyId, `API20-${String(i).padStart(2, '0')}`, `Produit Batch ${i}`, L.cat.piece],
      ))[0]!.id;
      await t.asUser(as(L, 'owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 10, 10000, 'test', NULL)`, [id, L.cat.warehouse]));
      itemIds.push(id);
    }

    const payload = {
      clientEventId: randomUUID(),
      fromLocationId: L.cat.warehouse,
      toLocationId: dest,
      lines: itemIds.map((itemId, idx) => ({ itemId, qtyBase: idx === 19 ? 3 : 1 })),
      note: 'Réappro Fès',
    };

    // PIN required.
    expect(await op('stock.transfer_batch', ownerNoPin, payload)).toMatchObject({ status: 401, body: { code: 'pin_required' } });

    // Post once, then replay with same clientEventId -> same transferId!
    const r1 = await data<{ transferId: string }>('stock.transfer_batch', owner, payload);
    const r2 = await data<{ transferId: string }>('stock.transfer_batch', owner, payload);
    expect(r2.transferId).toBe(r1.transferId);

    // Listed as 1 row with lineCount = 20 and NO mixed-unit qtyBase/unitCode; searchable by line 20's item!
    const listed = await data<{ rows: { id: string; lineCount?: number; qtyBase: string | null; unitCode: string | null }[] }>('transfers.list', owner, {
      filters: ['internal'],
      search: { field: 'item', text: 'API20-20' },
    });
    expect(listed.rows.map((r) => [r.id, r.lineCount, r.qtyBase, r.unitCode])).toEqual([[r1.transferId, 20, null, null]]);

    // Single-line transfer stays identical: item, qtyBase, unitCode, no lineCount.
    const single = await data<{ transferId: string }>('stock.transfer', owner, {
      clientEventId: randomUUID(),
      itemId: itemIds[0]!,
      fromLocationId: L.cat.warehouse,
      toLocationId: dest,
      batchId: null,
      qtyBase: 2,
    });
    const singleListed = await data<{ rows: { id: string; lineCount?: number; qtyBase: string | null; unitCode: string | null; itemCode: string }[] }>('transfers.list', owner, {
      filters: ['internal'],
      search: { field: 'item', text: 'API20-01' },
    });
    const singleRow = singleListed.rows.find((r) => r.id === single.transferId);
    expect(singleRow).toMatchObject({ id: single.transferId, itemCode: 'API20-01', qtyBase: '2.000' });
    expect(singleRow?.unitCode).toBeTruthy();
    expect(singleRow?.lineCount).toBeUndefined();

    // transfers.get returns all 20 lines in position order (header qtyBase/unitCode null for multi-line).
    const got = await data<{ id: string; lineCount: number; qtyBase: string | null; unitCode: string | null; note: string; lines: { position: number; itemId: string; qtyBase: string }[] }>('transfers.get', owner, {
      transferId: r1.transferId,
    });
    expect(got.lineCount).toBe(20);
    expect(got.qtyBase).toBeNull();
    expect(got.unitCode).toBeNull();
    expect(got.note).toBe('Réappro Fès');
    expect(got.lines).toHaveLength(20);
    expect(got.lines[19]).toMatchObject({ position: 20, itemId: itemIds[19], qtyBase: '3.000' });

    // Clicking any ledger leg (movement_transfer_id) also opens the same 20-line transfer!
    const movTid = (await sql<{ movement_transfer_id: string }>(
      `SELECT movement_transfer_id::text FROM stock_transfer_lines WHERE transfer_id = $1 AND position = 20`,
      [r1.transferId],
    ))[0]!.movement_transfer_id;
    const byLeg = await data<{ id: string; lineCount: number }>('transfers.get', owner, { transferId: movTid });
    expect(byLeg).toMatchObject({ id: r1.transferId, lineCount: 20 });
  });
});

describe('3. stock.by_location permissions & per-store values', () => {
  it('returns per-store quantities to all stock readers, valueCentimes with stock_value.view, unitCostCentimes with costs.view AND stock_value.view', async () => {
    const owner = tok(L, 'owner');
    const store2 = (await data<{ id: string }>('locations.save', owner, { kind: 'warehouse', name: 'Dépôt Tanger API', isDefault: false, active: true })).id;
    const item = (await sql<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'PERM-1', 'Peinture 10L', 'test/p.jpg', $2) RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    ))[0]!.id;
    // 10 pcs @ 100 DH total = 10000 centimes -> CMUP = 1000 centimes / pc; 6 in main, 4 in store2.
    await t.asUser(as(L, 'owner'), async (q) => {
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 10, 10000, 'test', NULL)`, [item, L.cat.warehouse]);
      await q(`SELECT app.transfer_stock($1, $2, $3, NULL, 4)`, [item, L.cat.warehouse, store2]);
    });

    const valOnly = await makeUserWithPerms(L, 'Value Only', ['stock.view_movements', 'stock_value.view']);
    const costOnly = await makeUserWithPerms(L, 'Cost Only', ['stock.view_movements', 'costs.view']);

    type Row = { locationId: string; qtyBase: string; valueCentimes: number | null; unitCostCentimes: number | null };
    const ownRows = await data<Row[]>('stock.by_location', owner, { itemIds: [item] });
    expect(ownRows).toEqual([
      expect.objectContaining({ locationId: L.cat.warehouse, qtyBase: '6.000', valueCentimes: 6000, unitCostCentimes: 1000 }),
      expect.objectContaining({ locationId: store2, qtyBase: '4.000', valueCentimes: 4000, unitCostCentimes: 1000 }),
    ]);

    const valRows = await data<Row[]>('stock.by_location', valOnly, { itemIds: [item] });
    expect(valRows.map((r) => [r.qtyBase, r.valueCentimes, r.unitCostCentimes])).toEqual([
      ['6.000', 6000, null],
      ['4.000', 4000, null],
    ]);

    // V6 rule: costs.view without stock_value.view -> both null!
    const costRows = await data<Row[]>('stock.by_location', costOnly, { itemIds: [item] });
    expect(costRows.map((r) => [r.qtyBase, r.valueCentimes, r.unitCostCentimes])).toEqual([
      ['6.000', null, null],
      ['4.000', null, null],
    ]);

    const magRows = await data<Row[]>('stock.by_location', tok(L, 'magasin'), { itemIds: [item] });
    expect(magRows.map((r) => [r.qtyBase, r.valueCentimes, r.unitCostCentimes])).toEqual([
      ['6.000', null, null],
      ['4.000', null, null],
    ]);

    // Company wall: B gets empty [].
    expect(await data<Row[]>('stock.by_location', tok(B, 'owner'), { itemIds: [item] })).toEqual([]);
  });
});

describe('4. stock.reorder counts open confirmed POs (GA-08)', () => {
  it('returns onOrderQtyBase and suggestedQtyBase = max(min - (usable + onOrder), 0); covered items show 0', async () => {
    const owner = tok(L, 'owner');
    const covered = (await sql<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, min_qty_base) VALUES ($1, 'GA08-COV', 'Vis couverte', 'test/v.jpg', $2, 100) RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    ))[0]!.id;
    const partial = (await sql<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, min_qty_base) VALUES ($1, 'GA08-PART', 'Vis partielle', 'test/v.jpg', $2, 100) RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    ))[0]!.id;
    await t.asUser(as(L, 'owner'), async (q) => {
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 51, 5100, 'test', NULL)`, [covered, L.cat.warehouse]);
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 51, 5100, 'test', NULL)`, [partial, L.cat.warehouse]);
    });

    // Confirmed PO: 60 for covered (51+60=111 >= 100 -> 0 to order), 30 for partial (51+30=81 -> 19 to order).
    const po = (await data<{ id: string }>('purchase_orders.create', owner, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      lines: [
        { itemId: covered, unitId: L.cat.piece, qty: 60, lineTotalCentimes: 60000, vatCentimes: 0 },
        { itemId: partial, unitId: L.cat.piece, qty: 30, lineTotalCentimes: 30000, vatCentimes: 0 },
      ],
    })).id;
    // While draft: not counted!
    type ReorderRow = { itemId: string; qtyBase: string; minQtyBase: string; onOrderQtyBase: string; suggestedQtyBase: string };
    const before = await data<ReorderRow[]>('stock.reorder', tok(L, 'magasin'));
    expect(before.find((r) => r.itemId === covered)).toMatchObject({ qtyBase: '51.000', minQtyBase: '100.000', onOrderQtyBase: '0.000', suggestedQtyBase: '49.000' });

    // Confirm PO -> counted even for magasin (without purchases.view)!
    await data('purchase_orders.send', owner, { clientEventId: randomUUID(), purchaseOrderId: po });
    const after = await data<ReorderRow[]>('stock.reorder', tok(L, 'magasin'));
    expect(after.find((r) => r.itemId === covered)).toMatchObject({ qtyBase: '51.000', minQtyBase: '100.000', onOrderQtyBase: '60.000', suggestedQtyBase: '0.000' });
    expect(after.find((r) => r.itemId === partial)).toMatchObject({ qtyBase: '51.000', minQtyBase: '100.000', onOrderQtyBase: '30.000', suggestedQtyBase: '19.000' });
  });
});

describe('5. company copy classifies and clones stock_transfers + stock_transfer_lines', () => {
  it('catalog classifies both tables and copyBusinessRows preserves header -> lines -> movements links', async () => {
    const tables = await catalog(t.db);
    expect(copyTables).toContain('stock_transfers');
    expect(copyTables).toContain('stock_transfer_lines');
    const target = randomUUID();
    await t.db.exec('BEGIN');
    try {
      await prepareCopy(t.db, L.co.companyId, target);
      const keyId = randomUUID();
      const wrapped = wrapKey({ id: 'test', key: newDataKey() }, target, keyId, newDataKey());
      await t.db.query('INSERT INTO copy_key(id,wrapped) VALUES ($1,$2)', [keyId, wrapped]);
      const written = ['companies', ...copyTables, 'ai_budgets', 'mail_settings', 'company_file_keys', 'face_placeholders'];
      const copied = await withoutBusinessTriggers(t.db, written, () =>
        copyBusinessRows(t.db, tables, L.co.companyId, target, 'W3D Copy (copie test)'),
      );
      expect(copied.rows['stock_transfers']).toBe(1);
      expect(copied.rows['stock_transfer_lines']).toBe(20);
      const [check] = await t.db.query<{
        docs: number;
        lines: number;
        linked_moves: number;
        remapped: boolean;
        header_linked: boolean;
      }>(
        `SELECT count(DISTINCT st.id)::int AS docs,
                count(DISTINCT sl.id)::int AS lines,
                count(DISTINCT m.transfer_id)::int AS linked_moves,
                bool_and(st.id <> orig.id) AS remapped,
                bool_and(sl.transfer_id = st.id) AS header_linked
           FROM public.stock_transfers st
           JOIN public.stock_transfer_lines sl ON sl.company_id = st.company_id AND sl.transfer_id = st.id
           JOIN public.stock_movements m ON m.company_id = sl.company_id AND m.transfer_id = sl.movement_transfer_id
           CROSS JOIN public.stock_transfers orig
          WHERE st.company_id = $1 AND orig.company_id = $2`,
        [target, L.co.companyId],
      );
      expect(check).toEqual({ docs: 1, lines: 20, linked_moves: 20, remapped: true, header_linked: true });
      const del = deletionTables(tables);
      await withoutBusinessTriggers(t.db, ['companies', ...del], () => deleteBusinessRows(t.db, del, target));
      expect(await t.db.query('SELECT 1 FROM public.companies WHERE id = $1', [target])).toEqual([]);
    } finally {
      await t.db.exec('ROLLBACK');
    }
  });
});
