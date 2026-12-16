import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';

let db: TestDb;
let a: SeededCompany;
let b: SeededCompany;
let debit: string;
let credit: string;
const as = (c: SeededCompany, role: Role = 'owner'): UserCtx => ({ companyId: c.companyId, userId: c.userIds[role] });
async function account(c: SeededCompany, code: string) {
  return (await db.asUser(as(c), q => q<{id: string}>(
    'SELECT id FROM ledger_accounts WHERE company_id = $1 AND code = $2', [c.companyId, code],
  )))[0]!.id;
}

beforeAll(async () => {
  db = await createTestDb();
  a = await seedCompany(db, 'OD A');
  b = await seedCompany(db, 'OD B');
  await ledgerOn(db, a.companyId);
  await ledgerOn(db, b.companyId);
  debit = await account(a, '61254');
  credit = await account(a, '61251');
}, 600_000);
afterAll(async () => { await db?.db.close(); });

async function draft(ctx: UserCtx, key: string | null, amount = 12345, dr = debit, date = '2025-01-03') {
  const rows = await db.asUser(ctx, q => q<{id: string}>(
    'SELECT app.ledger_od_draft_once($1,$2,$3,$4,$5) AS id', [key, date, dr, credit, amount],
  ));
  return rows[0]!.id;
}
const list = (ctx: UserCtx) => db.asUser(ctx, q => q('SELECT id, amount_centimes::text AS amount FROM ledger_od_drafts'));

it('replays the draft without posting and isolates it from other companies and non-accountants', async () => {
  const key = randomUUID();
  const id = await draft(as(a), key);
  await db.db.exec(readFileSync(new URL('../migrations/1553_ledger_od_draft_once.sql', import.meta.url), 'utf8'));
  expect(await draft(as(a), key)).toBe(id);
  expect(await db.asUser(as(a), q => q(
    "SELECT user_id::text AS actor FROM audit_log WHERE company_id=$1 AND table_name='ledger_od_drafts' AND row_id=$2",
    [a.companyId, id],
  ))).toEqual([{ actor: a.userIds.owner }]);
  await expect(draft(as(a), key, 23456)).rejects.toThrow('invalid_event');
  await expect(draft(as(a, 'office'), key)).rejects.toThrow();
  expect(await list(as(a))).toEqual([{ id, amount: '12345' }]);
  expect(await list(as(b))).toEqual([]);
  expect(await list(as(a, 'office'))).toEqual([]);
  expect(await db.asUser(as(a), q => q('SELECT id FROM ledger_entries WHERE company_id = $1', [a.companyId]))).toEqual([]);
  await expect(db.asUser(as(a), q => q('UPDATE ledger_od_drafts SET amount_centimes = 1 WHERE id = $1', [id]))).rejects.toThrow();
});

it('rejects foreign, identical and non-expense accounts', async () => {
  for (const id of [await account(b, '61254'), credit, await account(a, '3421')]) {
    await expect(draft(as(a), randomUUID(), 100, id)).rejects.toThrow('invalid_event');
  }
});
it('requires a key, positive amount and open period inside active books', async () => {
  await expect(draft(as(a), null)).rejects.toThrow('invalid_event');
  await expect(draft(as(a), randomUUID(), 0)).rejects.toThrow('invalid_amount');
  await expect(draft(as(a), randomUUID(), 100, debit, '2024-12-31')).rejects.toThrow('invalid_transition');
  await lockPeriodForTest(db, a.companyId, 2025, 6);
  await expect(draft(as(a), randomUUID(), 100, debit, '2025-06-02')).rejects.toThrow('period_locked');
});
