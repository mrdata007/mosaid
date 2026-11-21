// 0242 (REVIEW STOP: money): replay-safe wrappers confirm_expense_once, cancel_expense_once,
// create_cash_register_once, post_cash_movement_once, count_cash_once, set_bank_balance_once.
//   Same permission as the original (office: forbidden_role before the event), same event + same
//   content -> the first result and nothing written twice, other content or another kind -> invalid_event,
//   a failing original leaves no event behind. Results: the expense id, the register id, the movement id,
//   the bank balance entry id; count_cash_once with no difference stores the register id (no row).
// Hand-computed: opening 100000; expense 24000 in cash -> 76000; counted 75500 on a 76000 register
// -> difference -500 -> balance 75500; counted 75500 again -> no row.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let reg: string;
let category: string;

const as = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId });
const admin = (): UserCtx => as(A, 'admin');

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
async function count(sql: string, params: unknown[] = []): Promise<number> {
  return (await t.asAdmin((q) => q<{ n: number }>(sql, params)))[0]!.n;
}
async function balance(register: string): Promise<number> {
  const rows = await t.asAdmin((q) =>
    q<{ b: string }>('SELECT coalesce(sum(amount_centimes), 0)::text AS b FROM cash_movements WHERE register_id = $1', [register]),
  );
  return Number(rows[0]!.b);
}
const events = (kind: string): Promise<number> => count('SELECT count(*)::int AS n FROM client_events WHERE kind = $1', [kind]);

const propose = (fields: object): Promise<string> =>
  val<string>(as(A, 'driver'), 'SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS v', [randomUUID(), 'test/ticket.jpg', JSON.stringify(fields)]);
const FIELDS = () => ({
  total_centimes: 24000,
  vat_centimes: 4000,
  vat_rate_bp: 2000,
  expense_date: '2026-10-01',
  paid_from: 'cash',
  cash_register_id: reg,
  category_id: category,
});
const confirmOnce = (c: UserCtx, ev: string, id: string, f: object = FIELDS()): Promise<string> =>
  val<string>(c, 'SELECT app.confirm_expense_once($1, $2, $3::jsonb)::text AS v', [ev, id, JSON.stringify(f)]);
const cancelOnce = (c: UserCtx, ev: string, id: string, reason = 'doublon'): Promise<string> =>
  val<string>(c, 'SELECT app.cancel_expense_once($1, $2, $3)::text AS v', [ev, id, reason]);
const moveOnce = (c: UserCtx, ev: string, register: string, kind: string, amount: number, on = '2026-10-02'): Promise<string> =>
  val<string>(c, 'SELECT app.post_cash_movement_once($1, $2, $3, $4, $5::date, NULL)::text AS v', [ev, register, kind, amount, on]);
const countOnce = (c: UserCtx, ev: string, register: string, counted: number): Promise<string> =>
  val<string>(c, 'SELECT app.count_cash_once($1, $2, $3)::text AS v', [ev, register, counted]);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier EC-A');
  B = await seedCompany(t, 'Atelier EC-B');
  reg = await val<string>(admin(), `SELECT app.create_cash_register('Caisse')::text AS v`);
  await t.asUser(admin(), (q) => q(`SELECT app.post_cash_movement($1, 'opening', 100000, '2026-09-01')`, [reg]));
  category = (
    await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Carburant', 'icons/fuel.svg') RETURNING id::text AS id`, [A.companyId]),
    )
  )[0]!.id;
});
afterAll(async () => {
  await t.db.close();
});

describe('confirm_expense_once / cancel_expense_once', () => {
  it('confirms once: replay -> the expense id, one cash movement; other content / other kind -> invalid_event', async () => {
    const id = await propose({ total_centimes: 24000 });
    const ev = randomUUID();
    const before = await balance(reg);
    expect(await confirmOnce(admin(), ev, id)).toBe(id);
    expect(await balance(reg)).toBe(before - 24000);
    expect(await confirmOnce(admin(), ev, id)).toBe(id);
    expect(await balance(reg)).toBe(before - 24000);
    await expect(confirmOnce(admin(), ev, id, { ...FIELDS(), total_centimes: 24001 })).rejects.toThrow('invalid_event');
    await expect(cancelOnce(admin(), ev, id)).rejects.toThrow('invalid_event');
    // the same expense again with a NEW event: the original rule answers
    await expect(confirmOnce(admin(), randomUUID(), id)).rejects.toThrow('already_decided');
  });

  it('cancels once: replay -> the expense id, the cash reversed once', async () => {
    const id = await propose({ total_centimes: 1 });
    await confirmOnce(admin(), randomUUID(), id);
    const before = await balance(reg);
    const ev = randomUUID();
    expect(await cancelOnce(admin(), ev, id)).toBe(id);
    expect(await balance(reg)).toBe(before + 24000);
    expect(await cancelOnce(admin(), ev, id)).toBe(id);
    expect(await balance(reg)).toBe(before + 24000);
    await expect(cancelOnce(admin(), ev, id, 'autre')).rejects.toThrow('invalid_event');
    await expect(cancelOnce(admin(), randomUUID(), id)).rejects.toThrow('already_decided');
  });

  it('office (no expenses.confirm) -> forbidden_role; a failing original leaves no event; other company -> not_found', async () => {
    const id = await propose({ total_centimes: 1 });
    const ev = randomUUID();
    await expect(confirmOnce(as(A, 'office'), ev, id)).rejects.toThrow('forbidden_role');
    await expect(confirmOnce(admin(), ev, id, { paid_from: 'bank' })).rejects.toThrow('invalid_amount');
    expect(await count('SELECT count(*)::int AS n FROM client_events WHERE client_event_id = $1', [ev])).toBe(0);
    await expect(confirmOnce(as(B, 'admin'), randomUUID(), id)).rejects.toThrow('not_found');
    await expect(cancelOnce(as(A, 'office'), randomUUID(), id)).rejects.toThrow('forbidden_role');
    await expect(confirmOnce(admin(), randomUUID(), randomUUID())).rejects.toThrow('not_found');
  });
});

describe('cash wrappers', () => {
  it('create_cash_register_once: replay -> the same register, one row; other name -> invalid_event; office -> forbidden_role', async () => {
    const ev = randomUUID();
    const mk = (c: UserCtx, name: string, e = ev) => val<string>(c, 'SELECT app.create_cash_register_once($1, $2, NULL)::text AS v', [e, name]);
    const id = await mk(admin(), 'Caisse chantier');
    expect(await mk(admin(), 'Caisse chantier')).toBe(id);
    expect(await count(`SELECT count(*)::int AS n FROM cash_registers WHERE name = 'Caisse chantier' AND company_id = $1`, [A.companyId])).toBe(1);
    await expect(mk(admin(), 'Autre')).rejects.toThrow('invalid_event');
    await expect(mk(as(A, 'office'), 'X', randomUUID())).rejects.toThrow('forbidden_role');
    await expect(mk(admin(), '  ', randomUUID())).rejects.toThrow('invalid_event');
  });

  it('post_cash_movement_once: replay -> the same movement id, written once; wrong content / role / rule', async () => {
    const ev = randomUUID();
    const before = await balance(reg);
    const id = await moveOnce(admin(), ev, reg, 'to_bank', 10000);
    expect(await moveOnce(admin(), ev, reg, 'to_bank', 10000)).toBe(id);
    expect(await balance(reg)).toBe(before - 10000);
    expect(await count(`SELECT count(*)::int AS n FROM cash_movements WHERE id = $1 AND kind = 'to_bank'`, [id])).toBe(1);
    await expect(moveOnce(admin(), ev, reg, 'to_bank', 10001)).rejects.toThrow('invalid_event');
    await expect(moveOnce(as(A, 'office'), randomUUID(), reg, 'from_bank', 100)).rejects.toThrow('forbidden_role');
    await expect(moveOnce(admin(), randomUUID(), reg, 'to_bank', 99999999)).rejects.toThrow('insufficient_cash');
    await expect(moveOnce(admin(), randomUUID(), reg, 'to_bank', 0)).rejects.toThrow('invalid_amount');
    await expect(moveOnce(as(B, 'admin'), randomUUID(), reg, 'from_bank', 100)).rejects.toThrow('not_found');
  });

  it('count_cash_once: a difference stores the adjustment movement id; no difference stores the register id and writes no row', async () => {
    const r = await val<string>(admin(), `SELECT app.create_cash_register('Caisse comptage')::text AS v`);
    await t.asUser(admin(), (q) => q(`SELECT app.post_cash_movement($1, 'opening', 76000, '2026-09-01')`, [r]));
    const ev = randomUUID();
    const id = await countOnce(admin(), ev, r, 75500);
    expect(await balance(r)).toBe(75500);
    expect(await count(`SELECT count(*)::int AS n FROM cash_movements WHERE id = $1 AND kind = 'count_adjustment' AND amount_centimes = -500`, [id])).toBe(1);
    expect(await countOnce(admin(), ev, r, 75500)).toBe(id);
    expect(await count(`SELECT count(*)::int AS n FROM cash_movements WHERE register_id = $1 AND kind = 'count_adjustment'`, [r])).toBe(1);
    await expect(countOnce(admin(), ev, r, 75400)).rejects.toThrow('invalid_event');
    // no difference: the register id, no new row
    const ev2 = randomUUID();
    expect(await countOnce(admin(), ev2, r, 75500)).toBe(r);
    expect(await countOnce(admin(), ev2, r, 75500)).toBe(r);
    expect(await count(`SELECT count(*)::int AS n FROM cash_movements WHERE register_id = $1 AND kind = 'count_adjustment'`, [r])).toBe(1);
    await expect(countOnce(as(A, 'office'), randomUUID(), r, 1)).rejects.toThrow('forbidden_role');
    await expect(countOnce(admin(), randomUUID(), r, -1)).rejects.toThrow('invalid_amount');
    await expect(countOnce(as(B, 'admin'), randomUUID(), r, 1)).rejects.toThrow('not_found');
  });

  it('set_bank_balance_once: replay -> the same entry id, one row; other amount -> invalid_event; office -> forbidden_role', async () => {
    const ev = randomUUID();
    const set = (c: UserCtx, e: string, amount: number) => val<string>(c, `SELECT app.set_bank_balance_once($1, '2026-10-01', $2)::text AS v`, [e, amount]);
    const id = await set(admin(), ev, -5000);
    expect(await set(admin(), ev, -5000)).toBe(id);
    expect(await count('SELECT count(*)::int AS n FROM bank_balance_entries WHERE id = $1', [id])).toBe(1);
    await expect(set(admin(), ev, 5000)).rejects.toThrow('invalid_event');
    await expect(set(as(A, 'office'), randomUUID(), 1)).rejects.toThrow('forbidden_role');
  });

  it('the kinds are recorded in client_events', async () => {
    for (const k of ['expense_confirm', 'expense_cancel', 'cash_register_create', 'cash_move', 'cash_count', 'bank_balance_set']) {
      expect(await events(k)).toBeGreaterThan(0);
    }
  });
});
