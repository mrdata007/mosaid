// PG16 real concurrency check for migration 1162 (Gate 2, MONEY - Fable review):
// app.set_invoice_start_number against the company's first app.post_invoice on two real connections.
// PGlite has one connection, so this runs only against a real Postgres (TEST_DATABASE_URL).
//
// Invariant: concurrent post_invoice + set_invoice_start_number can NEVER produce a 1 -> N gap:
//   - If post_invoice acquires document_counters first -> set_invoice_start_number blocks on the PK lock,
//     then sees the committed invoice on its post-upsert EXISTS check and raises already_decided;
//     invoices get 1, 2 (counter = 2).
//   - If set_invoice_start_number acquires document_counters first -> post_invoice blocks on the PK lock,
//     then increments N-1 -> N; invoices get N, N+1 (counter = N+1).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;
const START = 413;
const ROUNDS = 8;

describe.skipIf(!url)('set_invoice_start_number vs first post_invoice on two connections (real Postgres)', () => {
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

  async function freshWithTwoDrafts(name: string): Promise<{ c: InvoicingCo; d1: string; d2: string }> {
    const c = await seedInvoicing(t, name);
    const d1 = await createInvoice(t, c.as('owner'), c.p.customer, [serviceLine(10000, 'Facture 1')], '2025-06-01');
    const d2 = await createInvoice(t, c.as('owner'), c.p.customer, [serviceLine(10000, 'Facture 2')], '2025-06-02');
    await approveInvoiceText(t, c, d1);
    return { c, d1, d2 };
  }

  async function beginAsOwner(conn: Db, c: InvoicingCo): Promise<void> {
    await conn.exec('BEGIN');
    await conn.exec('SET LOCAL ROLE app_user');
    await conn.query(`SELECT set_config('app.user_id', $1, true)`, [c.co.userIds.owner]);
    await conn.query(`SELECT set_config('app.company_id', $1, true)`, [c.co.companyId]);
    await conn.query(`SELECT set_config('app.device_id', '', true)`);
  }

  async function waitUntilBlocked(pid: number): Promise<void> {
    for (let i = 0; i < 200; i++) {
      const rows = await t.db.query<{ w: string | null }>('SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid = $1', [pid]);
      if (rows[0]?.w === 'Lock') return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`backend ${pid} never waited on a lock`);
  }

  async function counterOf(companyId: string, year: number): Promise<number | null> {
    const rows = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT last_number AS n FROM public.document_counters WHERE company_id = $1 AND doc_type = 'sales_invoice' AND year = $2`, [
        companyId,
        year,
      ]),
    );
    return rows[0]?.n ?? null;
  }

  it('poster first (uncommitted) -> setter blocks on counter lock, then rolls back with already_decided; next invoice is 2 (no 1 -> 413 gap)', async () => {
    const { c, d1, d2 } = await freshWithTwoDrafts('Race Poster First');
    await beginAsOwner(poster, c);
    await beginAsOwner(setter, c);

    // Poster takes number 1 and holds the document_counters PK lock without committing yet
    const posted1 = await poster.query<{ n: number }>('SELECT app.post_invoice($1) AS n', [d1]);
    expect(Number(posted1[0]?.n)).toBe(1);

    // Setter tries to set start number 413 -> must block on poster's counter lock
    const setterPromise = setter
      .query(`SELECT app.set_invoice_start_number(2025, $1, 'invoice')`, [START])
      .then(() => ({ ok: true as const }))
      .catch((err) => ({ ok: false as const, message: err instanceof Error ? err.message : String(err) }));
    await waitUntilBlocked(setterPid);

    // Poster commits invoice #1; setter wakes up, sees committed invoice on post-upsert EXISTS, raises already_decided
    await poster.exec('COMMIT');
    const setResult = await setterPromise;
    await setter.exec('ROLLBACK');

    expect(setResult).toEqual({ ok: false, message: expect.stringContaining('already_decided') });
    expect(await counterOf(c.co.companyId, 2025)).toBe(1);

    // Second invoice MUST get 2, never 413
    expect(await postInvoice(t, c.as('owner'), d2)).toBe(2);
    expect(await counterOf(c.co.companyId, 2025)).toBe(2);
  });

  it('setter first (uncommitted) -> poster blocks on counter lock, then takes 413; next invoice is 414 (no gap)', async () => {
    const { c, d1, d2 } = await freshWithTwoDrafts('Race Setter First');
    await beginAsOwner(setter, c);
    await beginAsOwner(poster, c);

    // Setter inserts last_number = 412 and holds the document_counters PK lock without committing yet
    await setter.query(`SELECT app.set_invoice_start_number(2025, $1, 'invoice')`, [START]);

    // Poster tries to post d1 -> must block on setter's counter lock
    const posterPromise = poster
      .query<{ n: number }>('SELECT app.post_invoice($1) AS n', [d1])
      .then((rows) => Number(rows[0]?.n));
    await waitUntilBlocked(posterPid);

    await setter.exec('COMMIT');
    const n1 = await posterPromise;
    await poster.exec('COMMIT');

    expect(n1).toBe(START);
    expect(await postInvoice(t, c.as('owner'), d2)).toBe(START + 1);
    expect(await counterOf(c.co.companyId, 2025)).toBe(START + 1);
  });

  it(`${ROUNDS} parallel races never produce a 1 -> ${START} gap`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const { c, d1, d2 } = await freshWithTwoDrafts(`Race Parallel ${i}`);
      await Promise.all([beginAsOwner(poster, c), beginAsOwner(setter, c)]);

      const [postRes, setRes] = await Promise.all([
        poster
          .query<{ n: number }>('SELECT app.post_invoice($1) AS n', [d1])
          .then(async (rows) => {
            await poster.exec('COMMIT');
            return { ok: true as const, n: Number(rows[0]?.n) };
          })
          .catch(async (err) => {
            await poster.exec('ROLLBACK');
            return { ok: false as const, message: err instanceof Error ? err.message : String(err) };
          }),
        setter
          .query(`SELECT app.set_invoice_start_number(2025, $1, 'invoice')`, [START])
          .then(async () => {
            await setter.exec('COMMIT');
            return { ok: true as const };
          })
          .catch(async (err) => {
            await setter.exec('ROLLBACK');
            return { ok: false as const, message: err instanceof Error ? err.message : String(err) };
          }),
      ]);

      expect(postRes.ok).toBe(true);
      const n1 = postRes.ok ? postRes.n : -1;
      const n2 = await postInvoice(t, c.as('owner'), d2);

      if (setRes.ok) {
        expect([n1, n2]).toEqual([START, START + 1]);
        expect(await counterOf(c.co.companyId, 2025)).toBe(START + 1);
      } else {
        expect(setRes.message).toContain('already_decided');
        expect([n1, n2]).toEqual([1, 2]);
        expect(await counterOf(c.co.companyId, 2025)).toBe(2);
      }
    }
  });
});
