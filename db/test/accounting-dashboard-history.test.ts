import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let db: TestDb;
let today: string;
type Position = { asOf: string; cashCentimes: string | null; bankCentimes: string | null; bankAsOf: string | null };

const user = (c: SeededCompany, role: Role = 'owner') =>
  ({ companyId: c.companyId, userId: c.userIds[role], deviceId: c.deviceId });
const run = <T>(c: SeededCompany, sql: string, values: unknown[] = [], role: Role = 'owner') =>
  db.asUser(user(c, role), (q) => q<T>(sql, values));
const daysAgo = (n: number) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
const manual = (c: SeededCompany, age: number, amount: string) =>
  run(c, 'SELECT app.set_bank_balance($1::date, $2::bigint)', [daysAgo(age), amount]);
const current = async (c: SeededCompany) => {
  const [row] = await run<Omit<Position, 'asOf'>>(c, `
    SELECT cash_centimes::text AS "cashCentimes", bank_centimes::text AS "bankCentimes", bank_as_of::text AS "bankAsOf"
      FROM app.cash_position_detail()`);
  return row!;
};

const history = async (c: SeededCompany, role: Role = 'owner') =>
  (await run<{ positions: Position[] }>(c, 'SELECT app.accounting_cash_history() AS positions', [], role))[0]!.positions;

beforeAll(async () => {
  db = await createTestDb();
  const seed = await seedCompany(db, 'TEST clock');
  today = (await run<{ d: string }>(seed, 'SELECT app.today()::text AS d'))[0]!.d;
});
afterAll(async () => { await db?.db.close(); });

async function accounts(c: SeededCompany) {
  const key = randomUUID();
  await db.asAdmin((q) => q('INSERT INTO public.company_file_keys(id, company_id, wrapped_key) VALUES ($1, $2, $3)',
    [key, c.companyId, 'test:' + Buffer.alloc(60).toString('base64')]));
  const add = async (label: string) => {
    const id = randomUUID();
    await run(c, 'SELECT app.bank_account_add_once($1, $2, $3, $4, $5, $6, $7, $8)', [
      randomUUID(), id, label, 'TEST Banque', key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)]), '1234', 'a'.repeat(64),
    ]);
    return id;
  };
  return [await add('TEST principal'), await add('TEST secondaire')] as const;
}

async function closing(c: SeededCompany, account: string, age: number, amount: string, balanced = true) {
  const day = daysAgo(age);
  const grid = [[day, 'TEST VIREMENT', amount, amount]];
  await run(c, 'SELECT app.bank_statement_grid_once($1, $2, $3::date, $3::date, 0, $4, $5::jsonb)',
    [randomUUID(), account, day, balanced ? amount : '999999', JSON.stringify(grid)]);
}

describe('Accounting dashboard and cash position', () => {
  it('includes dated cash flows across registers, keeping manual balances signed and exact', async () => {
    const c = await seedCompany(db, 'TEST dated');
    const register = async (name: string) =>
      (await run<{ id: string }>(c, 'SELECT app.create_cash_register($1)::text AS id', [name]))[0]!.id;
    const move = (r: string, kind: string, amount: number, age: number) =>
      run(c, 'SELECT app.post_cash_movement($1, $2, $3, $4::date)', [r, kind, amount, daysAgo(age)]);
    const r = await register('TEST A');
    await move(r, 'opening', 10000, 28);
    await move(r, 'to_bank', 10000, 21);
    await move(await register('TEST B'), 'opening', 400, 6);
    await move(r, 'from_bank', 600, 0);
    await manual(c, 7, '-50');
    await manual(c, 20, '0');
    expect(await current(c)).toEqual({ cashCentimes: '1000', bankCentimes: '-50', bankAsOf: daysAgo(7) });
    const points = await history(c, 'office');
    expect(points.map((p) => p.asOf)).toEqual([35, 28, 21, 14, 7, 0].map(daysAgo));
    expect(points.map((p) => p.cashCentimes)).toEqual([null, '10000', '0', '0', '0', '1000']);
    expect(points.map((p) => p.bankCentimes)).toEqual([null, null, null, '0', '-50', '-50']);
    expect(points.map((p) => p.bankAsOf)).toEqual([null, null, null, daysAgo(20), daysAgo(7), daysAgo(7)]);
    expect(points[5]).toEqual({ asOf: today, ...await current(c) });
    await expect(history(c, 'worker')).rejects.toThrow('forbidden_role');
    const b = await seedCompany(db, 'TEST isolated');
    expect(await history(b)).toEqual([35, 28, 21, 14, 7, 0].map((age) => ({
      asOf: daysAgo(age), cashCentimes: null, bankCentimes: null, bankAsOf: null,
    })));
  });

  it('waits for complete bank coverage and compares the oldest covered day to the manual balance', async () => {
    const c = await seedCompany(db, 'TEST bank coverage');
    const [first, second] = await accounts(c);
    await manual(c, 30, '7500');
    await closing(c, first, 22, '1100');
    expect(await current(c)).toMatchObject({ bankCentimes: '7500', bankAsOf: daysAgo(30) });
    await closing(c, second, 16, '2600');
    await closing(c, first, 4, '90', false);
    expect(await current(c)).toMatchObject({ bankCentimes: '3700', bankAsOf: daysAgo(22) });
    const points = await history(c);
    expect(points.map((p) => p.bankCentimes)).toEqual([null, '7500', '7500', '3700', '3700', '3700']);
    expect(points.map((p) => p.bankAsOf)).toEqual([null, ...[30, 30, 22, 22, 22].map(daysAgo)]);
    expect(points.every((p) => p.cashCentimes === null)).toBe(true);
    await manual(c, 22, '9500');
    expect(await current(c)).toMatchObject({ bankCentimes: '9500', bankAsOf: daysAgo(22) });
    expect((await history(c)).map((p) => p.bankCentimes)).toEqual([null, '7500', '9500', '9500', '9500', '9500']);
  });
});
