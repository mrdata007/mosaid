// Ledger Task 1 (0230): core tables, the one writer, the balance guard, append-only rules, first checks, rights.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md. The real chart comes in 0231, so this test makes
// its own accounts (digit codes, as the table requires): 9901 and 9902 postable, 9903 a group, 9904 a customer
// account. Fixed past dates; March 2025 is the month this file locks.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, TEMPLATE_ROLES } from '../src/permissions.js';
import { seedCompany, seedPartners, type Role, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, expectLedgerCoreClean, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let C: SeededCompany;
let pA: SeededPartners;
const acc: Record<'T1' | 'T2' | 'G' | 'P', string> = { T1: '', T2: '', G: '', P: '' };
let accB = '';

const as = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId });

interface Line {
  account_id: string;
  debit?: number;
  credit?: number;
  label?: string;
  customer_id?: string;
}

async function account(companyId: string, code: string, extra: { group?: boolean; partner?: string } = {}): Promise<string> {
  const rows = await t.asAdmin((q) =>
    q<{ id: string }>(
      `INSERT INTO ledger_accounts (company_id, code, name, is_group, partner_kind) VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id`,
      [companyId, code, `Test ${code}`, extra.group ?? false, extra.partner ?? null],
    ),
  );
  return rows[0]!.id;
}

/** Calls the writer as admin (it is not granted to app_user). */
async function post(
  company: SeededCompany,
  lines: Line[],
  o: { journal?: string; date?: string; docDate?: string; origin?: string; late?: string; id?: string; event?: string; type?: string } = {},
): Promise<string | null> {
  const rows = await t.asAdmin((q) =>
    q<{ id: string | null }>(
      `SELECT app._ledger_post($1, $2, $3::date, $4::date, $5, $10, $6::uuid, $7, 'test entry', $8::jsonb, $9)::text AS id`,
      [company.companyId, o.journal ?? 'OD', o.date ?? '2025-02-10', o.docDate ?? o.date ?? '2025-02-10', o.origin ?? 'auto', o.id ?? randomUUID(), o.event ?? 'post', JSON.stringify(lines), o.late ?? 'refuse', o.type ?? 'test'],
    ),
  );
  return rows[0]!.id;
}

const pair = (amount = 175000): Line[] => [
  { account_id: acc.T1, debit: amount },
  { account_id: acc.T2, credit: amount },
];

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const rows = await t.asAdmin((q) => q<{ n: string }>(sql, params));
  return Number(rows[0]!.n);
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  C = await seedCompany(t, 'Atelier C');
  pA = await seedPartners(t, A);
  acc.T1 = await account(A.companyId, '9901');
  acc.T2 = await account(A.companyId, '9902');
  acc.G = await account(A.companyId, '9903', { group: true });
  acc.P = await account(A.companyId, '9904', { partner: 'customer' });
  accB = await account(B.companyId, '9901');
  await ledgerOn(t, A.companyId);
  await ledgerOn(t, B.companyId);
  await ledgerOn(t, C.companyId);
});

afterAll(async () => {
  await t.db.close();
});

describe('seed', () => {
  it('every company has the 7 journals and one settings row, ledger off', async () => {
    const co = await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO companies (name) VALUES ('Neuve') RETURNING id::text AS id`));
    const id = co[0]!.id;
    expect(await count(`SELECT count(*) AS n FROM ledger_journals WHERE company_id = $1`, [id])).toBe(7);
    const codes = await t.asAdmin((q) => q<{ code: string }>(`SELECT code FROM ledger_journals WHERE company_id = $1 ORDER BY code`, [id]));
    expect(codes.map((r) => r.code)).toEqual(['AC', 'AN', 'BQ', 'CS', 'OD', 'ST', 'VT']);
    const s = await t.asAdmin((q) => q<{ live: boolean; stock: string }>(`SELECT live, stock_posting AS stock FROM ledger_settings WHERE company_id = $1`, [id]));
    expect(s).toEqual([{ live: false, stock: 'monthly' }]);
  });
});

describe('_ledger_post', () => {
  it('2 lines Dr 175000 / Cr 175000 -> 1 entry, total 175000, one source-event row "posted"', async () => {
    const sid = randomUUID();
    const id = await post(A, pair(), { id: sid });
    expect(id).toBeTruthy();
    const e = await t.asAdmin((q) => q<{ total: string; journal: string; seq: string }>(
      `SELECT e.total_centimes::text AS total, j.code AS journal, e.seq::text FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id WHERE e.id = $1`, [id]));
    expect(e[0]).toMatchObject({ total: '175000', journal: 'OD' });
    const ev = await t.asAdmin((q) => q<{ reason: string; entry_id: string }>(`SELECT reason, entry_id::text FROM ledger_source_events WHERE source_id = $1`, [sid]));
    expect(ev).toEqual([{ reason: 'posted', entry_id: id }]);
    const lines = await t.asAdmin((q) => q<{ line_no: number; d: string; c: string; entry_date: string }>(
      `SELECT line_no, debit_centimes::text AS d, credit_centimes::text AS c, entry_date::text FROM ledger_lines WHERE entry_id = $1 ORDER BY line_no`, [id]));
    expect(lines).toEqual([
      { line_no: 1, d: '175000', c: '0', entry_date: '2025-02-10' },
      { line_no: 2, d: '0', c: '175000', entry_date: '2025-02-10' },
    ]);
    await expectLedgerCoreClean(t, as(A, 'owner'));
  });

  it('Dr 175000 / Cr 174999 -> unbalanced_entry and nothing is written', async () => {
    const sid = randomUUID();
    await expect(post(A, [{ account_id: acc.T1, debit: 175000 }, { account_id: acc.T2, credit: 174999 }], { id: sid })).rejects.toThrow('unbalanced_entry');
    expect(await count(`SELECT count(*) AS n FROM ledger_entries WHERE source_id = $1`, [sid])).toBe(0);
    expect(await count(`SELECT count(*) AS n FROM ledger_source_events WHERE source_id = $1`, [sid])).toBe(0);
    await expectLedgerCoreClean(t, as(A, 'owner'));
  });

  it('one line alone, or a negative amount, is refused', async () => {
    await expect(post(A, [{ account_id: acc.T1, debit: 100 }])).rejects.toThrow('unbalanced_entry');
    await expect(post(A, [{ account_id: acc.T1, debit: -100 }, { account_id: acc.T2, credit: -100 }])).rejects.toThrow('invalid_amount');
  });

  it('the same source key twice -> the same id, still 1 entry', async () => {
    const sid = randomUUID();
    const first = await post(A, pair(5000), { id: sid });
    const again = await post(A, pair(5000), { id: sid });
    expect(again).toBe(first);
    expect(await count(`SELECT count(*) AS n FROM ledger_entries WHERE source_id = $1`, [sid])).toBe(1);
  });

  it('a debit and a credit of 5000 on the same account and tags -> NULL, source-event reason "zero"', async () => {
    const sid = randomUUID();
    const id = await post(A, [{ account_id: acc.T1, debit: 5000 }, { account_id: acc.T1, credit: 5000 }], { id: sid });
    expect(id).toBeNull();
    const ev = await t.asAdmin((q) => q<{ reason: string; entry_id: string | null }>(`SELECT reason, entry_id::text FROM ledger_source_events WHERE source_id = $1`, [sid]));
    expect(ev).toEqual([{ reason: 'zero', entry_id: null }]);
    expect(await count(`SELECT count(*) AS n FROM ledger_entries WHERE source_id = $1`, [sid])).toBe(0);
  });

  it('identical lines are merged (two debits of 100 and 50 on one account = one line of 150)', async () => {
    const id = await post(A, [{ account_id: acc.T1, debit: 100 }, { account_id: acc.T1, debit: 50 }, { account_id: acc.T2, credit: 150 }]);
    const lines = await t.asAdmin((q) => q<{ d: string }>(`SELECT debit_centimes::text AS d FROM ledger_lines WHERE entry_id = $1 AND debit_centimes > 0`, [id]));
    expect(lines).toEqual([{ d: '150' }]);
  });

  it('a line on the group account -> account_not_postable; on an inactive one too', async () => {
    await expect(post(A, [{ account_id: acc.G, debit: 100 }, { account_id: acc.T2, credit: 100 }])).rejects.toThrow('account_not_postable');
    const off = await account(A.companyId, '9905');
    await t.asAdmin((q) => q(`UPDATE ledger_accounts SET active = false WHERE id = $1`, [off]));
    await expect(post(A, [{ account_id: off, debit: 100 }, { account_id: acc.T2, credit: 100 }])).rejects.toThrow('account_not_postable');
  });

  it('a line on the partner account without its customer -> invalid_event; with the customer it posts', async () => {
    await expect(post(A, [{ account_id: acc.P, debit: 100 }, { account_id: acc.T2, credit: 100 }])).rejects.toThrow('invalid_event');
    const id = await post(A, [{ account_id: acc.P, debit: 100, customer_id: pA.customer }, { account_id: acc.T2, credit: 100 }]);
    expect(id).toBeTruthy();
    await expectLedgerCoreClean(t, as(A, 'owner'));
  });

  it('an unknown account, another company\'s account, or a wrong late mode -> invalid_event', async () => {
    await expect(post(A, [{ account_id: randomUUID(), debit: 100 }, { account_id: acc.T2, credit: 100 }])).rejects.toThrow('invalid_event');
    await expect(post(A, [{ account_id: accB, debit: 100 }, { account_id: acc.T2, credit: 100 }])).rejects.toThrow('invalid_event');
    await expect(post(A, pair(100), { late: 'sometimes' })).rejects.toThrow('invalid_event');
    await expect(post(A, pair(100), { late: 'closing', origin: 'auto' })).rejects.toThrow('invalid_event');
  });
});

describe('append-only', () => {
  let entry: string;
  beforeAll(async () => {
    entry = (await post(A, pair(7000)))!;
  });

  const asOwner = (sql: string, params: unknown[] = []) =>
    t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_owner');
      return q(sql, params);
    });

  it('UPDATE / DELETE on entries, lines and source events as app_owner -> immutable_row', async () => {
    for (const sql of [
      `UPDATE ledger_entries SET label = 'x' WHERE id = $1`,
      `UPDATE ledger_entries SET total_centimes = 1 WHERE id = $1`,
      `DELETE FROM ledger_entries WHERE id = $1`,
      `UPDATE ledger_lines SET label = 'x' WHERE entry_id = $1`,
      `DELETE FROM ledger_lines WHERE entry_id = $1`,
      `UPDATE ledger_source_events SET reason = 'x' WHERE entry_id = $1`,
      `DELETE FROM ledger_source_events WHERE entry_id = $1`,
    ]) {
      await expect(asOwner(sql, [entry])).rejects.toThrow('immutable_row');
    }
  });

  it('TRUNCATE on the three tables as app_owner -> immutable_row (entries: with CASCADE, which also reaches the others)', async () => {
    await expect(asOwner('TRUNCATE ledger_lines')).rejects.toThrow('immutable_row');
    await expect(asOwner('TRUNCATE ledger_source_events')).rejects.toThrow('immutable_row');
    await expect(asOwner('TRUNCATE ledger_entries CASCADE')).rejects.toThrow('immutable_row');
  });

  it('the legal number is set once (number + year together, nothing else changing); a second time -> immutable_row', async () => {
    const year = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM fiscal_years WHERE company_id = $1 LIMIT 1`, [A.companyId])))[0]!.id;
    await expect(t.asAdmin((q) => q(`UPDATE ledger_entries SET number = 1 WHERE id = $1`, [entry]))).rejects.toThrow(); // number without year: CHECK
    await t.asAdmin((q) => q(`UPDATE ledger_entries SET number = 1, fiscal_year_id = $2 WHERE id = $1`, [entry, year]));
    await expect(t.asAdmin((q) => q(`UPDATE ledger_entries SET number = 2 WHERE id = $1`, [entry]))).rejects.toThrow('immutable_row');
    const other = (await post(A, pair(7100)))!;
    await expect(t.asAdmin((q) => q(`UPDATE ledger_entries SET number = 3, fiscal_year_id = $2, label = 'changed' WHERE id = $1`, [other, year]))).rejects.toThrow('immutable_row');
  });

  it('a direct INSERT of one line as app_owner -> unbalanced_entry; a balanced pair added to an existing entry too', async () => {
    const ins = (n: number, d: number, c: number) =>
      `INSERT INTO ledger_lines (company_id, entry_id, line_no, account_id, debit_centimes, credit_centimes, entry_date)
       VALUES ('${A.companyId}', '${entry}', ${n}, '${acc.T1}', ${d}, ${c}, '2025-02-10')`;
    await expect(asOwner(ins(90, 100, 0))).rejects.toThrow('unbalanced_entry');
    await expect(
      asOwner(`${ins(91, 100, 0)}, ('${A.companyId}', '${entry}', 92, '${acc.T2}', 0, 100, '2025-02-10')`),
    ).rejects.toThrow('unbalanced_entry');
  });

  it('a header with no lines is refused at commit (unbalanced_entry); the same header with its lines is fine', async () => {
    const k = await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO companies (name) VALUES ('Bare') RETURNING id::text AS id`));
    const cid = k[0]!.id;
    const j = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM ledger_journals WHERE company_id = $1 AND code = 'OD'`, [cid])))[0]!.id;
    await expect(
      t.asAdmin((q) =>
        q(
          `INSERT INTO ledger_entries (company_id, journal_id, entry_date, doc_date, origin, source_type, source_id, source_event, total_centimes)
           VALUES ($1, $2, '2025-02-01', '2025-02-01', 'auto', 'test', gen_random_uuid(), 'post', 100)`,
          [cid, j],
        ),
      ),
    ).rejects.toThrow('unbalanced_entry');
    expect(await count(`SELECT count(*) AS n FROM ledger_entries WHERE company_id = $1`, [cid])).toBe(0);
  });
});

describe('locked months and closed years', () => {
  it('lock March 2025: refuse -> period_locked; slide -> dated 2025-04-01, doc_date 2025-03-10, crossed_year false', async () => {
    await lockPeriodForTest(t, A.companyId, 2025, 3);
    await expect(post(A, pair(100), { date: '2025-03-10', late: 'refuse' })).rejects.toThrow('period_locked');
    const id = await post(A, pair(100), { date: '2025-03-10', late: 'slide' });
    const e = await t.asAdmin((q) => q<{ entry_date: string; doc_date: string; crossed_year: boolean }>(
      `SELECT entry_date::text, doc_date::text, crossed_year FROM ledger_entries WHERE id = $1`, [id]));
    expect(e).toEqual([{ entry_date: '2025-04-01', doc_date: '2025-03-10', crossed_year: false }]);
    await expectLedgerCoreClean(t, as(A, 'owner'));
  });

  it('a date before books_start: refuse -> period_locked; slide -> books_start', async () => {
    await expect(post(A, pair(100), { date: '2024-12-31', late: 'refuse' })).rejects.toThrow('period_locked');
    const id = await post(A, pair(100), { date: '2024-12-31', late: 'slide' });
    const e = await t.asAdmin((q) => q<{ entry_date: string; crossed_year: boolean }>(`SELECT entry_date::text, crossed_year FROM ledger_entries WHERE id = $1`, [id]));
    // 2025-01-01 is open; the original date's year (2024) differs from 2025, so it is flagged.
    expect(e).toEqual([{ entry_date: '2025-01-01', crossed_year: true }]);
    expect(await count(`SELECT count(*) AS n FROM fiscal_years WHERE company_id = $1 AND start_date < '2025-01-01'`, [A.companyId])).toBe(0);
  });

  it('a closed year: refuse -> year_closed; slide goes into the next year and is flagged crossed_year; year-close entries are numbered at once', async () => {
    const co = C;
    const owner = as(co, 'owner');
    // Own accounts for C (the chart of A is not C's).
    const c1 = await account(co.companyId, '9901');
    const c2 = await account(co.companyId, '9902');
    const lines = (n: number): Line[] => [{ account_id: c1, debit: n }, { account_id: c2, credit: n }];
    await post(co, lines(100), { date: '2025-12-15' }); // creates 2025
    await t.asAdmin(async (q) => {
      await q(`UPDATE fiscal_periods SET status = 'locked', locked_at = now() WHERE company_id = $1`, [co.companyId]);
      await q(`UPDATE fiscal_years SET status = 'closed' WHERE company_id = $1`, [co.companyId]);
    });
    await expect(post(co, lines(100), { date: '2025-12-20', late: 'refuse' })).rejects.toThrow('year_closed');
    const id = await post(co, lines(100), { date: '2025-12-20', late: 'slide' });
    const e = await t.asAdmin((q) => q<{ entry_date: string; doc_date: string; crossed_year: boolean }>(
      `SELECT entry_date::text, doc_date::text, crossed_year FROM ledger_entries WHERE id = $1`, [id]));
    expect(e).toEqual([{ entry_date: '2026-01-01', doc_date: '2025-12-20', crossed_year: true }]);
    // closing: into the locked December, numbered at once (1, then 2), journal OD
    const k1 = await post(co, lines(500), { date: '2025-12-31', origin: 'closing', late: 'closing', journal: 'OD', event: 'closing1', type: 'year_close' });
    const k2 = await post(co, lines(600), { date: '2025-12-31', origin: 'accrual', late: 'closing', journal: 'OD', event: 'accrual1', type: 'year_close' });
    const nums = await t.asAdmin((q) => q<{ id: string; number: number }>(`SELECT id::text, number FROM ledger_entries WHERE id = ANY($1::uuid[]) ORDER BY number`, [[k1, k2]]));
    expect(nums).toEqual([{ id: k1, number: 1 }, { id: k2, number: 2 }]);
    // QA T1 / T2: opening (AN, January), month_end and carry_forward origins may also go into a locked month
    for (const origin of ['opening', 'month_end', 'carry_forward']) {
      const id2 = await post(co, lines(10), { date: '2025-12-31', origin, late: 'closing', event: `x-${origin}`, journal: origin === 'opening' ? 'AN' : 'OD', type: 'year_close' });
      expect(id2).toBeTruthy();
    }
    await expect(post(co, lines(10), { date: '2025-12-31', origin: 'manual', late: 'closing', event: 'x-manual' })).rejects.toThrow('invalid_event');
    // Task 10 (0238, security read M3): only the period functions' own source types reach a locked month, whatever the origin
    await expect(post(co, lines(10), { date: '2025-12-31', origin: 'opening', late: 'closing', event: 'x-ordinary', journal: 'AN' })).rejects.toThrow('period_locked');
    await expectLedgerCoreClean(t, owner);
  });
});

// See docs/launch/ledger-period-lock-paths.md. Check the installed bodies after all
// replacements and renames, including replay functions called only during activation.
describe('period lock routes in the migrated database', () => {
  it('every ledger entry goes through one of two writers and the enabled BEFORE INSERT row guard', async () => {
    const guard = await t.asAdmin(q => q(
      `SELECT t.tgenabled::text AS enabled, t.tgtype::int AS flags
         FROM pg_trigger t
        WHERE t.tgrelid = 'public.ledger_entries'::regclass
          AND t.tgfoid = 'app.tg_ledger_entries_period_guard()'::regprocedure
          AND t.tgname = 'ledger_entries_period_guard' AND t.tgqual IS NULL`));
    // pg_trigger flags 1 (row) + 2 (before) + 4 (insert).
    expect(guard).toEqual([{ enabled: 'O', flags: 7 }]);

    const installed = await t.asAdmin(q => q<{ name: string; body: string }>(
      `SELECT p.proname::text AS name, p.prosrc AS body FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('app','public') AND p.prokind IN ('f','p')
          AND p.prosrc ~* 'ledger_entries|_ledger_post|_ledger_reverse_entry'`));
    const writers: string[] = [];
    const calls: Record<string, [number, number]> = {};
    for (const { name, body } of installed) {
      const sql = body.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ').replaceAll('"', '');
      if (/\binsert\s+into\s+(?:public\s*\.\s*)?ledger_entries\b/i.test(sql)) writers.push(name);
      const posts = sql.match(/\b_ledger_post\s*\(/gi)?.length ?? 0;
      const reversals = sql.match(/\b_ledger_reverse_entry\s*\(/gi)?.length ?? 0;
      if (posts || reversals) {
        const [p, r] = calls[name] ?? [0, 0];
        calls[name] = [p + posts, r + reversals];
      }
    }
    expect(writers.sort()).toEqual(['_ledger_post', '_ledger_reverse_entry']);
    // Each pair counts calls to _ledger_post and _ledger_reverse_entry in that order.
    expect(calls).toEqual({
      set_item_ledger_nature_once: [1, 0],
      _ledger_from_holdback_release: [1, 0],
      _ledger_from_expense_native: [1, 0],
      _ledger_from_cash_movement: [1, 0],
      _ledger_from_vat_withholding: [1, 0],
      _ledger_from_stock_movement: [1, 0],
      _ledger_carry_post: [1, 0],
      _ledger_post_stock_month: [1, 0],
      _ledger_post_advances_month: [2, 0],
      unlock_period_once: [0, 1],
      reverse_ledger_entry_once: [1, 0],
      _ledger_from_invoice: [1, 0],
      _ledger_from_supplier_invoice: [1, 0],
      _ledger_close_cash_counts: [1, 0],
      close_fiscal_year_once: [5, 0],
      reopen_fiscal_year_once: [0, 1],
      _cgi_post_allocation: [1, 0],
      _cgi_post_credit_loss: [1, 0], // 1615, mode 'slide': a locked month sends it to the next open one (credit-note-vat.test.ts)
      _ledger_from_expense: [1, 0],
      declare_vat_return_once: [2, 0],
      _ledger_from_occasional_payment: [2, 1],
      post_ledger_entry_once: [1, 0],
      tg_payment_status_history_ledger_post: [0, 2], // 1621: a clearing undone from its bank line, never in a locked month (known-problems-2.test.ts)
      _issued_non_supplier_clear_entry: [1, 0],
      _ledger_from_pay_run: [3, 2],
      _ledger_from_issued_instrument: [1, 1],
      instrument_give: [1, 0],
      instrument_outcome: [1, 2],
      issued_unlink_bank_line_once: [0, 1],
      _ledger_payroll_carry_reverse: [1, 0],
      _ledger_from_payment_status: [1, 0],
      _ledger_from_customer_refund: [1, 0], // 1601
    });
  });
});

// The catalogue above checks the callers. Here we send the business source/event
// combinations through each real writer. Operational tests also call the public
// functions directly (see the path table).
describe('business entries cannot land in a locked month', () => {
  let co: SeededCompany;
  let lines: Line[];
  const day = '2025-03-18';
  const reversals = [
    ['occasional_payment', 'reverse'],
    ['payment', 'status:2'],
    ['pay_run', 'reverse'],
    ['pay_run', 'cheque_rejected'],
    ['pay_run', 'cheque_cancelled'],
    ['pay_run', 'cheque_unlink:1'],
    ['issued_instrument', 'cheque_unlink:1'],
    ['issued_instrument', 'cheque_rejected'],
    ['issued_instrument', 'cheque_cancelled'],
  ] as const;
  const originals = new Map<string, string>();
  beforeAll(async () => {
    co = await seedCompany(t, 'TEST reports de clôture');
    await ledgerOn(t, co.companyId);
    lines = [
      { account_id: await account(co.companyId, '9901'), debit: 125 },
      { account_id: await account(co.companyId, '9902'), credit: 125 },
    ];
    for (const [type, event] of reversals) {
      const original = await post(co, lines, { type, date: day });
      expect(original).toBeTruthy();
      originals.set(type + '/' + event, original!);
    }
    await lockPeriodForTest(t, co.companyId, 2025, 3);
    await lockPeriodForTest(t, co.companyId, 2025, 4);
  });

  it.each([
    ['invoice', 'post', 'auto'], ['invoice', 'post', 'opening'], ['invoice_holdback', 'release', 'auto'],
    ['supplier_invoice', 'confirm', 'opening'], ['cash_movement', 'move', 'auto'],
    ['vat_withholding', 'record', 'auto'], ['vat_withholding', 'cancel', 'auto'],
    ['ledger_carry_in', 'carry_in:cash', 'opening'], ['ledger_manual', 'post', 'manual'],
    ['ledger_manual', 'post', 'opening'], ['ledger_reversal', 'reverse', 'manual'],
    ['fiscal_allocation', 'record', 'auto'], ['fiscal_allocation', 'release', 'auto'],
    ['vat_return', 'declare', 'vat'], ['vat_cash_loss_receipt', 'offset', 'vat'],
    ['occasional_payment', 'post', 'auto'], ['occasional_payment', 'reverse', 'auto'],
    ['payment', 'status:1', 'auto'], ['payment', 'status:2', 'auto'],
    ['pay_run', 'post', 'auto'], ['pay_run', 'reverse', 'auto'],
    ['pay_run', 'pay', 'auto'], ['pay_run', 'advance', 'auto'],
    ['pay_run', 'cheque_rejected', 'auto'], ['pay_run', 'cheque_cancelled', 'auto'], ['pay_run', 'cheque_clear:manual', 'auto'],
    ['issued_instrument', 'give', 'auto'], ['issued_instrument', 'cheque_clear:manual', 'auto'],
  ])('%s / %s (%s) refuses and leaves no consumed event', async (type, event, origin) => {
    const id = randomUUID();
    await expect(post(co, lines, { id, type, event, origin, date: day })).rejects.toThrow('period_locked');
    expect(await count('SELECT count(*) AS n FROM ledger_source_events WHERE company_id = $1 AND source_id = $2', [co.companyId, id])).toBe(0);
  });

  it.each([
    ['ledger_item_nature', 'set:1'], ['supplier_invoice', 'confirm'], ['stock_movement', 'move'],
    ['expense', 'confirm'], ['expense', 'cancel'], ['fiscal_expense', 'confirm'], ['fiscal_expense', 'cancel'],
    ['ledger_carry_in', 'carry_in:payroll_reverse'],
  ])('%s / %s skips both locks, preserves the document date and replays once', async (type, event) => {
    const opts = { id: randomUUID(), type, event, date: day, late: 'slide' };
    const id = await post(co, lines, opts);
    expect(await post(co, lines, opts)).toBe(id);
    const saved = await t.asAdmin(q => q(
      `SELECT entry_date::text AS posted, doc_date::text AS original, total_centimes::text AS total
         FROM ledger_entries WHERE company_id = $1 AND source_id = $2`, [co.companyId, opts.id]));
    expect(saved).toEqual([{ posted: '2025-05-01', original: day, total: '125' }]);
  });

  it.each(reversals)('%s / %s cannot reverse a locked original', async (type, event) => {
    const original = originals.get(type + '/' + event);
    await expect(t.asAdmin(q => q(
      `SELECT app._ledger_reverse_entry($1, $2, $3, $4, $5, 'TEST', false)`,
      [co.companyId, original, type, randomUUID(), event]))).rejects.toThrow('period_locked');
    expect(await count('SELECT count(*) AS n FROM ledger_entries WHERE company_id = $1 AND reverses_id = $2', [co.companyId, original])).toBe(0);
  });
});

describe('security read fixes (M1, L1)', () => {
  it('M1: a far date (past or future) creates no year: invalid_date, and no fiscal_years row appears', async () => {
    const before = await count(`SELECT count(*) AS n FROM fiscal_years WHERE company_id = $1`, [A.companyId]);
    await expect(post(A, pair(100), { date: '2099-01-01' })).rejects.toThrow('invalid_date');
    await expect(post(A, pair(100), { date: '9999-12-31', late: 'slide' })).rejects.toThrow('invalid_date');
    await expect(post(A, pair(100), { date: '1990-01-01' })).rejects.toThrow();
    expect(await count(`SELECT count(*) AS n FROM fiscal_years WHERE company_id = $1`, [A.companyId])).toBe(before);
  });

  it('L1: a NULL late mode -> invalid_event', async () => {
    await expect(
      t.asAdmin((q) =>
        q(`SELECT app._ledger_post($1, 'OD', '2025-02-10', '2025-02-10', 'auto', 'test', gen_random_uuid(), 'post', 'x', $2::jsonb, NULL)`, [A.companyId, JSON.stringify(pair(100))]),
      ),
    ).rejects.toThrow('invalid_event');
  });
});

describe('ledger_checks', () => {
  it('returns the 2 core rows, both 0 (the area rows are added by 0243), also inside a READ ONLY transaction', async () => {
    const rows = await t.asUser(as(A, 'owner'), (q) => q<{ code: string; diff_centimes: string; blocking: boolean }>(`SELECT code, diff_centimes::text, blocking FROM app.ledger_checks() WHERE code IN ('balanced', 'unbalanced_entries')`));
    expect(rows).toEqual([
      { code: 'balanced', diff_centimes: '0', blocking: true },
      { code: 'unbalanced_entries', diff_centimes: '0', blocking: true },
    ]);
    const c = as(A, 'owner');
    await t.db.exec('BEGIN READ ONLY');
    try {
      await t.db.query('SET LOCAL ROLE app_user');
      await t.db.query(`SELECT set_config('app.user_id', $1, true)`, [c.userId]);
      await t.db.query(`SELECT set_config('app.company_id', $1, true)`, [c.companyId]);
      const ro = await t.db.query<{ code: string }>(`SELECT code FROM app.ledger_checks() WHERE code IN ('balanced', 'unbalanced_entries')`);
      expect(ro.length).toBe(2);
    } finally {
      await t.db.exec('ROLLBACK');
    }
  });

  it('p_as_of limits the dates; a user without ledger.view -> forbidden_role', async () => {
    const early = await t.asUser(as(A, 'owner'), (q) => q<{ a: string }>(`SELECT actual_centimes::text AS a FROM app.ledger_checks('2024-12-31') WHERE code = 'balanced'`));
    expect(early[0]!.a).toBe('0');
    await expect(t.asUser(as(A, 'office'), (q) => q('SELECT * FROM app.ledger_checks()'))).rejects.toThrow('forbidden_role');
  });
});

describe('isolation and rights', () => {
  const TABLES = ['ledger_accounts', 'ledger_journals', 'ledger_entries', 'ledger_lines', 'ledger_source_events', 'fiscal_years', 'fiscal_periods', 'ledger_settings', 'ledger_unbalanced'];

  it('office (no ledger.view) sees 0 rows on every table and on the view', async () => {
    for (const tb of TABLES) {
      const rows = await t.asUser(as(A, 'office'), (q) => q(`SELECT 1 FROM ${tb}`));
      expect([tb, rows.length]).toEqual([tb, 0]);
    }
  });

  it('A\'s owner sees A\'s rows; B\'s owner sees none of them', async () => {
    const own = await t.asUser(as(A, 'owner'), (q) => q<{ n: string }>('SELECT count(*) AS n FROM ledger_entries'));
    expect(Number(own[0]!.n)).toBeGreaterThan(0);
    for (const tb of ['ledger_entries', 'ledger_lines', 'ledger_source_events', 'ledger_accounts', 'fiscal_years', 'fiscal_periods']) {
      const rows = await t.asUser(as(B, 'owner'), (q) => q<{ c: string }>(`SELECT DISTINCT company_id::text AS c FROM ${tb}`));
      expect(rows.filter((r) => r.c !== B.companyId)).toEqual([]);
    }
    const settings = await t.asUser(as(B, 'owner'), (q) => q('SELECT 1 FROM ledger_settings'));
    expect(settings.length).toBe(1);
  });

  it('app_user cannot write any ledger table, and cannot call the writer', async () => {
    for (const sql of [
      `INSERT INTO ledger_journals (company_id, code, name) VALUES ('${A.companyId}', 'VT', 'x')`,
      `UPDATE ledger_settings SET live = true`,
      `DELETE FROM ledger_accounts`,
      `INSERT INTO fiscal_years (company_id, start_date, end_date) VALUES ('${A.companyId}', '2030-01-01', '2030-12-31')`,
    ]) {
      await expect(t.asUser(as(A, 'owner'), (q) => q(sql))).rejects.toThrow(/permission denied/);
    }
    await expect(
      t.asUser(as(A, 'owner'), (q) => q(`SELECT app._ledger_post($1, 'OD', '2025-02-10', '2025-02-10', 'auto', 'x', gen_random_uuid(), 'post', 'x', '[]'::jsonb, 'refuse')`, [A.companyId])),
    ).rejects.toThrow(/permission denied/);
  });

  it('a line pointing at B\'s account (company A) -> foreign key error', async () => {
    const entry = (await post(A, pair(300)))!;
    await expect(
      t.asAdmin((q) =>
        q(
          `INSERT INTO ledger_lines (company_id, entry_id, line_no, account_id, debit_centimes, entry_date)
           VALUES ($1, $2, 50, $3, 100, '2025-02-10')`,
          [A.companyId, entry, accB],
        ),
      ),
    ).rejects.toThrow(/foreign key|violates/);
  });

  it('set_role_permissions({ledger.view}) also gives costs.view, stock_value.view, vat.view, payments / cash codes', async () => {
    const owner = as(A, 'owner');
    const role = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role('Compta')::text AS id`)))[0]!.id;
    const closure = (await t.asUser(owner, (q) => q<{ p: string[] }>(`SELECT app.set_role_permissions($1, ARRAY['ledger.view']::text[]) AS p`, [role])))[0]!.p;
    expect(closure).toEqual(expect.arrayContaining(['ledger.view', 'costs.view', 'stock_value.view', 'vat.view', 'payments.view', 'supplier_payments.view', 'cash.view']));
    const w = (await t.asUser(owner, (q) => q<{ p: string[] }>(`SELECT app.set_role_permissions($1, ARRAY['periods.close']::text[]) AS p`, [role])))[0]!.p;
    expect(w).toEqual(expect.arrayContaining(['periods.close', 'ledger.view']));
  });

  it('catalogue: the 4 codes exist, none is connector-safe or shop-safe; admin template has none; finance has 3 + stock_value.view', () => {
    const codes = ['ledger.view', 'ledger.post_manual', 'ledger.setup', 'periods.close'];
    for (const c of codes) {
      const p = PERMISSIONS.find((x) => x.code === c)!;
      expect([c, p.connectorSafe, p.shopSafe]).toEqual([c, false, false]);
      expect(TEMPLATE_ROLES.admin).not.toContain(c);
    }
    expect(TEMPLATE_ROLES.finance).toEqual(expect.arrayContaining(['ledger.view', 'ledger.post_manual', 'ledger.setup', 'stock_value.view']));
    expect(TEMPLATE_ROLES.finance).not.toContain('periods.close');
  });

  it('admin template in the database has none of the 4 codes; finance role has the 3', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ k: string; c: string }>(
        `SELECT cr.template_key AS k, rp.permission_code AS c
           FROM company_roles cr JOIN role_permissions rp ON rp.role_id = cr.id AND rp.company_id = cr.company_id
          WHERE cr.company_id = $1 AND (rp.permission_code LIKE 'ledger.%' OR rp.permission_code = 'periods.close')`,
        [A.companyId],
      ),
    );
    expect(rows.filter((r) => r.k === 'admin')).toEqual([]);
    const finCodes = rows.filter((r) => r.k === 'finance').map((r) => r.c).sort();
    expect(finCodes).toEqual(['ledger.post_manual', 'ledger.setup', 'ledger.view']);
  });
});
