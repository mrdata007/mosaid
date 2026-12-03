// 1241 (WIRING_AUDIT P1-2): switching the books on after payroll ran in Mosaid carries the payroll balances in.
// Invented people and amounts only. Rates: the 2026 seed of 0951, signed in beforeAll.
//   company p  payroll January (posted and paid) and March (posted, unpaid, with a health insurance share), an open
//              advance; books start 2026-04-01; then the March dues are paid and the advance taken back in April.
//   company r  March posted unpaid, books start April, then March is reversed: the carried balances go back to zero.
//   company n  no payroll: the carry-in gives exactly what the 0329 carry-in gave.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, expectLedgerClean, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
let t: TestDb;

const as = (co: SeededCompany, role: Role): UserCtx => ({ companyId: co.companyId, userId: co.userIds[role], deviceId: co.deviceId });
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));
const ai = (ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, async (x) => {
  await x("SELECT set_config('app.ai_channel', '1', true)");
  return x<Json>(sql, args);
});

const PAY = 'SELECT app.payroll_run_pay_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)::text AS id';
const LIST_PAY = 'SELECT app.payroll_run_payments_list($1) AS r';
const GIVE_ADV = 'SELECT app.salary_advance_give_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)::text AS id';
const ACTIVATE = `SELECT app.ledger_activate_once($1, $2::date, true)`;
const PAYROLL_CODES = ['3431', '4432', '4441', '4443', '4445', '44525'];

let cnssSeq = 0;
async function employee(co: SeededCompany, name: string, monthly: number, cimr: boolean): Promise<string> {
  const [row] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on)
     VALUES ($1, $2, 'p/face.jpg', 0, 'permanent', $3, 'immatricule', '2015-01-01') RETURNING id::text AS id`,
    [co.companyId, name, `TCARRY${String(++cnssSeq).padStart(3, '0')}`]);
  const emp = row!.id;
  await q(as(co, 'rh'), `SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', $3, 'manual', NULL, $4, 'cdi')`,
    [randomUUID(), emp, monthly, cimr]);
  await q(as(co, 'rh'), `SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 0, 'celibataire', NULL, 'virement')`, [randomUUID(), emp]);
  return emp;
}

async function bankAccount(co: SeededCompany): Promise<string> {
  return t.asAdmin(async (x) => {
    const [key] = await x<{ id: string }>(
      `INSERT INTO company_file_keys (id, company_id, wrapped_key) VALUES (gen_random_uuid(), $1, 'k:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
       RETURNING id::text AS id`, [co.companyId]);
    const [ba] = await x<{ id: string }>(
      `INSERT INTO bank_accounts (company_id, id, label, bank_name, rib_key_id, rib_enc, rib_last4, is_default)
       VALUES ($1, gen_random_uuid(), 'Compte fictif', 'Banque Fictive', $2, decode('4d53445256310000' || repeat('00', 40), 'hex'), '4321', true)
       RETURNING id::text AS id`, [co.companyId, key!.id]);
    return ba!.id;
  });
}

/** Opens, fills (typed extras per person), computes, checks and posts one month. */
async function postMonth(co: SeededCompany, year: number, month: number, fills: [string, Json][]): Promise<string> {
  const rh = as(co, 'rh');
  const run = (await one<{ id: string }>(rh, 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), year, month])).id;
  for (const [emp, typed] of fills) {
    await q(rh, 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)', [randomUUID(), run, emp, JSON.stringify(typed)]);
  }
  await q(rh, 'SELECT app.payroll_run_compute($1)', [run]);
  await q(as(co, 'owner'), 'SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), run]);
  await q(as(co, 'owner'), 'SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), run]);
  return run;
}

const dues = async (co: SeededCompany, run: string) => {
  const r = (await one<{ r: Json }>(as(co, 'rh'), LIST_PAY, [run])).r;
  return { wages: Number(r.totals.wages.remaining_centimes), cnss: Number(r.totals.cnss.remaining_centimes),
    ir: Number(r.totals.ir.remaining_centimes), cimr: Number(r.totals.cimr.remaining_centimes) };
};

/** Pays everything still due on a run, by bank, on one day. */
async function payAll(co: SeededCompany, run: string, bank: string, day: string): Promise<void> {
  const d = await dues(co, run);
  for (const kind of ['wages', 'cnss', 'ir', 'cimr'] as const) {
    if (d[kind] > 0) await q(as(co, 'owner'), PAY, [randomUUID(), run, kind, 'virement', day, d[kind], bank, null, `REF-${kind}`, null]);
  }
}

/** The lines of the company's payroll carry-in entry, per account code: debit minus credit. */
const carried = (co: SeededCompany, event = 'carry_in:payroll') => admin<{ code: string; journal: string; date: string; net: number }>(
  `SELECT a.code, j.code AS journal, e.entry_date::text AS date, sum(l.debit_centimes - l.credit_centimes)::int AS net
     FROM ledger_entries e
     JOIN ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
     JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
     JOIN ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
    WHERE e.company_id = $1 AND e.source_type = 'ledger_carry_in' AND e.source_event = $2
    GROUP BY a.code, j.code, e.entry_date ORDER BY a.code`, [co.companyId, event]);

/** Balance (debit minus credit) of each payroll account, every entry. */
async function balances(co: SeededCompany): Promise<Record<string, number>> {
  const rows = await admin<{ code: string; net: number }>(
    `SELECT a.code, coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::int AS net
       FROM ledger_accounts a LEFT JOIN ledger_lines l ON l.company_id = a.company_id AND l.account_id = a.id
      WHERE a.company_id = $1 AND a.code = ANY ($2::text[]) GROUP BY a.code ORDER BY a.code`, [co.companyId, PAYROLL_CODES]);
  return Object.fromEntries(rows.map((r) => [r.code, r.net]));
}

async function expectTrialBalanced(co: SeededCompany): Promise<void> {
  const [tb] = await admin<{ dr: string; cr: string }>(
    `SELECT coalesce(sum(debit_centimes), 0)::text AS dr, coalesce(sum(credit_centimes), 0)::text AS cr FROM ledger_lines WHERE company_id = $1`,
    [co.companyId]);
  expect(tb!.dr).toBe(tb!.cr);
  await expectLedgerClean(t, as(co, 'owner'));
  const checks = await q<{ code: string; diff_centimes: string }>(as(co, 'owner'),
    `SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE code IN ('payroll_net_due', 'payroll_advances_open')`);
  for (const c of checks) expect(c.diff_centimes, c.code).toBe('0');
}

beforeAll(async () => {
  t = await createTestDb();
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
}, 300_000);

afterAll(async () => { await t?.db.close(); });

describe('payroll run in Mosaid before the books start (company p)', () => {
  let p: SeededCompany;
  let bank: string;
  let emp: string;
  let mar: string;
  let advRef: string;
  let marDue: { wages: number; cnss: number; ir: number; cimr: number };
  const ADVANCE = 50000;
  const INSURANCE = 20000;

  it('runs January (paid) and March (unpaid, insurance share) and gives an advance, ledger off', async () => {
    p = await seedCompany(t, 'Paie avant compta fictive P');
    await q(as(p, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    bank = await bankAccount(p);
    // CIMR contract (fictitious 6 % / 7,8 %, Al Mounassib), so 4443 has a balance too.
    await q(as(p, 'rh'), 'SELECT app.payroll_settings_set_once($1, $2, NULL, NULL, NULL, NULL, false, 600, 780, NULL, NULL, NULL, $3)',
      [randomUUID(), '2026-01-01', 'al_mounassib']);
    emp = await employee(p, 'Cadre fictif P', 1100000, true);

    const jan = await postMonth(p, 2026, 1, [[emp, {}]]);
    await payAll(p, jan, bank, '2026-02-05');
    expect(await dues(p, jan)).toEqual({ wages: 0, cnss: 0, ir: 0, cimr: 0 });

    mar = await postMonth(p, 2026, 3, [[emp, { deductions: [{ rubric: 'assurance_sante', amount_centimes: INSURANCE }] }]]);
    marDue = await dues(p, mar);
    for (const k of ['wages', 'cnss', 'ir', 'cimr'] as const) expect(marDue[k], k).toBeGreaterThan(0);

    const adv = (await one<{ id: string }>(as(p, 'owner'), GIVE_ADV,
      [randomUUID(), emp, ADVANCE, '2026-03-31', 'virement', bank, null, 'next', null, 'Avance fictive'])).id;
    advRef = (await one<{ r: Json }>(as(p, 'rh'), 'SELECT app.salary_advance_get($1) AS r', [adv])).r.display_number;
    // Nothing in the books yet.
    expect(await admin(`SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1`, [p.companyId])).toEqual([{ n: 0 }]);
  });

  it('the dry run lists the payroll balances among the carried-in totals', async () => {
    const { v } = await one<{ v: Json }>(as(p, 'owner'), `SELECT app.ledger_activate('2026-04-01', true, true) AS v`);
    const totals = Object.fromEntries((v.carry_in_totals as Json[]).filter((x) => PAYROLL_CODES.includes(x.account))
      .map((x) => [x.account, Number(x.debit) - Number(x.credit)]));
    expect(totals).toEqual({
      '3431': ADVANCE, '4432': -marDue.wages, '4441': -marDue.cnss, '4443': -marDue.cimr, '4445': -INSURANCE, '44525': -marDue.ir,
    });
    expect(await admin(`SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1`, [p.companyId])).toEqual([{ n: 0 }]);
  });

  it('activation carries in exactly what payroll still owed or was owed at the start, to the centime', async () => {
    await q(as(p, 'owner'), ACTIVATE, [randomUUID(), '2026-04-01']);
    const lines = await carried(p);
    const owed = ADVANCE - marDue.wages - marDue.cnss - marDue.cimr - INSURANCE - marDue.ir;
    expect(lines).toEqual([
      { code: '3431', journal: 'AN', date: '2026-04-01', net: ADVANCE },
      { code: '4432', journal: 'AN', date: '2026-04-01', net: -marDue.wages },
      { code: '4441', journal: 'AN', date: '2026-04-01', net: -marDue.cnss },
      { code: '4443', journal: 'AN', date: '2026-04-01', net: -marDue.cimr },
      { code: '4445', journal: 'AN', date: '2026-04-01', net: -INSURANCE },
      { code: '44525', journal: 'AN', date: '2026-04-01', net: -marDue.ir },
      // The opening account takes the net, like every other carry-in block.
      { code: '8900', journal: 'AN', date: '2026-04-01', net: -owed },
    ]);
    // The pre-start payroll events are handled (before_start), none posted on its own.
    expect(await admin(`SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1 AND source_type = 'pay_run'`, [p.companyId]))
      .toEqual([{ n: 0 }]);
    expect(await admin(`SELECT count(*)::int AS n FROM app._ledger_pending_events($1) WHERE source_type = 'pay_run'`, [p.companyId]))
      .toEqual([{ n: 0 }]);
    expect(await balances(p)).toEqual({
      '3431': ADVANCE, '4432': -marDue.wages, '4441': -marDue.cnss, '4443': -marDue.cimr, '4445': -INSURANCE, '44525': -marDue.ir,
    });
    await expectTrialBalanced(p);
  });

  it('paying the pre-start wages and declarations after the start brings each account to zero, not past it', async () => {
    await payAll(p, mar, bank, '2026-04-10');
    expect(await dues(p, mar)).toEqual({ wages: 0, cnss: 0, ir: 0, cimr: 0 });
    // April takes the advance back; April is paid in full in May.
    const apr = await postMonth(p, 2026, 4, [[emp, { advances: [{ ref: advRef, amount_centimes: ADVANCE }] }]]);
    await payAll(p, apr, bank, '2026-05-05');
    // The insurer is paid outside payroll: its 4445 share stays owed, as carried.
    expect(await balances(p)).toEqual({ '3431': 0, '4432': 0, '4441': 0, '4443': 0, '4445': -INSURANCE, '44525': 0 });
    await expectTrialBalanced(p);
  });

  it('the payroll carry-in is pay data: an AI caller never sees it, a person does', async () => {
    const sql = `SELECT source_event FROM ledger_entries WHERE source_type = 'ledger_carry_in' ORDER BY source_event`;
    expect((await q(as(p, 'owner'), sql)).map((r) => r.source_event)).toContain('carry_in:payroll');
    expect((await ai(as(p, 'owner'), sql)).map((r) => r.source_event)).not.toContain('carry_in:payroll');
    const aiLines = await ai(as(p, 'owner'),
      `SELECT count(*)::int AS n FROM ledger_lines l JOIN ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
        WHERE e.source_event = 'carry_in:payroll'`);
    expect(aiLines).toEqual([{ n: 0 }]);
  });
});

describe('a carried-in run reversed after the start (company r)', () => {
  it('takes the carried balances back: every payroll account at zero, the reversal still a before_start skip', async () => {
    const r = await seedCompany(t, 'Paie avant compta fictive R');
    await q(as(r, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    const emp = await employee(r, 'Ouvrier fictif R', 600000, false);
    const mar = await postMonth(r, 2026, 3, [[emp, {}]]);
    const due = await dues(r, mar);
    await q(as(r, 'owner'), ACTIVATE, [randomUUID(), '2026-04-01']);
    expect((await carried(r)).filter((l) => l.code !== '8900').map((l) => [l.code, l.net])).toEqual([
      ['4432', -due.wages], ['4441', -due.cnss], ...(due.ir > 0 ? [['44525', -due.ir]] : []),
    ]);

    await q(as(r, 'owner'), 'SELECT app.payroll_run_reverse_once($1, $2, $3)', [randomUUID(), mar, 'Erreur de saisie fictive']);
    expect(await admin(`SELECT source_event, reason, entry_id FROM ledger_source_events
                         WHERE company_id = $1 AND source_type = 'pay_run' ORDER BY source_event`, [r.companyId])).toEqual([
      { source_event: 'post', reason: 'before_start', entry_id: null }, { source_event: 'reverse', reason: 'before_start', entry_id: null }]);
    const fix = await carried(r, 'carry_in:payroll_reverse');
    expect(fix.filter((l) => l.code !== '8900').map((l) => [l.code, l.net])).toEqual([
      ['4432', due.wages], ['4441', due.cnss], ...(due.ir > 0 ? [['44525', due.ir]] : []),
    ]);
    expect(fix.every((l) => l.journal === 'OD' && l.date >= '2026-04-01')).toBe(true);
    const b = await balances(r);
    for (const code of ['4432', '4441', '44525']) expect(b[code], code).toBe(0);
    await expectTrialBalanced(r);
    // Hidden from AI like the carry-in.
    expect((await ai(as(r, 'owner'), `SELECT source_event FROM ledger_entries WHERE source_type = 'ledger_carry_in'`))
      .map((x) => x.source_event)).not.toContain('carry_in:payroll_reverse');
  });
});

describe('a company without payroll (company n)', () => {
  it('gets exactly the carry-in the 0329 function gave', async () => {
    const n = await seedCompany(t, 'Sans paie fictive N');
    const ctx = as(n, 'owner');
    await t.asAdmin(async (x) => {
      await x(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', $3, true)`,
        [n.companyId, n.userIds.owner, n.deviceId]);
      const [box] = await x<{ id: string }>(`SELECT id::text AS id FROM cash_registers WHERE company_id = $1 LIMIT 1`, [n.companyId]);
      const reg = box?.id ?? (await x<{ id: string }>(`SELECT app.create_cash_register('Caisse fictive N')::text AS id`))[0]!.id;
      await x(`SELECT app._post_cash($1, 'from_bank', 1234500, '2026-02-02', 'manual', NULL, 'Fonds fictifs N')`, [reg]);
    });
    // The 0329 body, as applied then (lines 390-498): run the dry run with it and with 1241's, in one rolled-back transaction.
    const old = readFileSync(join(MIGRATIONS_DIR, '0329_settlement_journals_and_vat.sql'), 'utf8').split(/\r?\n/).slice(389, 498).join('\n');
    expect(old.startsWith('CREATE OR REPLACE FUNCTION app._ledger_carry_in(p_company uuid, p_start date)')).toBe(true);
    const runs: Json[] = [];
    await t.asAdmin(async (x) => {
      await x(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', $3, true)`,
        [ctx.companyId, ctx.userId, ctx.deviceId]);
      const dry = async () => {
        const v = (await x<{ v: Json }>(`SELECT app.ledger_activate('2026-04-01', true, true) AS v`))[0]!.v;
        const { ms: _ms, ...rest } = v;
        runs.push(rest);
      };
      await dry();
      await x(old);
      await dry();
      throw new Error('rollback');
    }).catch((e: Error) => { if (e.message !== 'rollback') throw e; });
    expect(runs).toHaveLength(2);
    expect(runs[0]!.carry_in_entries).toBeGreaterThan(0);
    expect(runs[0]).toEqual(runs[1]);
    // The real activation: no payroll entry at all.
    await q(ctx, ACTIVATE, [randomUUID(), '2026-04-01']);
    expect(await carried(n)).toEqual([]);
    await expectLedgerClean(t, ctx);
  });
});
