// The largest bank slip (500 cheques) with the books on, matched to its bank line in one request, on real PostgreSQL: well inside the
// 15 s the API leaves a request (api/src/executor.ts), one balanced entry per cheque. PGlite is several times slower: skipped there.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, type TestDb } from '../src/testing.js';
import { world } from './fixtures/vat-world.js';

const COUNT = 500;

describe.skipIf(!process.env.TEST_DATABASE_URL)('a slip of 500 cheques with the books on (real Postgres)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  }, 300_000);
  afterAll(async () => {
    await t?.db.close();
  });

  it('is matched in time, every cheque cleared and posted once', async () => {
    const w = await world(t);
    const [account, key] = [randomUUID(), randomUUID()];
    await t.asAdmin(async (q) => {
      await q('INSERT INTO company_file_keys(id,company_id,wrapped_key) VALUES ($1,$2,$3)', [key, w.company, 'test:' + Buffer.alloc(60).toString('base64')]);
      await q("INSERT INTO bank_accounts(company_id,id,label,bank_name,rib_key_id,rib_enc,rib_last4) VALUES ($1,$2,'Compte fictif','Banque fictive',$3,$4,'0000')",
        [w.company, account, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)])]);
    });
    const ids: string[] = [];
    await t.asUser(w.c.as('owner'), async (q) => {
      for (let i = 1; i <= COUNT; i++) {
        const [p] = await q<{ id: string }>("SELECT app.record_customer_payment($1,'cheque',$2,'2026-08-05',$3) AS id",
          [w.c.p.customer, 10_000 + i, JSON.stringify({ number: `GR-${i}`, bank_name: 'Banque fictive', drawer_name: 'Client fictif' })]);
        ids.push(p!.id);
      }
    });
    const total = 10_000 * COUNT + (COUNT * (COUNT + 1)) / 2;
    const [slip] = await w.owner<{ id: string }>('SELECT app.save_bank_deposit($1) AS id', [JSON.stringify({ payment_ids: ids })]);
    const timed = async (sql: string, args: unknown[]) => {
      const from = performance.now();
      await w.owner(sql, args);
      return Math.round(performance.now() - from);
    };
    const deposit = await timed("SELECT app.bank_deposit_done_once($1,$2,'2026-08-06') AS id", [randomUUID(), slip!.id]);
    const [statement] = await w.owner<{ id: string }>("SELECT app.bank_statement_grid_once($1,$2,'2026-08-01','2026-08-30',0,$3,$4) AS id",
      [randomUUID(), account, String(total), JSON.stringify([['2026-08-10', 'REM FICTIF', String(total), null]])]);
    const [line] = await w.owner<{ id: string }>('SELECT id FROM app.bank_lines($1)', [statement!.id]);
    const confirm = await timed('SELECT app.bank_confirm_once($1,$2,$3) AS id', [randomUUID(), line!.id, JSON.stringify([{ kind: 'deposit', id: slip!.id, amount: String(total), action: 'clear' }])]);
    process.stdout.write(`slip of ${COUNT} cheques: deposit ${deposit} ms, matched to the bank ${confirm} ms\n`);
    expect(await w.admin('SELECT status::text,count(*)::int AS n FROM payments WHERE id=ANY($1::uuid[]) GROUP BY 1', [ids])).toEqual([{ status: 'cleared', n: COUNT }]);
    expect(await w.admin("SELECT count(*)::int AS n FROM ledger_entries WHERE company_id=$1 AND source_type='payment' AND source_event LIKE 'status:%'", [w.company])).toEqual([{ n: 3 * COUNT }]);
    await expectLedgerClean(t, w.c.as('owner'));
    expect(Math.max(deposit, confirm)).toBeLessThan(7_500);
  }, 300_000);
});
