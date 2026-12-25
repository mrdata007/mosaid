// Real concurrency check for the cost basis (0016/0017): app.set_company_cost_basis against the
// company's first app.post_stock_movement, on two connections. PGlite has one connection, so this
// runs only against a real Postgres (TEST_DATABASE_URL, see db/README.md Docker section).
//
// What must hold: the two never cross. One waits for the other, then either
//   - the setter went first  -> the receipt is valued on the NEW basis, or
//   - the receipt went first -> the setter gets basis_locked and the basis stays as it was.
// Never: a receipt valued on a basis that is then changed.
//
// Receipt: WOOD 10 for 120000 TTC, VAT 20000 -> value 120000 on 'ttc', 100000 on 'ht'.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCatalog, seedCompany, useSeedCostBasis, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

// These races start from an outside-VAT company (ttc) and switch it to ht (S4 seeds on ht).
useSeedCostBasis('ttc');

const url = process.env.TEST_DATABASE_URL;
const TOTAL = 120000;
const VAT = 20000;
const ROUNDS = 15;

describe.skipIf(!url)('cost basis vs first stock receipt on two connections (real Postgres)', () => {
  let t: TestDb;
  let setter: Db;
  let poster: Db;
  let setterPid: number;
  let posterPid: number;

  beforeAll(async () => {
    t = await createTestDb();
    setter = await openPg(t.url as string);
    poster = await openPg(t.url as string);
    setterPid = Number((await setter.query<{ p: number }>('SELECT pg_backend_pid() AS p'))[0]?.p);
    posterPid = Number((await poster.query<{ p: number }>('SELECT pg_backend_pid() AS p'))[0]?.p);
  });

  afterAll(async () => {
    await setter?.close();
    await poster?.close();
    await t?.db.close();
  });

  async function fresh(name: string): Promise<{ C: SeededCompany; cat: SeededCatalog }> {
    const C = await seedCompany(t, name);
    const cat = await seedCatalog(t, C.companyId);
    return { C, cat };
  }

  /** Opens a transaction on `c` as the company owner (same setup as asUser). */
  async function begin(c: Db, C: SeededCompany): Promise<void> {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true)`, [C.userIds.owner]);
    await c.query(`SELECT set_config('app.company_id', $1, true)`, [C.companyId]);
    await c.query(`SELECT set_config('app.device_id', '', true)`);
  }

  function setBasis(c: Db): Promise<unknown> {
    return c.query(`SELECT app.set_company_cost_basis('ht'::app.cost_basis)`);
  }

  function postReceipt(c: Db, cat: SeededCatalog): Promise<unknown> {
    return c.query(
      `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt'::app.movement_type, 10::numeric, $3::bigint, 'test', NULL,
         NULL, now(), $4::bigint)`,
      [cat.wood, cat.warehouse, TOTAL, VAT],
    );
  }

  /** Waits until backend `pid` is blocked on a lock (proves the second caller really waited). */
  async function waitUntilBlocked(pid: number): Promise<void> {
    for (let i = 0; i < 200; i++) {
      const rows = await t.db.query<{ w: string | null }>('SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid = $1', [
        pid,
      ]);
      if (rows[0]?.w === 'Lock') return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`backend ${pid} never waited on a lock`);
  }

  async function outcome(C: SeededCompany): Promise<{ basis: string; values: number[] }> {
    const b = await t.db.query<{ b: string }>('SELECT cost_basis::text AS b FROM companies WHERE id = $1', [C.companyId]);
    const m = await t.db.query<{ v: string }>(
      'SELECT value_centimes::text AS v FROM stock_movements WHERE company_id = $1',
      [C.companyId],
    );
    return { basis: String(b[0]?.b), values: m.map((r) => Number(r.v)) };
  }

  it('runs on a real server (version printed)', async () => {
    const v = await t.db.query<{ v: string }>(`SELECT current_setting('server_version') AS v`);
    console.log(`real Postgres server_version = ${v[0]?.v}`);
    expect(v[0]?.v).toBeTruthy();
  });

  it('setter first: the receipt waits, then is valued on the new basis (ht -> 100000)', async () => {
    const { C, cat } = await fresh('Course setter first');
    await begin(setter, C);
    await begin(poster, C);
    await setBasis(setter);
    const posting = postReceipt(poster, cat);
    await waitUntilBlocked(posterPid);
    await setter.exec('COMMIT');
    await posting;
    await poster.exec('COMMIT');
    expect(await outcome(C)).toEqual({ basis: 'ht', values: [TOTAL - VAT] });
  });

  it('receipt first: the setter waits, then gets basis_locked; basis stays ttc, value 120000', async () => {
    const { C, cat } = await fresh('Course receipt first');
    await begin(poster, C);
    await begin(setter, C);
    await postReceipt(poster, cat);
    const setting = setBasis(setter).then(
      () => 'ok',
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    await waitUntilBlocked(setterPid);
    await poster.exec('COMMIT');
    expect(await setting).toBe('basis_locked');
    await setter.exec('ROLLBACK');
    expect(await outcome(C)).toEqual({ basis: 'ttc', values: [TOTAL] });
  });

  // 0727: the owner's answer (app.set_company_cost_basis_once) keeps the same lock order: it never crosses a first
  // movement either, and a refused answer leaves no client event behind.
  it('0727 owner answer, receipt first: the answer waits, then basis_locked; basis ttc, value 120000, no event kept', async () => {
    const { C, cat } = await fresh('Course réponse reçue');
    const event = randomUUID();
    await begin(poster, C);
    await begin(setter, C);
    await postReceipt(poster, cat);
    const answering = setter.query(`SELECT app.set_company_cost_basis_once($1::uuid, 'ht'::app.cost_basis)`, [event]).then(
      () => 'ok',
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    await waitUntilBlocked(setterPid);
    await poster.exec('COMMIT');
    expect(await answering).toBe('basis_locked');
    await setter.exec('ROLLBACK');
    expect(await outcome(C)).toEqual({ basis: 'ttc', values: [TOTAL] });
    const kept = await t.db.query('SELECT 1 FROM client_events WHERE company_id = $1 AND client_event_id = $2', [C.companyId, event]);
    expect(kept).toEqual([]);
  });

  it('0727 owner answer first: the receipt waits, then is valued on the answered basis (ht -> 100000)', async () => {
    const { C, cat } = await fresh('Course réponse première');
    await begin(setter, C);
    await begin(poster, C);
    await setter.query(`SELECT app.set_company_cost_basis_once($1::uuid, 'ht'::app.cost_basis)`, [randomUUID()]);
    const posting = postReceipt(poster, cat);
    await waitUntilBlocked(posterPid);
    await setter.exec('COMMIT');
    await posting;
    await poster.exec('COMMIT');
    expect(await outcome(C)).toEqual({ basis: 'ht', values: [TOTAL - VAT] });
  });

  it(`${ROUNDS} free races: exactly one wins each time and the value always matches the final basis`, async () => {
    const seen = { setterWon: 0, receiptWon: 0 };
    for (let i = 0; i < ROUNDS; i++) {
      const { C, cat } = await fresh(`Course libre ${i}`);
      await begin(setter, C);
      await begin(poster, C);
      // Both fire at once. Each side ends its own transaction as soon as its call returns (the
      // loser is blocked until then): commit on success, roll back on error.
      const settle = (c: Db, call: Promise<unknown>): Promise<string> =>
        call.then(
          async () => {
            await c.exec('COMMIT');
            return 'ok';
          },
          async (e: unknown) => {
            await c.exec('ROLLBACK');
            return e instanceof Error ? e.message : String(e);
          },
        );
      const [s, p] = await Promise.all([settle(setter, setBasis(setter)), settle(poster, postReceipt(poster, cat))]);

      expect(p).toBe('ok'); // the receipt never fails
      const o = await outcome(C);
      if (s === 'ok') {
        expect(o).toEqual({ basis: 'ht', values: [TOTAL - VAT] });
        seen.setterWon++;
      } else {
        expect(s).toBe('basis_locked');
        expect(o).toEqual({ basis: 'ttc', values: [TOTAL] });
        seen.receiptWon++;
      }
    }
    console.log(`free races: setter won ${seen.setterWon}, receipt won ${seen.receiptWon}`);
    expect(seen.setterWon + seen.receiptWon).toBe(ROUNDS);
  });

  // 0728 (W3-A5): switch_cost_basis_to_ht_once locks companies FOR NO KEY UPDATE, serializing with post_stock_movement (FOR SHARE).
  it('0728 switch first: a racing receipt waits, then enters valued HT (no double VAT subtraction)', async () => {
    const { C, cat } = await fresh('Course switch premier');
    // Seed one pre-switch TTC receipt first (120000 TTC, 20000 VAT)
    await begin(poster, C);
    await postReceipt(poster, cat);
    await poster.exec('COMMIT');

    await begin(setter, C);
    await begin(poster, C);
    await setter.query(`SELECT app.switch_cost_basis_to_ht_once($1::uuid, 'yes')`, [randomUUID()]);
    const posting = postReceipt(poster, cat);
    await waitUntilBlocked(posterPid);
    await setter.exec('COMMIT');
    await posting;
    await poster.exec('COMMIT');

    // Final basis = ht; wood has 20 units worth 200000 (120000 - 20000 reval + 100000 post-switch receipt).
    const b = await t.db.query<{ b: string }>('SELECT cost_basis::text AS b FROM companies WHERE id = $1', [C.companyId]);
    const c = await t.db.query<{ q: string; v: string }>('SELECT total_qty_base::text AS q, total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [cat.wood]);
    expect(b[0]?.b).toBe('ht');
    expect({ q: Number(c[0]?.q), v: Number(c[0]?.v) }).toEqual({ q: 20, v: 200000 });
  });

  // 0730 (Phase 2 note): ledger_activate locks companies FOR NO KEY UPDATE first, serializing with set_company_cost_basis_once.
  it('0730 ledger_activate vs set_company_cost_basis_once: serialized on the company row lock', async () => {
    const { C } = await fresh('Course grand livre vs base');
    await begin(setter, C);
    await begin(poster, C);
    await setter.query(`SELECT app.set_company_cost_basis_once($1::uuid, 'ht'::app.cost_basis)`, [randomUUID()]);
    const activating = poster.query(`SELECT app.ledger_activate(date_trunc('month', app.today())::date, true, false)`);
    await waitUntilBlocked(posterPid);
    await setter.exec('COMMIT');
    await activating;
    await poster.exec('COMMIT');
    const b = await t.db.query<{ b: string }>('SELECT cost_basis::text AS b FROM companies WHERE id = $1', [C.companyId]);
    const live = await t.db.query<{ l: boolean }>('SELECT live AS l FROM ledger_settings WHERE company_id = $1', [C.companyId]);
    expect(b[0]?.b).toBe('ht');
    expect(live[0]?.l).toBe(true);
  });
});
