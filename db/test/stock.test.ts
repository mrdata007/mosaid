// Task 5: stock ledger, stock levels, CMUP. Tests run in order and share state (A's office unless said).
// Hand-computed numbers are in the test names.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let cA: SeededCatalog;
let cB: SeededCatalog;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  cA = await seedCatalog(t, A.companyId);
  cB = await seedCatalog(t, B.companyId);
});

afterAll(async () => {
  await t.db.close();
});

function ctx(company: SeededCompany, role: keyof SeededCompany['userIds']): UserCtx {
  return { userId: company.userIds[role], companyId: company.companyId };
}
const office = (): UserCtx => ctx(A, 'office');
const owner = (): UserCtx => ctx(A, 'owner');

async function post(
  c: UserCtx,
  item: string,
  location: string,
  type: string,
  qty: string,
  value: number | null,
  batch: string | null = null,
): Promise<string> {
  const rows = await t.asUser(c, (q) =>
    q<{ id: string }>(
      `SELECT app.post_stock_movement_once(NULL, $1, $2, $3, $4::app.movement_type, $5::numeric, $6::bigint, 'test', NULL)::text AS id`,
      [item, location, batch, type, qty, value],
    ),
  );
  return rows[0]!.id;
}

async function costs(item: string): Promise<{ qty: string; value: number } | undefined> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string; value: string }>(
      'SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1',
      [item],
    ),
  );
  return rows[0] ? { qty: rows[0].qty, value: Number(rows[0].value) } : undefined;
}

async function level(item: string, location: string, batch: string | null = null): Promise<string | undefined> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string }>(
      'SELECT qty_base::text AS qty FROM stock_levels WHERE item_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3::uuid',
      [item, location, batch],
    ),
  );
  return rows[0]?.qty;
}

async function movement(id: string): Promise<{ qty: string; value: number; type: string; transfer: string | null }> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string; value: string; type: string; transfer: string | null }>(
      'SELECT qty_base::text AS qty, value_centimes::text AS value, movement_type::text AS type, transfer_id::text AS transfer FROM stock_movements WHERE id = $1',
      [id],
    ),
  );
  const r = rows[0]!;
  return { ...r, value: Number(r.value) };
}

async function cmup(c: UserCtx, item: string): Promise<number | null | undefined> {
  const rows = await t.asUser(c, (q) => q<{ v: string | null }>('SELECT cmup_centimes::text AS v FROM item_cmup WHERE item_id = $1', [item]));
  if (rows[0] === undefined) return undefined;
  return rows[0].v === null ? null : Number(rows[0].v);
}

async function snapshot(): Promise<string> {
  const rows = await t.asAdmin((q) =>
    q<{ m: number; l: string; c: string }>(`
      SELECT (SELECT count(*)::int FROM stock_movements) AS m,
             (SELECT coalesce(string_agg(concat_ws(':', item_id, location_id, batch_id, qty_base), ',' ORDER BY item_id, location_id, batch_id), '') FROM stock_levels) AS l,
             (SELECT coalesce(string_agg(concat_ws(':', item_id, total_qty_base, total_value_centimes), ',' ORDER BY item_id), '') FROM item_costs) AS c`),
  );
  return JSON.stringify(rows[0]);
}

describe('stock ledger and CMUP', () => {
  it('WOOD: receipt 10 for 100000 + receipt 30 for 360000 -> 40 / 460000, cmup 11500', async () => {
    await post(office(), cA.wood, cA.warehouse, 'receipt', '10', 100000);
    await post(office(), cA.wood, cA.warehouse, 'receipt', '30', 360000);
    expect(await costs(cA.wood)).toEqual({ qty: '40.000', value: 460000 });
    expect(await level(cA.wood, cA.warehouse)).toBe('40.000');
    expect(await cmup(owner(), cA.wood)).toBe(11500);
  });

  it('WOOD: issue 15 -> movement -15 / -172500 (15 x 460000 / 40); left 25 / 287500', async () => {
    const id = await post(office(), cA.wood, cA.warehouse, 'issue_production', '15', null);
    expect(await movement(id)).toMatchObject({ qty: '-15.000', value: -172500, type: 'issue_production' });
    expect(await costs(cA.wood)).toEqual({ qty: '25.000', value: 287500 });
    expect(await level(cA.wood, cA.warehouse)).toBe('25.000');
  });

  it('SCREW: receipt 3 for 10000; issue 1 -> -3333, left 2 / 6667; issue 2 empties -> -6667, left 0 / 0, cmup NULL', async () => {
    await post(office(), cA.screw, cA.warehouse, 'receipt', '3', 10000);
    const i1 = await post(office(), cA.screw, cA.warehouse, 'issue_production', '1', null);
    expect((await movement(i1)).value).toBe(-3333);
    expect(await costs(cA.screw)).toEqual({ qty: '2.000', value: 6667 });
    const i2 = await post(office(), cA.screw, cA.warehouse, 'issue_production', '2', null);
    expect((await movement(i2)).value).toBe(-6667);
    expect(await costs(cA.screw)).toEqual({ qty: '0.000', value: 0 });
    expect(await cmup(owner(), cA.screw)).toBeNull();
  });

  it('SCREW: issuing 1 more -> insufficient_stock; nothing written', async () => {
    const before = await snapshot();
    await expect(post(office(), cA.screw, cA.warehouse, 'issue_production', '1', null)).rejects.toThrow('insufficient_stock');
    expect(await snapshot()).toBe(before);
  });

  it('WOOD: 25 in warehouse, 0 in vehicle -> issue 1 from vehicle -> insufficient_stock', async () => {
    const before = await snapshot();
    await expect(post(office(), cA.wood, cA.vehicle, 'issue_production', '1', null)).rejects.toThrow('insufficient_stock');
    expect(await snapshot()).toBe(before);
  });

  it('transfer WOOD 4 warehouse -> vehicle: levels 21 / 4, two rows share a transfer_id, item_costs unchanged', async () => {
    const rows = await t.asUser(office(), (q) =>
      q<{ id: string }>('SELECT app.transfer_stock($1, $2, $3, NULL, 4)::text AS id', [cA.wood, cA.warehouse, cA.vehicle]),
    );
    const transferId = rows[0]!.id;
    expect(await level(cA.wood, cA.warehouse)).toBe('21.000');
    expect(await level(cA.wood, cA.vehicle)).toBe('4.000');
    const legs = await t.asAdmin((q) =>
      q<{ type: string; qty: string; loc: string; value: string }>(
        'SELECT movement_type::text AS type, qty_base::text AS qty, location_id::text AS loc, value_centimes::text AS value FROM stock_movements WHERE transfer_id = $1 ORDER BY seq',
        [transferId],
      ),
    );
    expect(legs).toEqual([
      { type: 'transfer_out', qty: '-4.000', loc: cA.warehouse, value: '-46000' },
      { type: 'transfer_in', qty: '4.000', loc: cA.vehicle, value: '46000' },
    ]);
    expect(await costs(cA.wood)).toEqual({ qty: '25.000', value: 287500 });
  });

  it('transfer beyond the source level -> insufficient_stock; to the same location -> invalid_movement', async () => {
    const before = await snapshot();
    await expect(
      t.asUser(office(), (q) => q('SELECT app.transfer_stock($1, $2, $3, NULL, 5)', [cA.wood, cA.vehicle, cA.warehouse])),
    ).rejects.toThrow('insufficient_stock');
    await expect(
      t.asUser(office(), (q) => q('SELECT app.transfer_stock($1, $2, $3, NULL, 1)', [cA.wood, cA.vehicle, cA.vehicle])),
    ).rejects.toThrow('invalid_movement');
    expect(await snapshot()).toBe(before);
  });

  it('value rules: receipt without value, issue with a value, qty 0, transfer type posted directly -> rejected', async () => {
    const before = await snapshot();
    await expect(post(office(), cA.wood, cA.warehouse, 'receipt', '1', null)).rejects.toThrow('invalid_movement');
    await expect(post(office(), cA.wood, cA.warehouse, 'issue_production', '1', 100)).rejects.toThrow('invalid_movement');
    await expect(post(office(), cA.wood, cA.warehouse, 'receipt', '0', 100)).rejects.toThrow('invalid_movement');
    await expect(post(office(), cA.wood, cA.warehouse, 'receipt', '-1', 100)).rejects.toThrow('invalid_movement');
    await expect(post(office(), cA.wood, cA.warehouse, 'transfer_in', '1', null)).rejects.toThrow('invalid_movement');
    expect(await snapshot()).toBe(before);
  });

  it('item_last_purchase_price: WOOD = 12000 (newest receipt, not CMUP 11500); opening-only 5 for 2500 = 500; none = NULL', async () => {
    const lpp = async (c: UserCtx, item: string): Promise<string | null> => {
      const rows = await t.asUser(c, (q) => q<{ v: string | null }>('SELECT app.item_last_purchase_price($1)::text AS v', [item]));
      return rows[0]!.v;
    };
    expect(Number(await lpp(owner(), cA.wood))).toBe(12000);

    const glue = await t.asAdmin((q) =>
      q<{ id: string }>(
        `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'GLUE', 'Colle', 'g.jpg', $2) RETURNING id::text AS id`,
        [A.companyId, cA.piece],
      ),
    );
    const paint = await t.asAdmin((q) =>
      q<{ id: string }>(
        `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'PAINT', 'Peinture', 'p.jpg', $2) RETURNING id::text AS id`,
        [A.companyId, cA.piece],
      ),
    );
    await post(office(), glue[0]!.id, cA.warehouse, 'opening', '5', 2500);
    expect(Number(await lpp(owner(), glue[0]!.id))).toBe(500);
    expect(await lpp(owner(), paint[0]!.id)).toBeNull();

    // Purchase prices are cost data: owner only; another company's owner gets NULL.
    await expect(lpp(office(), cA.wood)).rejects.toThrow('forbidden_role');
    expect(await lpp(ctx(B, 'owner'), cA.wood)).toBeNull();
  });

  it('return_production comes back at current CMUP: WOOD return 5 -> +57500 (11500 x 5); 30 / 345000', async () => {
    const id = await post(office(), cA.wood, cA.warehouse, 'return_production', '5', null);
    expect(await movement(id)).toMatchObject({ qty: '5.000', value: 57500 });
    expect(await costs(cA.wood)).toEqual({ qty: '30.000', value: 345000 });
    const back = await post(office(), cA.wood, cA.warehouse, 'adjustment', '-5', null);
    expect(await movement(back)).toMatchObject({ qty: '-5.000', value: -57500 });
    expect(await costs(cA.wood)).toEqual({ qty: '25.000', value: 287500 });
  });

  it('stock_movements is append-only: value change as app_owner -> immutable_row; project_id alone may change', async () => {
    const id = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM stock_movements WHERE item_id = $1 ORDER BY seq LIMIT 1`, [cA.wood]))
    )[0]!.id;
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q('UPDATE stock_movements SET value_centimes = 1 WHERE id = $1', [id]);
      }),
    ).rejects.toThrow('immutable_row');
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q('DELETE FROM stock_movements WHERE id = $1', [id]);
      }),
    ).rejects.toThrow('immutable_row');
    // project_id has a foreign key to projects since 0009 (Task 8), so link to a real project.
    const project = (
      await t.asUser(office(), (q) => q<{ id: string }>(`SELECT app.create_project('Projet', 'test/p.jpg')::text AS id`))
    )[0]!.id;
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_owner');
      return q(`UPDATE stock_movements SET project_id = $2 WHERE id = $1`, [id, project]);
    });
  });

  it("A's worker: post -> forbidden_role and stock does not move; select on stock_movements -> 0 rows", async () => {
    const before = await snapshot();
    await expect(post(ctx(A, 'worker'), cA.wood, cA.warehouse, 'receipt', '1', 100)).rejects.toThrow('forbidden_role');
    await expect(
      t.asUser(ctx(A, 'worker'), (q) => q('SELECT app.transfer_stock($1, $2, $3, NULL, 1)', [cA.wood, cA.warehouse, cA.vehicle])),
    ).rejects.toThrow('forbidden_role');
    expect(await snapshot()).toBe(before);
    const rows = await t.asUser(ctx(A, 'worker'), (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements'));
    expect(rows[0]?.n).toBe(0);
  });

  it('app_user cannot write the ledger tables directly', async () => {
    await expect(
      t.asUser(owner(), (q) =>
        q(`UPDATE stock_levels SET qty_base = 999 WHERE item_id = $1`, [cA.wood]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(owner(), (q) =>
        q(`INSERT INTO item_costs (company_id, item_id, total_qty_base, total_value_centimes) VALUES ($1, $2, 1, 1)`, [A.companyId, cA.box]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('stock value is owner-only: office/checker see no item_costs, no cmup, no value_centimes; owner sees them', async () => {
    for (const role of ['office', 'checker'] as const) {
      const c = ctx(A, role);
      const ic = await t.asUser(c, (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM item_costs'));
      expect(ic[0]?.n).toBe(0);
      expect(await cmup(c, cA.wood)).toBeUndefined();
      await expect(t.asUser(c, (q) => q('SELECT value_centimes FROM stock_movements'))).rejects.toThrow(/permission denied/);
      const v = await t.asUser(c, (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM stock_movement_values'));
      expect(v[0]?.n).toBe(0);
      // Quantities stay visible.
      const m = await t.asUser(c, (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE item_id = $1', [cA.wood]));
      expect(m[0]?.n).toBeGreaterThan(0);
    }
    const ownerValues = await t.asUser(owner(), (q) =>
      q<{ s: string }>('SELECT sum(value_centimes)::text AS s FROM stock_movement_values WHERE item_id = $1', [cA.wood]),
    );
    expect(Number(ownerValues[0]?.s)).toBe(287500);
    expect(await cmup(owner(), cA.wood)).toBe(11500);
  });

  it("B sees none of A's stock rows; B's office cannot post against A's item or location", async () => {
    for (const role of ['office', 'owner'] as const) {
      for (const sql of [
        'SELECT count(*)::int AS n FROM stock_movements',
        'SELECT count(*)::int AS n FROM stock_levels',
        'SELECT count(*)::int AS n FROM item_costs',
        'SELECT count(*)::int AS n FROM item_cmup',
        'SELECT count(*)::int AS n FROM stock_movement_values',
      ]) {
        const rows = await t.asUser(ctx(B, role), (q) => q<{ n: number }>(sql));
        expect(rows[0]?.n, `${role}: ${sql}`).toBe(0);
      }
    }
    // Batch-tracked items in both companies, with one batch each (for the foreign-batch case).
    const tracked = async (companyId: string, piece: string, code: string): Promise<{ item: string; batch: string }> =>
      t.asAdmin(async (q) => {
        const item = (
          await q<{ id: string }>(
            `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, $2, $2, 'g.jpg', $3, true) RETURNING id::text AS id`,
            [companyId, code, piece],
          )
        )[0]!.id;
        const batch = (
          await q<{ id: string }>(
            `INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, 'X-1') RETURNING id::text AS id`,
            [companyId, item],
          )
        )[0]!.id;
        return { item, batch };
      });
    const resinA = await tracked(A.companyId, cA.piece, 'RESIN');
    const resinB = await tracked(B.companyId, cB.piece, 'RESIN');

    const before = await snapshot();
    // Foreign item, location or batch -> invalid_movement, never a raw foreign-key error.
    await expect(post(ctx(B, 'office'), cA.wood, cB.warehouse, 'receipt', '1', 100)).rejects.toThrow('invalid_movement');
    await expect(post(ctx(B, 'office'), cB.wood, cA.warehouse, 'receipt', '1', 100)).rejects.toThrow('invalid_movement');
    await expect(post(ctx(B, 'office'), cA.wood, cA.warehouse, 'issue_production', '1', null)).rejects.toThrow('invalid_movement');
    await expect(post(ctx(B, 'office'), resinB.item, cB.warehouse, 'receipt', '1', 100, resinA.batch)).rejects.toThrow('invalid_movement');
    await expect(
      t.asUser(ctx(B, 'office'), (q) => q('SELECT app.transfer_stock($1, $2, $3, NULL, 1)', [cA.wood, cA.warehouse, cA.vehicle])),
    ).rejects.toThrow('invalid_movement');
    expect(await snapshot()).toBe(before);
    // Another company's project id -> invalid_movement as well.
    const bProject = (
      await t.asUser(ctx(B, 'office'), (q) => q<{ id: string }>(`SELECT app.create_project('Projet B', 'b.jpg')::text AS id`))
    )[0]!.id;
    await expect(
      t.asUser(office(), (q) =>
        q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1, 100, 'test', NULL, $3)`, [cA.wood, cA.warehouse, bProject]),
      ),
    ).rejects.toThrow('invalid_movement');
  });

  it('low_stock_items: WOOD min 30, total 25 -> listed; receipt 5 -> 30 -> not listed', async () => {
    await t.asUser(office(), (q) => q('UPDATE items SET min_qty_base = 30 WHERE id = $1', [cA.wood]));
    // 21 warehouse + 4 vehicle = 25.
    const listed = await t.asUser(ctx(A, 'magasin'), (q) =>
      q<{ item_id: string; qty_base: string; min_qty_base: string }>(
        'SELECT item_id::text, qty_base::text, min_qty_base::text FROM app.low_stock_items()',
      ),
    );
    expect(listed).toEqual([{ item_id: cA.wood, qty_base: '25.000', min_qty_base: '30.000' }]);

    await post(office(), cA.wood, cA.warehouse, 'receipt', '5', 60000);
    const after = await t.asUser(office(), (q) => q<{ item_id: string }>('SELECT item_id::text FROM app.low_stock_items()'));
    expect(after).toEqual([]);

    const fromB = await t.asUser(ctx(B, 'office'), (q) => q<{ item_id: string }>('SELECT item_id::text FROM app.low_stock_items()'));
    expect(fromB).toEqual([]);
  });

  it('batches: tracked item requires a batch; suggest_batches is FEFO with no-expiry last', async () => {
    const bolt = (
      await t.asAdmin((q) =>
        q<{ id: string }>(
          `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'BOLT', 'Boulon', 'b.jpg', $2, true) RETURNING id::text AS id`,
          [A.companyId, cA.piece],
        ),
      )
    )[0]!.id;
    const batch = async (num: string, expiry: string | null): Promise<string> =>
      (
        await t.asAdmin((q) =>
          q<{ id: string }>(
            `INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, $3, $4::date) RETURNING id::text AS id`,
            [A.companyId, bolt, num, expiry],
          ),
        )
      )[0]!.id;
    // Expiries relative to today: FEFO skips expired batches (0027), so fixed dates would rot.
    const inDays = async (days: number): Promise<string> =>
      (await t.asAdmin((q) => q<{ d: string }>('SELECT (app.today() + $1::int)::text AS d', [days])))[0]!.d;
    const late = await batch('L-JAN', await inDays(75));
    const early = await batch('L-DEC', await inDays(44));
    const never = await batch('L-NONE', null);

    await expect(post(office(), bolt, cA.warehouse, 'receipt', '5', 500)).rejects.toThrow('invalid_movement');
    await expect(post(office(), cA.wood, cA.warehouse, 'receipt', '5', 500, early)).rejects.toThrow('invalid_movement');

    await post(office(), bolt, cA.warehouse, 'receipt', '5', 500, never);
    await post(office(), bolt, cA.warehouse, 'receipt', '5', 500, late);
    await post(office(), bolt, cA.warehouse, 'receipt', '5', 500, early);
    expect(await level(bolt, cA.warehouse, early)).toBe('5.000');

    const suggest = async (qty: number): Promise<{ batch_id: string; qty_base: string }[]> =>
      t.asUser(ctx(A, 'magasin'), (q) =>
        q<{ batch_id: string; qty_base: string }>('SELECT batch_id::text, qty_base::text FROM app.suggest_batches($1, $2, $3)', [
          bolt,
          cA.warehouse,
          qty,
        ]),
      );
    expect(await suggest(7)).toEqual([
      { batch_id: early, qty_base: '5.000' },
      { batch_id: late, qty_base: '2.000' },
    ]);
    expect(await suggest(12)).toEqual([
      { batch_id: early, qty_base: '5.000' },
      { batch_id: late, qty_base: '5.000' },
      { batch_id: never, qty_base: '2.000' },
    ]);

    // A batch of another item cannot be used.
    const screwBatch = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, 'S-1') RETURNING id::text AS id`, [
          A.companyId,
          cA.screw,
        ]),
      )
    )[0]!.id;
    await expect(post(office(), bolt, cA.warehouse, 'receipt', '1', 100, screwBatch)).rejects.toThrow('invalid_movement');

    // Issue per batch respects the batch level.
    await expect(post(office(), bolt, cA.warehouse, 'issue_production', '6', null, early)).rejects.toThrow('insufficient_stock');
  });

  it('transfer to the damaged location is typed to_damaged and keeps item_costs', async () => {
    const rows = await t.asUser(office(), (q) =>
      q<{ id: string }>('SELECT app.transfer_stock($1, $2, $3, NULL, 1)::text AS id', [cA.wood, cA.vehicle, cA.damaged]),
    );
    const types = await t.asAdmin((q) =>
      q<{ type: string; qty: string }>(
        'SELECT movement_type::text AS type, qty_base::text AS qty FROM stock_movements WHERE transfer_id = $1 ORDER BY seq',
        [rows[0]!.id],
      ),
    );
    expect(types).toEqual([
      { type: 'to_damaged', qty: '-1.000' },
      { type: 'to_damaged', qty: '1.000' },
    ]);
    expect(await level(cA.wood, cA.vehicle)).toBe('3.000');
    expect(await level(cA.wood, cA.damaged)).toBe('1.000');
    // CMUP keeps damaged stock (30 / 347500 unchanged) but low-stock does not count it: 29 < 30.
    expect(await costs(cA.wood)).toEqual({ qty: '30.000', value: 347500 });
    const low = await t.asUser(office(), (q) => q<{ qty_base: string }>('SELECT qty_base::text FROM app.low_stock_items()'));
    expect(low).toEqual([{ qty_base: '29.000' }]);
  });
});
