// Plan 3 Task 11: cash register ledger (append-only) and the manual bank balance (phase 1a, spec §6.13).
//   Balance of a register = sum of its cash_movements. app._post_cash (internal) locks the register;
//   a balance below 0 -> insufficient_cash. Manual moves: opening (once per register), to_bank,
//   from_bank (amount typed positive). count_cash writes the difference as a count_adjustment.
//   cash.view reads, cash.manage writes. Fixed past dates.
//
// Hand-computed: opening 100000; to_bank 30000 -> 70000; to_bank 80000 -> refused (would be -10000);
// counted 69500 -> difference -500 -> balance 69500.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let reg: string;

const as = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId });

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const move = (c: UserCtx, register: string, kind: string, amount: number, on = '2026-10-01'): Promise<string> =>
  val<string>(c, 'SELECT app.post_cash_movement($1, $2, $3, $4::date)::text AS v', [register, kind, amount, on]);

async function balance(register: string): Promise<number> {
  const rows = await t.asAdmin((q) =>
    q<{ b: string }>('SELECT coalesce(sum(amount_centimes), 0)::text AS b FROM cash_movements WHERE register_id = $1', [register]),
  );
  return Number(rows[0]!.b);
}

async function ledger(register: string): Promise<{ kind: string; amount: number }[]> {
  const rows = await t.asAdmin((q) =>
    q<{ kind: string; amount: string }>('SELECT kind, amount_centimes::text AS amount FROM cash_movements WHERE register_id = $1 ORDER BY seq', [
      register,
    ]),
  );
  return rows.map((r) => ({ kind: r.kind, amount: Number(r.amount) }));
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  reg = await val<string>(as(A, 'admin'), `SELECT app.create_cash_register('Caisse atelier', 'test/caisse.jpg')::text AS v`);
});

afterAll(async () => {
  await t.db.close();
});

describe('cash register ledger', () => {
  it('opening 100000 -> balance 100000; a second opening -> already_decided', async () => {
    await move(as(A, 'admin'), reg, 'opening', 100000);
    expect(await balance(reg)).toBe(100000);
    await expect(move(as(A, 'admin'), reg, 'opening', 5000)).rejects.toThrow('already_decided');
    expect(await balance(reg)).toBe(100000);
  });

  it('to_bank 30000 -> 70000; to_bank 80000 -> insufficient_cash, balance unchanged', async () => {
    await move(as(A, 'admin'), reg, 'to_bank', 30000);
    expect(await balance(reg)).toBe(70000);
    await expect(move(as(A, 'admin'), reg, 'to_bank', 80000)).rejects.toThrow('insufficient_cash');
    expect(await balance(reg)).toBe(70000);
    expect(await ledger(reg)).toEqual([
      { kind: 'opening', amount: 100000 },
      { kind: 'to_bank', amount: -30000 },
    ]);
  });

  it('count_cash(69500) -> -500, one count_adjustment of -500, balance 69500; again -> 0, no new row', async () => {
    expect(Number(await val<string>(as(A, 'admin'), 'SELECT app.count_cash($1, 69500)::text AS v', [reg]))).toBe(-500);
    expect(await balance(reg)).toBe(69500);
    expect(Number(await val<string>(as(A, 'admin'), 'SELECT app.count_cash($1, 69500)::text AS v', [reg]))).toBe(0);
    expect((await ledger(reg)).filter((m) => m.kind === 'count_adjustment')).toEqual([{ kind: 'count_adjustment', amount: -500 }]);
    expect((await ledger(reg)).length).toBe(3);
  });

  it('the view cash_register_balances gives the balance', async () => {
    const rows = await t.asUser(as(A, 'office'), (q) =>
      q<{ b: string }>('SELECT balance_centimes::text AS b FROM cash_register_balances WHERE register_id = $1', [reg]),
    );
    expect(rows).toEqual([{ b: '69500' }]);
  });

  it('bad input: unknown kind -> invalid_event; amount 0 / negative -> invalid_amount; future date -> invalid_date; count below 0 -> invalid_amount', async () => {
    await expect(move(as(A, 'admin'), reg, 'expense', 100)).rejects.toThrow('invalid_event');
    await expect(move(as(A, 'admin'), reg, 'count_adjustment', 100)).rejects.toThrow('invalid_event');
    await expect(move(as(A, 'admin'), reg, 'from_bank', 0)).rejects.toThrow('invalid_amount');
    await expect(move(as(A, 'admin'), reg, 'from_bank', -100)).rejects.toThrow('invalid_amount');
    await expect(move(as(A, 'admin'), reg, 'from_bank', 100, '2999-01-01')).rejects.toThrow('invalid_date');
    await expect(t.asUser(as(A, 'admin'), (q) => q('SELECT app.count_cash($1, -1)', [reg]))).rejects.toThrow('invalid_amount');
    expect(await balance(reg)).toBe(69500);
  });

  it('as app_owner: update / delete cash_movements -> immutable_row; bank_balance_entries too', async () => {
    await t.asUser(as(A, 'admin'), (q) => q(`SELECT app.set_bank_balance('2026-10-15', 100)`));
    for (const sql of [
      'UPDATE cash_movements SET amount_centimes = amount_centimes + 1 WHERE register_id = $1',
      'DELETE FROM cash_movements WHERE register_id = $1',
      'UPDATE bank_balance_entries SET amount_centimes = 1 WHERE company_id = (SELECT company_id FROM cash_registers WHERE id = $1)',
      'DELETE FROM bank_balance_entries WHERE company_id = (SELECT company_id FROM cash_registers WHERE id = $1)',
    ]) {
      await expect(
        t.asAdmin(async (q) => {
          await q('SET LOCAL ROLE app_owner');
          await q(sql, [reg]);
        }),
      ).rejects.toThrow('immutable_row');
    }
    expect(await balance(reg)).toBe(69500);
  });
});

describe('manual bank balance and cash position', () => {
  it("set_bank_balance('2026-11-01', 18200000) -> cash_position = (69500, 18200000, 2026-11-01)", async () => {
    await t.asUser(as(A, 'admin'), (q) => q(`SELECT app.set_bank_balance('2026-11-01', 18200000)`));
    const rows = await t.asUser(as(A, 'office'), (q) =>
      q<{ cash: string; bank: string; d: string }>(
        'SELECT cash_centimes::text AS cash, bank_centimes::text AS bank, bank_as_of::text AS d FROM app.cash_position()',
      ),
    );
    expect(rows).toEqual([{ cash: '69500', bank: '18200000', d: '2026-11-01' }]);
  });

  it('an older entry typed later does not replace the newest date; future date -> invalid_date; NULL amount -> invalid_amount', async () => {
    await t.asUser(as(A, 'admin'), (q) => q(`SELECT app.set_bank_balance('2026-10-20', 5)`));
    const rows = await t.asUser(as(A, 'admin'), (q) =>
      q<{ bank: string; d: string }>('SELECT bank_centimes::text AS bank, bank_as_of::text AS d FROM app.cash_position()'),
    );
    expect(rows).toEqual([{ bank: '18200000', d: '2026-11-01' }]);
    await expect(t.asUser(as(A, 'admin'), (q) => q(`SELECT app.set_bank_balance('2999-01-01', 5)`))).rejects.toThrow('invalid_date');
    await expect(t.asUser(as(A, 'admin'), (q) => q(`SELECT app.set_bank_balance('2026-10-20', NULL)`))).rejects.toThrow('invalid_amount');
  });

  it('a company without registers or bank entries -> (0, NULL, NULL)', async () => {
    const rows = await t.asUser(as(B, 'owner'), (q) =>
      q<{ cash: string; bank: string | null; d: string | null }>(
        'SELECT cash_centimes::text AS cash, bank_centimes::text AS bank, bank_as_of::text AS d FROM app.cash_position()',
      ),
    );
    expect(rows).toEqual([{ cash: '0', bank: null, d: null }]);
  });
});

describe('access', () => {
  it('office reads the register and the balance; post_cash_movement / count_cash / set_bank_balance / create -> forbidden_role', async () => {
    const office = as(A, 'office');
    expect((await t.asUser(office, (q) => q('SELECT id FROM cash_registers'))).length).toBe(1);
    expect((await t.asUser(office, (q) => q('SELECT id FROM cash_movements'))).length).toBe(3);
    await expect(move(office, reg, 'from_bank', 100)).rejects.toThrow('forbidden_role');
    await expect(t.asUser(office, (q) => q('SELECT app.count_cash($1, 0)', [reg]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(office, (q) => q(`SELECT app.set_bank_balance('2026-10-01', 1)`))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(office, (q) => q(`SELECT app.create_cash_register('X')`))).rejects.toThrow('forbidden_role');
  });

  it('worker: 0 rows in the three tables and the view; cash_position -> forbidden_role', async () => {
    const worker = as(A, 'worker');
    for (const table of ['cash_registers', 'cash_movements', 'bank_balance_entries', 'cash_register_balances']) {
      expect([table, (await t.asUser(worker, (q) => q(`SELECT * FROM ${table}`))).length]).toEqual([table, 0]);
    }
    await expect(t.asUser(worker, (q) => q('SELECT * FROM app.cash_position()'))).rejects.toThrow('forbidden_role');
  });

  it("B's admin on A's register -> not_found; B sees none of A's rows; A's ledger unchanged", async () => {
    const bAdmin = as(B, 'admin');
    await expect(move(bAdmin, reg, 'from_bank', 100)).rejects.toThrow('not_found');
    await expect(t.asUser(bAdmin, (q) => q('SELECT app.count_cash($1, 0)', [reg]))).rejects.toThrow('not_found');
    expect((await t.asUser(as(B, 'owner'), (q) => q('SELECT id FROM cash_movements'))).length).toBe(0);
    expect((await t.asUser(as(B, 'owner'), (q) => q('SELECT id FROM cash_registers'))).length).toBe(0);
    expect(await balance(reg)).toBe(69500);
  });

  it('a register name is required; an inactive register takes no movement (invalid_event)', async () => {
    await expect(t.asUser(as(A, 'admin'), (q) => q(`SELECT app.create_cash_register('  ')`))).rejects.toThrow('invalid_event');
    const r2 = await val<string>(as(A, 'admin'), `SELECT app.create_cash_register('Caisse 2')::text AS v`);
    await t.asAdmin((q) => q('UPDATE cash_registers SET active = false WHERE id = $1', [r2]));
    await expect(move(as(A, 'admin'), r2, 'opening', 100)).rejects.toThrow('invalid_event');
  });
});

describe('create_cash_register_once (0400)', () => {
  it('admin creates register, writes audit_log, replays idempotently, rejects conflicts and bad input', async () => {
    const ev = '11111111-1111-4111-8111-111111111111';
    const photo = 'file:22222222-2222-4222-8222-222222222222';
    const id1 = await val<string>(
      as(A, 'admin'),
      'SELECT app.create_cash_register_once($1::uuid, $2::text, $3::text)::text AS v',
      [ev, '  Caisse showroom  ', photo],
    );
    // Same event & same trimmed payload -> same id, still 1 row
    const id2 = await val<string>(
      as(A, 'admin'),
      'SELECT app.create_cash_register_once($1::uuid, $2::text, $3::text)::text AS v',
      [ev, 'Caisse showroom', ` ${photo} `],
    );
    expect(id2).toBe(id1);

    const rows = await t.asAdmin((q) =>
      q<{ id: string; name: string; photo_path: string | null }>(
        'SELECT id::text, name, photo_path FROM cash_registers WHERE id = $1',
        [id1],
      ),
    );
    expect(rows).toEqual([{ id: id1, name: 'Caisse showroom', photo_path: photo }]);

    const audit = await t.asAdmin((q) =>
      q<{ action: string; user_id: string }>(
        `SELECT action, user_id::text FROM audit_log WHERE table_name = 'cash_registers' AND row_id = $1`,
        [id1],
      ),
    );
    expect(audit).toEqual([{ action: 'insert', user_id: A.userIds.admin }]);

    // Same event, different name or photo -> invalid_event
    await expect(
      val<string>(as(A, 'admin'), 'SELECT app.create_cash_register_once($1::uuid, $2::text, $3::text)::text AS v', [
        ev,
        'Autre caisse',
        photo,
      ]),
    ).rejects.toThrow('invalid_event');
    await expect(
      val<string>(as(A, 'admin'), 'SELECT app.create_cash_register_once($1::uuid, $2::text, $3::text)::text AS v', [
        ev,
        'Caisse showroom',
        null,
      ]),
    ).rejects.toThrow('invalid_event');

    // Blank name, > 120 chars, NULL event -> invalid_event
    await expect(
      val<string>(as(A, 'admin'), 'SELECT app.create_cash_register_once($1::uuid, $2::text)::text AS v', [
        '33333333-3333-4333-8333-333333333333',
        '   ',
      ]),
    ).rejects.toThrow('invalid_event');
    await expect(
      val<string>(as(A, 'admin'), 'SELECT app.create_cash_register_once($1::uuid, $2::text)::text AS v', [
        '33333333-3333-4333-8333-333333333334',
        'x'.repeat(121),
      ]),
    ).rejects.toThrow('invalid_event');
    await expect(
      val<string>(as(A, 'admin'), 'SELECT app.create_cash_register_once(NULL, $1::text)::text AS v', ['Valide']),
    ).rejects.toThrow('invalid_event');

    // Non-cash.manage roles -> forbidden_role
    for (const role of ['office', 'worker'] as const) {
      await expect(
        val<string>(as(A, role), 'SELECT app.create_cash_register_once($1::uuid, $2::text)::text AS v', [
          '44444444-4444-4444-8444-444444444444',
          'Refusee',
        ]),
      ).rejects.toThrow('forbidden_role');
    }

    // Cross-company isolation: B can reuse the same clientEventId and gets its own register
    const bId = await val<string>(
      as(B, 'admin'),
      'SELECT app.create_cash_register_once($1::uuid, $2::text)::text AS v',
      [ev, 'Caisse B'],
    );
    expect(bId).not.toBe(id1);
    const bRegs = await t.asUser(as(B, 'admin'), (q) => q<{ id: string }>('SELECT id::text FROM cash_registers'));
    expect(bRegs).toEqual([{ id: bId }]);
  });
});
