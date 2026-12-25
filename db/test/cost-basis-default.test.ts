// 0727 (W3-A2, GA-01 phase 1): new companies value their stock without the recoverable VAT ('ht' column default),
// the owner's replay-safe answer app.set_company_cost_basis_once (owner only, basis_locked after a movement) and
// app.company_cost_basis_status() for the screen. Invented data only.
//
// The swarm case (GA-01): 49 units already worth 321,05 (opening, no VAT) + a receipt of 51 at 10,00 HT / 12,00 TTC
// (line 612,00 with VAT 102,00). 'ht': (32105 + 51000) / 100 = 831,05 -> unit cost 8,31.
// 'ttc': (32105 + 61200) / 100 = 933,05 -> 9,33 (the VAT inside the stock: the bug of a VAT payer left on 'ttc').
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPglite } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { useSeedCostBasis, seedCatalog, seedCompany, type Role, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine } from './fixtures/invoicing.js';

let t: TestDb;
/** An argon2id-shaped hash (the onboarding function only checks the shape; same as test/company-seats.test.ts). */
const PW_HASH = ['argon2id', '19456', '2', '1', randomBytes(16).toString('hex'), randomBytes(32).toString('hex')].join('$');

// S4: seedCompany now seeds 'ht' like a real new company. These tests start from a 'ttc' company (the owner switches it,
// the numbers 9,33 vs 8,31 compare both bases, 'ttc' companies with VAT on sales): they seed 'ttc' explicitly. What a
// company gets WITHOUT being told is pinned by the raw INSERT test below (default 'ht') and by test/seed-basis.test.ts.
useSeedCostBasis('ttc');

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId });

async function basisOf(companyId: string): Promise<string> {
  const rows = await t.asAdmin((q) => q<{ b: string }>('SELECT cost_basis::text AS b FROM companies WHERE id = $1', [companyId]));
  return rows[0]!.b;
}

const setOnce = (who: UserCtx, event: string, basis: string | null) =>
  t.asUser(who, (q) => q<{ id: string }>('SELECT app.set_company_cost_basis_once($1::uuid, $2::app.cost_basis)::text AS id', [event, basis]));

const errOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
};

async function status(who: UserCtx): Promise<Record<string, unknown>> {
  const rows = await t.asUser(who, (q) => q<{ s: Record<string, unknown> }>('SELECT app.company_cost_basis_status() AS s'));
  return rows[0]!.s;
}

async function move(who: UserCtx, cat: SeededCatalog, type: 'opening' | 'receipt', qty: number, total: number, vat: number): Promise<string> {
  const rows = await t.asUser(who, (q) =>
    q<{ id: string }>(
      `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, $3::app.movement_type, $4::numeric, $5::bigint, 'test', NULL,
                                      NULL, now(), $6::bigint)::text AS id`,
      [cat.wood, cat.warehouse, type, qty, total, vat],
    ),
  );
  return rows[0]!.id;
}

async function woodCost(who: UserCtx, cat: SeededCatalog): Promise<{ qty: number; value: number; unit: string }> {
  const rows = await t.asUser(who, (q) =>
    q<{ qty: string; value: string; unit: string }>(
      `SELECT c.total_qty_base::text AS qty, c.total_value_centimes::text AS value, round(m.cmup_centimes)::text AS unit
         FROM item_costs c JOIN item_cmup m ON m.item_id = c.item_id WHERE c.item_id = $1`,
      [cat.wood],
    ),
  );
  return { qty: Number(rows[0]!.qty), value: Number(rows[0]!.value), unit: rows[0]!.unit };
}

describe('0727: a new company values its stock without VAT', () => {
  it("the column default is 'ht': a company inserted with its name only, and one made by the staff onboarding, are 'ht'", async () => {
    const def = await t.asAdmin((q) =>
      q<{ d: string }>(
        `SELECT column_default AS d FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'cost_basis'`,
      ),
    );
    expect(def[0]!.d).toMatch(/^'ht'/);
    const plain = await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO companies (name) VALUES ('Nouvelle Société Test') RETURNING id::text AS id`));
    expect(await basisOf(plain[0]!.id)).toBe('ht');
    const made = await t.asAdmin((q) =>
      q<{ id: string }>(
        `SELECT company_id::text AS id FROM app.admin_create_company_with_seats('Société Onboarding Test', 'Propriétaire Test', '+212600000701',
                                                                                'Employé Test', '+212600000702', $1, 7)`,
        [PW_HASH],
      ),
    );
    expect(await basisOf(made[0]!.id)).toBe('ht');
  });

  it('existing rows are not touched by 0727: a ttc company and an ht company keep their basis; only the default moves', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-0727-'));
    const db = await openPglite();
    try {
      for (const f of readdirSync(MIGRATIONS_DIR)) if (/^\d{4}_.*\.sql$/.test(f) && f < '0727') copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
      await migrate(db, dir);
      const old = await db.query<{ id: string }>(`INSERT INTO companies (name) VALUES ('Ancienne TTC') RETURNING id::text AS id`);
      const ht = await db.query<{ id: string }>(`INSERT INTO companies (name, cost_basis) VALUES ('Ancienne HT', 'ht') RETURNING id::text AS id`);
      expect((await db.query<{ b: string }>('SELECT cost_basis::text AS b FROM companies WHERE id = $1', [old[0]!.id]))[0]!.b).toBe('ttc');
      copyFileSync(join(MIGRATIONS_DIR, '0727_cost_basis_default_ht.sql'), join(dir, '0727_cost_basis_default_ht.sql'));
      expect(await migrate(db, dir)).toEqual(['0727']);
      const after = await db.query<{ name: string; b: string }>(
        'SELECT name, cost_basis::text AS b FROM companies WHERE id = ANY($1::uuid[]) ORDER BY name',
        [[old[0]!.id, ht[0]!.id]],
      );
      expect(after).toEqual([
        { name: 'Ancienne HT', b: 'ht' },
        { name: 'Ancienne TTC', b: 'ttc' },
      ]);
      const fresh = await db.query<{ b: string }>(`INSERT INTO companies (name) VALUES ('Après 0727') RETURNING cost_basis::text AS b`);
      expect(fresh[0]!.b).toBe('ht');
    } finally {
      await db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 240_000);
});

describe('0727: app.set_company_cost_basis_once (the owner question)', () => {
  let C: SeededCompany;
  let cat: SeededCatalog;

  beforeAll(async () => {
    C = await seedCompany(t, 'Question TVA'); // seeded as a pre-0727 company: 'ttc'
    cat = await seedCatalog(t, C.companyId);
  });

  it('owner only: admin, finance and office -> forbidden_role, nothing changes; a member of another company -> not_member', async () => {
    for (const role of ['admin', 'finance', 'office'] as const) {
      expect(await errOf(setOnce(ctx(C, role), randomUUID(), 'ht'))).toBe('forbidden_role');
    }
    const B = await seedCompany(t, 'Autre Société');
    expect(await errOf(setOnce({ userId: B.userIds.owner, companyId: C.companyId }, randomUUID(), 'ht'))).toBe('not_member');
    expect(await basisOf(C.companyId)).toBe('ttc');
  });

  it('a NULL basis or a NULL event -> invalid_event', async () => {
    expect(await errOf(setOnce(ctx(C, 'owner'), randomUUID(), null))).toBe('invalid_event');
    expect(await errOf(t.asUser(ctx(C, 'owner'), (q) => q(`SELECT app.set_company_cost_basis_once(NULL, 'ht')`)))).toBe('invalid_event');
  });

  it('before any movement the owner answers Oui -> ht; a replay returns the same id and changes nothing; other content on the same event -> invalid_event', async () => {
    const event = randomUUID();
    const first = await setOnce(ctx(C, 'owner'), event, 'ht');
    expect(first[0]!.id).toBe(C.companyId);
    expect(await basisOf(C.companyId)).toBe('ht');
    // the basis moves in between (another answer): the replay of the first event does not set it back
    await setOnce(ctx(C, 'owner'), randomUUID(), 'ttc');
    expect((await setOnce(ctx(C, 'owner'), event, 'ht'))[0]!.id).toBe(C.companyId);
    expect(await basisOf(C.companyId)).toBe('ttc');
    expect(await errOf(setOnce(ctx(C, 'owner'), event, 'ttc'))).toBe('invalid_event');
    await setOnce(ctx(C, 'owner'), randomUUID(), 'ht');
    expect(await basisOf(C.companyId)).toBe('ht');
  });

  it('the status says locked after the first movement; then any answer -> basis_locked (even the same one), no event kept', async () => {
    expect(await status(ctx(C, 'worker'))).toEqual({ costBasis: 'ht', locked: false, vatOnSales: false, ledgerLive: false, vatProrataBp: 10000 });
    await move(ctx(C, 'office'), cat, 'receipt', 10, 120000, 20000);
    expect(await status(ctx(C, 'worker'))).toMatchObject({ costBasis: 'ht', locked: true });
    const event = randomUUID();
    expect(await errOf(setOnce(ctx(C, 'owner'), event, 'ttc'))).toBe('basis_locked');
    expect(await errOf(setOnce(ctx(C, 'owner'), randomUUID(), 'ht'))).toBe('basis_locked');
    expect(await basisOf(C.companyId)).toBe('ht');
    const kept = await t.asAdmin((q) => q('SELECT 1 FROM client_events WHERE company_id = $1 AND client_event_id = $2', [C.companyId, event]));
    expect(kept).toEqual([]);
  });
});

describe('0727: the GA-01 case, unit cost 8,31 on ht and 9,33 on ttc', () => {
  it('49 worth 321,05 + 51 received at 10,00 HT / 12,00 TTC', async () => {
    const H = await seedCompany(t, 'Grossiste HT');
    const hCat = await seedCatalog(t, H.companyId);
    await setOnce(ctx(H, 'owner'), randomUUID(), 'ht');
    const T = await seedCompany(t, 'Grossiste TTC');
    const tCat = await seedCatalog(t, T.companyId);
    for (const [c, k] of [
      [H, hCat],
      [T, tCat],
    ] as const) {
      await move(ctx(c, 'office'), k, 'opening', 49, 32105, 0);
      await move(ctx(c, 'office'), k, 'receipt', 51, 61200, 10200);
    }
    expect(await woodCost(ctx(H, 'owner'), hCat)).toEqual({ qty: 100, value: 83105, unit: '831' });
    expect(await woodCost(ctx(T, 'owner'), tCat)).toEqual({ qty: 100, value: 93305, unit: '933' });
  });
});

describe('0727: app.company_cost_basis_status: VAT on sales', () => {
  it("a 'ttc' company with one posted invoice that charges VAT -> vatOnSales; the same on 'ht' -> false", async () => {
    const c = await seedInvoicing(t, 'Facture la TVA');
    const office = c.as('office');
    const reader = c.as('finance'); // finance holds ledger.view (and so vat.view)
    expect(await status(reader)).toMatchObject({ costBasis: 'ttc', vatOnSales: false, locked: false });
    const inv = await createInvoice(t, office, c.p.customer, [serviceLine(10000)]);
    // a draft does not count
    expect(await status(reader)).toMatchObject({ vatOnSales: false });
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, office, inv);
    expect(await status(reader)).toMatchObject({ costBasis: 'ttc', vatOnSales: true, locked: false });
    // S3: an accounting fact, told to the owner and ledger.view / vat.view holders only (the worker gets false)
    expect(await status(c.as('owner'))).toMatchObject({ vatOnSales: true });
    expect(await status(c.as('worker'))).toEqual({ costBasis: 'ttc', locked: false, vatOnSales: false, ledgerLive: false, vatProrataBp: 10000 });
    // the owner answers Oui (no movement yet: a service invoice moves no stock): the warning has no cause any more
    await setOnce(c.as('owner'), randomUUID(), 'ht');
    expect(await status(reader)).toMatchObject({ costBasis: 'ht', vatOnSales: false });
  });

  it('the prorata of the ledger settings is read (10000 when untouched)', async () => {
    const c = await seedCompany(t, 'Prorata');
    await t.asAdmin((q) =>
      q(
        `INSERT INTO ledger_settings (company_id, vat_prorata_bp) VALUES ($1, 8000)
         ON CONFLICT (company_id) DO UPDATE SET vat_prorata_bp = 8000`,
        [c.companyId],
      ),
    );
    expect(await status(ctx(c, 'owner'))).toMatchObject({ vatProrataBp: 8000, ledgerLive: false });
    expect(await status(ctx(c, 'finance'))).toMatchObject({ vatProrataBp: 8000 });
    // S3: not told to a member without ledger.view / vat.view
    expect(await status(ctx(c, 'worker'))).toMatchObject({ vatProrataBp: 10000 });
  });
});

describe('0727: a ledger switched on (live or paused) refuses the answer: ledger_live_basis', () => {
  it('an activation row (paused: live off) -> ledger_live_basis, basis unchanged, no event kept; the status says ledgerLive to the owner only', async () => {
    const c = await seedCompany(t, 'Grand livre en pause');
    await t.asAdmin((q) =>
      q(
        `INSERT INTO ledger_activations (company_id, books_start, recovers_vat, result, by) VALUES ($1, '2026-01-01', true, '{}'::jsonb, $2)`,
        [c.companyId, c.userIds.owner],
      ),
    );
    expect(await status(ctx(c, 'owner'))).toMatchObject({ ledgerLive: true, locked: false });
    expect(await status(ctx(c, 'worker'))).toMatchObject({ ledgerLive: false });
    const event = randomUUID();
    expect(await errOf(setOnce(ctx(c, 'owner'), event, 'ht'))).toBe('ledger_live_basis');
    expect(await basisOf(c.companyId)).toBe('ttc');
    const kept = await t.asAdmin((q) => q('SELECT 1 FROM client_events WHERE company_id = $1 AND client_event_id = $2', [c.companyId, event]));
    expect(kept).toEqual([]);
    // the owner check still comes first
    expect(await errOf(setOnce(ctx(c, 'admin'), randomUUID(), 'ht'))).toBe('forbidden_role');
  });
});
