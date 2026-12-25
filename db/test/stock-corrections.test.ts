// Plan 3 Task 2: stock corrections. The ledger stays append-only; a correction is a new row:
//   revaluation  qty 0, no location, value = the change (app.revalue_item)
//   reversal     exact mirror of one earlier row, reverses_id -> it, at most one per row
//                (app.reverse_stock_movement); refused when the item would end with a negative value,
//                or zero quantity and a value (reversal_not_possible).
// Document-owned types (production_output, delivery, customer_return, supplier_return) go only
// through the internal app._post_stock_movement. Basis ttc. Each case uses its own company.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, type Role, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { useSeedCostBasis } from '../src/seed.js';

// S4: new companies are 'ht' (0727). This suite models an outside-VAT company, stock valued TTC: its pinned
// numbers include the VAT, so it seeds 'ttc' explicitly (the HT behaviour is in cost-basis-default.test.ts).
useSeedCostBasis('ttc');

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

interface Co {
  co: SeededCompany;
  cat: SeededCatalog;
  as: (role: Role) => UserCtx;
}

let n = 0;
async function fresh(): Promise<Co> {
  n += 1;
  const co = await seedCompany(t, `Atelier S${n}`);
  const cat = await seedCatalog(t, co.companyId);
  return { co, cat, as: (role) => ({ userId: co.userIds[role], companyId: co.companyId }) };
}

async function post(
  c: UserCtx,
  item: string,
  location: string,
  type: string,
  qty: string,
  value: number | null,
  opts: { project?: string | null; vat?: number; sourceType?: string } = {},
): Promise<string> {
  const rows = await t.asUser(c, (q) =>
    q<{ id: string }>(
      `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, $3::app.movement_type, $4::numeric, $5::bigint, $6, NULL, $7::uuid, now(), $8::bigint)::text AS id`,
      [item, location, type, qty, value, opts.sourceType ?? 'test', opts.project ?? null, opts.vat ?? 0],
    ),
  );
  return rows[0]!.id;
}

async function revalue(c: UserCtx, item: string, value: number | null, reason: string | null): Promise<string> {
  const rows = await t.asUser(c, (q) =>
    q<{ id: string }>('SELECT app.revalue_item($1, $2::bigint, $3)::text AS id', [item, value, reason]),
  );
  return rows[0]!.id;
}

async function reverse(c: UserCtx, movement: string, reason: string | null = 'erreur de saisie'): Promise<string> {
  const rows = await t.asUser(c, (q) => q<{ id: string }>('SELECT app.reverse_stock_movement($1, $2)::text AS id', [movement, reason]));
  return rows[0]!.id;
}

interface Row {
  type: string;
  qty: string;
  value: number;
  vat: number;
  location: string | null;
  batch: string | null;
  project: string | null;
  reverses: string | null;
  reason: string | null;
  item: string;
}
async function row(id: string): Promise<Row> {
  const rows = await t.asAdmin((q) =>
    q<Omit<Row, 'value' | 'vat'> & { value: string; vat: string }>(
      `SELECT movement_type::text AS type, qty_base::text AS qty, value_centimes::text AS value, vat_centimes::text AS vat,
              location_id::text AS location, batch_id::text AS batch, project_id::text AS project,
              reverses_id::text AS reverses, reason, item_id::text AS item
         FROM stock_movements WHERE id = $1`,
      [id],
    ),
  );
  const r = rows[0]!;
  return { ...r, value: Number(r.value), vat: Number(r.vat) };
}

async function costs(item: string): Promise<{ qty: string; value: number }> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string; value: string }>(
      'SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1',
      [item],
    ),
  );
  return { qty: rows[0]!.qty, value: Number(rows[0]!.value) };
}

async function level(item: string, location: string): Promise<string> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string }>('SELECT qty_base::text AS qty FROM stock_levels WHERE item_id = $1 AND location_id = $2 AND batch_id IS NULL', [
      item,
      location,
    ]),
  );
  return rows[0]!.qty;
}

async function cmup(c: UserCtx, item: string): Promise<number | null> {
  const rows = await t.asUser(c, (q) => q<{ v: string | null }>('SELECT cmup_centimes::text AS v FROM item_cmup WHERE item_id = $1', [item]));
  return rows[0]!.v === null ? null : Number(rows[0]!.v);
}

async function lastPrice(c: UserCtx, item: string): Promise<number> {
  const rows = await t.asUser(c, (q) => q<{ p: string }>('SELECT app.item_last_purchase_price($1)::text AS p', [item]));
  return Number(rows[0]!.p);
}

async function movementCount(companyId: string): Promise<number> {
  const rows = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [companyId]));
  return rows[0]!.n;
}

describe('revalue_item (value-only revaluation)', () => {
  it('WOOD 10 for 120000, revalue to 100000 -> one revaluation row qty 0, -20000, no location; CMUP 10000; issue 4 -> -40000', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 120000);
    const id = await revalue(owner, s.cat.wood, 100000, 'prix corrigé');
    expect(await row(id)).toMatchObject({
      type: 'revaluation',
      qty: '0.000',
      value: -20000,
      vat: 0,
      location: null,
      batch: null,
      project: null,
      reverses: null,
      reason: 'prix corrigé',
      item: s.cat.wood,
    });
    const revals = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM stock_movements WHERE item_id = $1 AND movement_type = 'revaluation'`, [s.cat.wood]),
    );
    expect(revals[0]!.n).toBe(1);
    expect(await costs(s.cat.wood)).toEqual({ qty: '10.000', value: 100000 });
    expect(await level(s.cat.wood, s.cat.warehouse)).toBe('10.000');
    expect(await cmup(owner, s.cat.wood)).toBe(10000);

    const issue = await post(owner, s.cat.wood, s.cat.warehouse, 'issue_production', '4', null);
    expect((await row(issue)).value).toBe(-40000);
  });

  it('quantity 0 -> invalid_movement; blank reason -> invalid_event; same value -> invalid_movement; negative -> invalid_movement', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    await expect(revalue(owner, s.cat.screw, 1000, 'rien en stock')).rejects.toThrow('invalid_movement');
    await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 120000);
    await expect(revalue(owner, s.cat.wood, 100000, '   ')).rejects.toThrow('invalid_event');
    await expect(revalue(owner, s.cat.wood, 100000, null)).rejects.toThrow('invalid_event');
    await expect(revalue(owner, s.cat.wood, 120000, 'même valeur')).rejects.toThrow('invalid_movement');
    await expect(revalue(owner, s.cat.wood, -1, 'négatif')).rejects.toThrow('invalid_movement');
    await expect(revalue(owner, s.cat.wood, null, 'vide')).rejects.toThrow('invalid_movement');
    // Emptied after a receipt: quantity 0 again -> invalid_movement.
    await post(owner, s.cat.wood, s.cat.warehouse, 'issue_production', '10', null);
    await expect(revalue(owner, s.cat.wood, 5000, 'vide')).rejects.toThrow('invalid_movement');
    expect(await movementCount(s.co.companyId)).toBe(2);
  });
});

describe('reverse_stock_movement (exact mirror)', () => {
  it('receipt 10 / 120000 (VAT 20000) reversed -> reversal -10 / -120000, reverses_id, VAT 0; level 0; costs 0 / 0', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    const rec = await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 120000, { vat: 20000 });
    const rev = await reverse(owner, rec, 'reçu en double');
    expect(await row(rev)).toMatchObject({
      type: 'reversal',
      qty: '-10.000',
      value: -120000,
      vat: 0,
      location: s.cat.warehouse,
      batch: null,
      reverses: rec,
      reason: 'reçu en double',
    });
    expect(await level(s.cat.wood, s.cat.warehouse)).toBe('0.000');
    expect(await costs(s.cat.wood)).toEqual({ qty: '0.000', value: 0 });

    await expect(reverse(owner, rec)).rejects.toThrow('already_reversed');
    await expect(reverse(owner, rev)).rejects.toThrow('invalid_movement');
    expect(await movementCount(s.co.companyId)).toBe(2);
  });

  it('receipt 10 / 120000, issue 4 (-48000), reverse the issue -> +4 / +48000; level 10, value 120000', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 120000);
    const issue = await post(owner, s.cat.wood, s.cat.warehouse, 'issue_production', '4', null);
    expect((await row(issue)).value).toBe(-48000);
    const rev = await reverse(owner, issue);
    expect(await row(rev)).toMatchObject({ type: 'reversal', qty: '4.000', value: 48000, reverses: issue });
    expect(await level(s.cat.wood, s.cat.warehouse)).toBe('10.000');
    expect(await costs(s.cat.wood)).toEqual({ qty: '10.000', value: 120000 });
  });

  it('receipts 10 / 100000 and 10 / 200000, issue 10 (-150000); reversing the second -> reversal_not_possible, nothing written', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 100000);
    const second = await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 200000);
    const issue = await post(owner, s.cat.wood, s.cat.warehouse, 'issue_production', '10', null);
    expect((await row(issue)).value).toBe(-150000);
    const before = await movementCount(s.co.companyId);
    // 10 left for 150000; mirror -10 / -200000 -> 0 left with -50000.
    await expect(reverse(owner, second)).rejects.toThrow('reversal_not_possible');
    expect(await movementCount(s.co.companyId)).toBe(before);
    expect(await costs(s.cat.wood)).toEqual({ qty: '10.000', value: 150000 });
  });

  it('receipts 10 / 100000 then 10 / 200000 -> last purchase price 20000; reverse the second -> 10000', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 100000);
    const second = await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 200000);
    expect(await lastPrice(owner, s.cat.wood)).toBe(20000);
    await reverse(owner, second);
    expect(await lastPrice(owner, s.cat.wood)).toBe(10000);
    expect(await costs(s.cat.wood)).toEqual({ qty: '10.000', value: 100000 });
  });

  it('a movement with a project, reversed -> the reversal carries the same project_id', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    const prj = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_project('Cuisine', 'test/c.jpg')::text AS id`)))[0]!.id;
    await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 120000);
    const issue = await post(owner, s.cat.wood, s.cat.warehouse, 'issue_production', '2', null, { project: prj });
    const rev = await reverse(owner, issue);
    expect(await row(rev)).toMatchObject({ type: 'reversal', qty: '2.000', value: 24000, project: prj });
  });

  it('refused (invalid_movement): a revaluation, a transfer leg, a row owned by a document', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 120000);
    const reval = await revalue(owner, s.cat.wood, 110000, 'prix');
    await expect(reverse(owner, reval)).rejects.toThrow('invalid_movement');

    await t.asUser(owner, (q) => q('SELECT app.transfer_stock($1, $2, $3, NULL, 2)', [s.cat.wood, s.cat.warehouse, s.cat.vehicle]));
    const legs = await t.asAdmin((q) =>
      q<{ id: string }>(`SELECT id::text FROM stock_movements WHERE item_id = $1 AND transfer_id IS NOT NULL`, [s.cat.wood]),
    );
    expect(legs.length).toBe(2);
    for (const leg of legs) await expect(reverse(owner, leg.id)).rejects.toThrow('invalid_movement');

    // Since 0022 the public function refuses these source types, so the owned rows are written the
    // way their documents write them: through the internal function (here as admin, in A's context).
    for (const sourceType of ['material_usage', 'receipt_line', 'delivery_note_line', 'invoice_line', 'supplier_invoice_line', 'production_run']) {
      await expect(post(owner, s.cat.screw, s.cat.warehouse, 'receipt', '1', 100, { sourceType })).rejects.toThrow('invalid_movement');
      const owned = (
        await t.asAdmin(async (q) => {
          await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [owner.userId, owner.companyId]);
          return q<{ id: string }>(
            `SELECT app._post_stock_movement($1, $2, NULL, 'receipt', 1, 100, $3, NULL, NULL, now(), 0)::text AS id`,
            [s.cat.screw, s.cat.warehouse, sourceType],
          );
        })
      )[0]!.id;
      await expect(reverse(owner, owned)).rejects.toThrow('invalid_movement');
    }
  });
});

describe('document-owned types go only through the internal function', () => {
  it('post_stock_movement with a document or correction type as owner -> invalid_movement', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 120000);
    for (const type of ['delivery', 'customer_return', 'supplier_return', 'revaluation', 'reversal']) {
      await expect(post(owner, s.cat.wood, s.cat.warehouse, type, '1', null)).rejects.toThrow('invalid_movement');
    }
    await expect(post(owner, s.cat.wood, s.cat.warehouse, 'production_output', '1', 1000)).rejects.toThrow('invalid_movement');
    expect(await movementCount(s.co.companyId)).toBe(1);
  });

  it('app._post_stock_movement as owner -> permission denied', async () => {
    const s = await fresh();
    await expect(
      t.asUser(s.as('owner'), (q) =>
        q(`SELECT app._post_stock_movement($1, $2, NULL, 'delivery', 1, NULL, 'x', NULL, NULL, now(), 0)`, [s.cat.wood, s.cat.warehouse]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(s.as('owner'), (q) => q(`SELECT app._reverse_stock_movement(gen_random_uuid(), 'x', 'x', NULL)`)),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('immutability, access, isolation', () => {
  it('update stock_movements set reason as app_owner -> immutable_row', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 120000);
    const reval = await revalue(owner, s.cat.wood, 100000, 'prix');
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q(`UPDATE stock_movements SET reason = 'x' WHERE id = $1`, [reval]);
      }),
    ).rejects.toThrow('immutable_row');
  });

  it('reverses_id and reason are readable with stock.view_movements (office)', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    const rec = await post(owner, s.cat.wood, s.cat.warehouse, 'receipt', '10', 120000);
    await reverse(owner, rec, 'doublon');
    const rows = await t.asUser(s.as('office'), (q) =>
      q<{ reverses_id: string; reason: string }>(`SELECT reverses_id::text, reason FROM stock_movements WHERE reverses_id IS NOT NULL`),
    );
    expect(rows).toEqual([{ reverses_id: rec, reason: 'doublon' }]);
  });

  it('office -> forbidden_role on both functions; B owner on A rows -> not_found', async () => {
    const a = await fresh();
    const b = await fresh();
    const rec = await post(a.as('owner'), a.cat.wood, a.cat.warehouse, 'receipt', '10', 120000);
    await expect(revalue(a.as('office'), a.cat.wood, 100000, 'prix')).rejects.toThrow('forbidden_role');
    await expect(reverse(a.as('office'), rec)).rejects.toThrow('forbidden_role');
    await expect(reverse(b.as('owner'), rec)).rejects.toThrow('not_found');
    await expect(revalue(b.as('owner'), a.cat.wood, 100000, 'prix')).rejects.toThrow('not_found');
    expect(await costs(a.cat.wood)).toEqual({ qty: '10.000', value: 120000 });
    expect(await movementCount(a.co.companyId)).toBe(1);
  });
});
