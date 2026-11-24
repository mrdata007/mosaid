// Task 4: items, units and conversions, locations, batches.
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

async function toBase(c: UserCtx, item: string, unit: string, qty: string): Promise<string> {
  const rows = await t.asUser(c, (q) => q<{ v: string }>('SELECT app.to_base_qty($1, $2, $3)::text AS v', [item, unit, qty]));
  return rows[0]!.v;
}

describe('items', () => {
  it('an item without photo_path is rejected', async () => {
    await expect(
      t.asUser(ctx(A, 'office'), (q) =>
        q(`INSERT INTO items (company_id, code, name, base_unit_id) VALUES ($1, 'NOPIC', 'Sans photo', $2)`, [A.companyId, cA.piece]),
      ),
    ).rejects.toThrow(/null value in column "photo_path"/);
  });

  it("A's worker can select items but not insert; A's office can insert", async () => {
    const seen = await t.asUser(ctx(A, 'worker'), (q) => q<{ code: string }>('SELECT code FROM items ORDER BY code'));
    expect(seen.map((r) => r.code)).toEqual(['SCREW', 'WOOD']);

    await expect(
      t.asUser(ctx(A, 'worker'), (q) =>
        q(`INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'GLUE', 'Colle', 'p.jpg', $2)`, [
          A.companyId,
          cA.piece,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);

    await t.asUser(ctx(A, 'office'), (q) =>
      q(`INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'GLUE', 'Colle', 'p.jpg', $2)`, [
        A.companyId,
        cA.piece,
      ]),
    );
    const n = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM items WHERE company_id = $1`, [A.companyId]));
    expect(n[0]?.n).toBe(3);
  });

  it("B's office sees none of A's catalog", async () => {
    for (const table of ['units', 'items', 'item_unit_conversions', 'locations', 'batches']) {
      const rows = await t.asUser(ctx(B, 'office'), (q) =>
        q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1`, [A.companyId]),
      );
      expect(rows[0]?.n).toBe(0);
    }
  });

  it("an item's base unit must belong to the same company", async () => {
    await expect(
      t.asAdmin((q) =>
        q(`INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'X', 'X', 'x.jpg', $2)`, [
          A.companyId,
          cB.piece,
        ]),
      ),
    ).rejects.toThrow(/foreign key/);
  });
});

describe('app.to_base_qty', () => {
  it('SCREW: 2.5 box = 250.000; 7 piece = 7.000; WOOD in box = no_conversion', async () => {
    const office = ctx(A, 'office');
    expect(await toBase(office, cA.screw, cA.box, '2.5')).toBe('250.000');
    expect(await toBase(office, cA.screw, cA.piece, '7')).toBe('7.000');
    await expect(toBase(office, cA.wood, cA.box, '1')).rejects.toThrow('no_conversion');
  });

  it('rounds to 3 decimals: factor 0.333333 x 1 = 0.333', async () => {
    const unit = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO units (company_id, code, icon) VALUES ($1, 'third', 'i.svg') RETURNING id::text AS id`, [
        A.companyId,
      ]),
    );
    await t.asUser(ctx(A, 'office'), (q) =>
      q(`INSERT INTO item_unit_conversions (company_id, item_id, unit_id, factor_to_base) VALUES ($1, $2, $3, 0.333333)`, [
        A.companyId,
        cA.wood,
        unit[0]!.id,
      ]),
    );
    expect(await toBase(ctx(A, 'worker'), cA.wood, unit[0]!.id, '1')).toBe('0.333');
  });

  it("B's office cannot convert A's item (no_conversion: not visible)", async () => {
    await expect(toBase(ctx(B, 'office'), cA.screw, cA.box, '1')).rejects.toThrow('no_conversion');
  });

  it('factor must be > 0', async () => {
    await expect(
      t.asAdmin((q) =>
        q(`INSERT INTO item_unit_conversions (company_id, item_id, unit_id, factor_to_base) VALUES ($1, $2, $3, 0)`, [
          A.companyId,
          cA.wood,
          cA.box,
        ]),
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

describe('composite foreign keys and uniqueness', () => {
  it('an A conversion row pointing at a B item is rejected by the composite FK', async () => {
    await expect(
      t.asUser(ctx(A, 'office'), (q) =>
        q(`INSERT INTO item_unit_conversions (company_id, item_id, unit_id, factor_to_base) VALUES ($1, $2, $3, 10)`, [
          A.companyId,
          cB.wood,
          cA.box,
        ]),
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it('a second default warehouse in A is rejected; a second damaged location is rejected', async () => {
    await expect(
      t.asUser(ctx(A, 'office'), (q) =>
        q(`INSERT INTO locations (company_id, kind, name, is_default) VALUES ($1, 'warehouse', 'Dépôt 2', true)`, [A.companyId]),
      ),
    ).rejects.toThrow(/duplicate key/);
    await expect(
      t.asUser(ctx(A, 'office'), (q) =>
        q(`INSERT INTO locations (company_id, kind, name) VALUES ($1, 'damaged', 'Abîmé 2')`, [A.companyId]),
      ),
    ).rejects.toThrow(/duplicate key/);
    // A second, non-default warehouse is fine.
    await t.asUser(ctx(A, 'office'), (q) =>
      q(`INSERT INTO locations (company_id, kind, name) VALUES ($1, 'warehouse', 'Dépôt 2')`, [A.companyId]),
    );
  });

  it('only a warehouse can be the default location', async () => {
    await expect(
      t.asAdmin((q) => q(`INSERT INTO locations (company_id, kind, name, is_default) VALUES ($1, 'vehicle', 'V2', true)`, [B.companyId])),
    ).rejects.toThrow(/check constraint/);
  });

  it('a duplicate (item, batch_number) is rejected', async () => {
    await t.asUser(ctx(A, 'office'), (q) =>
      q(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'L001', '2027-01-31')`, [
        A.companyId,
        cA.screw,
      ]),
    );
    await expect(
      t.asUser(ctx(A, 'office'), (q) =>
        q(`INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, 'L001')`, [A.companyId, cA.screw]),
      ),
    ).rejects.toThrow(/duplicate key/);
    // Same number on another item is fine.
    await t.asUser(ctx(A, 'office'), (q) =>
      q(`INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, 'L001')`, [A.companyId, cA.wood]),
    );
  });

  it('nobody deletes catalog rows (no DELETE grant)', async () => {
    await expect(t.asUser(ctx(A, 'owner'), (q) => q('DELETE FROM items'))).rejects.toThrow(/permission denied/);
  });

  it('a newly created company gets default warehouse "Entrepôt principal" and scrap location "Rebut", idempotently (BUG-011, BUG-013)', async () => {
    const fresh = await seedCompany(t, 'Atelier Neuf');
    const locs = await t.asAdmin((q) =>
      q<{ kind: string; name: string; is_default: boolean; active: boolean }>(
        'SELECT kind::text, name, is_default, active FROM locations WHERE company_id = $1 ORDER BY is_default DESC, kind::text',
        [fresh.companyId],
      ),
    );
    expect(locs).toEqual([
      { kind: 'warehouse', name: 'Entrepôt principal', is_default: true, active: true },
      { kind: 'damaged', name: 'Rebut', is_default: false, active: true },
    ]);
    // Idempotent: existing custom names in A ("Dépôt", "Abîmé") are untouched by re-running the seed
    await t.asAdmin((q) => q('SELECT app._seed_default_locations($1)', [A.companyId]));
    const aLocs = await t.asAdmin((q) =>
      q<{ kind: string; name: string; is_default: boolean }>(
        `SELECT kind::text, name, is_default FROM locations WHERE company_id = $1 AND (is_default OR kind = 'damaged') ORDER BY is_default DESC, kind::text`,
        [A.companyId],
      ),
    );
    expect(aLocs).toEqual([
      { kind: 'warehouse', name: 'Dépôt', is_default: true },
      { kind: 'damaged', name: 'Abîmé', is_default: false },
    ]);
  });
});
