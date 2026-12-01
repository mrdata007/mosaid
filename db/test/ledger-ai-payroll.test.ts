// 0971: an AI channel (app.ai_channel = '1') or a connector never sees a payroll ledger entry: not in the lists, not in
// one entry, not in any balance or total, not in the checks (the payroll_net_due row), not by a direct table read.
// A person sees everything as before. Invented people only: the golden payslip G1 (C6 helpers), March 2026.
// The strongest form: what the AI reads AFTER the pay run is posted equals what a person read BEFORE it.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GOLDEN } from '../scripts/payroll-golden.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
let t: TestDb;
let p: SeededCompany;
let connector: string;
let run: string;
let payEntry: string;
const ids: Record<string, string> = {};

const as = (co: SeededCompany, role: Role, deviceId = co.deviceId): UserCtx => ({ companyId: co.companyId, userId: co.userIds[role], deviceId });
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));
const ai = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, async (x) => {
  await x("SELECT set_config('app.ai_channel', '1', true)");
  return x<T & Json>(sql, args);
});

const TERMS = 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)::text AS id';
const FACTS = 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)::text AS id';

/** Every ledger read an AI-reachable path could use, as one snapshot (money as text: exact). */
const READS = {
  entries: ["SELECT entry_id::text, journal, label, total_centimes::text, source_type FROM app.ledger_entries_list(NULL, '2026-01-01', '2026-12-31', NULL, 1000) ORDER BY row_cursor", () => []],
  trial: ["SELECT account_code, opening_debit::text, opening_credit::text, period_debit::text, period_credit::text, closing_debit::text, closing_credit::text FROM app.ledger_trial_balance('2026-01-01', '2026-12-31') ORDER BY account_code", () => []],
  trial2: ["SELECT account_code, closing_debit::text, closing_credit::text FROM app.ledger_trial_balance('2026-01-01', '2026-12-31', 2) ORDER BY account_code", () => []],
  lines4432: ["SELECT line_id::text, debit_centimes::text, credit_centimes::text FROM app.ledger_account_lines($1, '2026-01-01', '2026-12-31', NULL, 1000)", (i) => [i['4432']]],
  lines61711: ["SELECT line_id::text, debit_centimes::text, credit_centimes::text FROM app.ledger_account_lines($1, '2026-01-01', '2026-12-31', NULL, 1000)", (i) => [i['61711']]],
  bilan: ["SELECT section, ord, amount::text FROM app.ledger_balance_sheet('2026-12-31') ORDER BY section, ord", () => []],
  cpc: ["SELECT section, ord, amount::text FROM app.ledger_cpc('2026-01-01', '2026-12-31') ORDER BY section, ord", () => []],
  checks: ['SELECT code, expected_centimes::text, actual_centimes::text, diff_centimes::text FROM app.ledger_checks() ORDER BY code', () => []],
  checksMarch: ["SELECT code, expected_centimes::text, actual_centimes::text FROM app.ledger_checks('2026-03-31') ORDER BY code", () => []],
  tableEntries: ['SELECT id::text, source_type, total_centimes::text FROM ledger_entries ORDER BY seq', () => []],
  tableLines: ['SELECT l.id::text, l.debit_centimes::text, l.credit_centimes::text FROM ledger_lines l ORDER BY l.entry_id, l.line_no', () => []],
  unbalanced: ['SELECT entry_id::text FROM ledger_unbalanced', () => []],
} satisfies Record<string, [string, (ids: Record<string, string>) => unknown[]]>;
type Snapshot = Record<keyof typeof READS, Json[]>;
async function snapshot(read: (sql: string, args: unknown[]) => Promise<Json[]>): Promise<Snapshot> {
  const out: Record<string, Json[]> = {};
  for (const [k, [sql, args]] of Object.entries(READS)) out[k] = await read(sql, args(ids));
  return out as Snapshot;
}
const human = (ctx: UserCtx) => snapshot((sql, args) => q(ctx, sql, args));
const model = (ctx: UserCtx) => snapshot((sql, args) => ai(ctx, sql, args));

let before: Snapshot;

beforeAll(async () => {
  t = await createTestDb();
  p = await seedCompany(t, 'Paie cachée à l’IA fictive');
  await q(as(p, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  await ledgerOn(t, p.companyId, '2026-01-01');
  const [device] = await admin<{ id: string }>(
    `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind)
     VALUES ($1, 'Connecteur de test', $2, $2, 'connector') RETURNING id::text AS id`, [p.companyId, p.userIds.owner]);
  connector = device!.id;
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
  for (const code of ['4432', '61711', '6147', '5141', '1191']) {
    ids[code] = (await admin<{ id: string }>('SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2', [p.companyId, code]))[0]!.id;
  }
  // An ordinary entry of the same month, so the AI's lists are not empty.
  await q(as(p, 'owner'), "SELECT app.post_ledger_entry_once($1, 'OD', '2026-03-10'::date, 'Frais bancaires fictifs', '', $2::jsonb)::text AS id",
    [randomUUID(), JSON.stringify([{ account: '6147', debit: 12500 }, { account: '5141', credit: 12500 }])]);

  // G1 (C6 helpers): pay terms and facts, typed time, checked by the owner.
  const g = GOLDEN.find((x) => x.id === 'G1')!;
  const i = g.inputs as Json;
  const [emp] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on)
     VALUES ($1, 'G1 fictif', 'p/face.jpg', 0, 'permanent', 'TAIL0001', 'immatricule', '2015-01-01') RETURNING id::text AS id`, [p.companyId]);
  const amount = i.pay_basis === 'mois' ? i.base_monthly_centimes : i.pay_basis === 'jour' ? i.day_rate_centimes : i.hourly_rate_centimes;
  const rh = as(p, 'rh');
  await q(rh, TERMS, [randomUUID(), emp!.id, '2026-01-01', i.pay_basis, amount, 'manual', i.seniority_start ?? null, false, 'cdi']);
  await q(rh, FACTS, [randomUUID(), emp!.id, '2026-01-01', i.dependents ?? 0, 'marie', null, 'virement']);
  const typed: Json = {};
  for (const k of ['full_days', 'half_days', 'worked_minutes', 'absence_days', 'overtime_minutes']) if (i[k] !== undefined) typed[k] = i[k];
  run = (await one<{ id: string }>(rh, 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), 2026, 3])).id;
  await q(rh, 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)::text AS id', [randomUUID(), run, emp!.id, JSON.stringify(typed)]);
  await q(rh, 'SELECT app.payroll_run_compute($1) AS r', [run]);
  await q(as(p, 'owner'), 'SELECT app.payroll_run_check_once($1, $2)::text AS id', [randomUUID(), run]);

  // What a person reads before the pay run reaches the books.
  before = await human(as(p, 'owner'));
  await q(as(p, 'owner'), 'SELECT app.payroll_run_post_once($1, $2)::text AS id', [randomUUID(), run]);
  payEntry = (await admin<{ id: string }>(
    "SELECT id::text FROM ledger_entries WHERE company_id = $1 AND source_type = 'pay_run' AND source_event = 'post'", [p.companyId]))[0]!.id;
}, 300_000);

afterAll(async () => { await t?.db.close(); });

describe('a posted pay run (G1, March 2026)', () => {
  it('a person sees it everywhere, as before', async () => {
    const owner = as(p, 'owner');
    const now = await human(owner);
    expect(now.entries.map((e) => e.source_type)).toContain('pay_run');
    expect(now.trial.map((r) => r.account_code)).toEqual(expect.arrayContaining(['4432', '61711']));
    expect(now.lines4432).toHaveLength(1);
    expect(now.lines61711).toHaveLength(1);
    expect(now.checks.map((r) => r.code)).toContain('payroll_net_due');
    expect(now.tableEntries.map((e) => e.source_type)).toContain('pay_run');
    expect(now.cpc).not.toEqual(before.cpc);
    expect(await one(owner, 'SELECT app.ledger_entry($1) AS e', [payEntry])).toMatchObject({ e: { source_type: 'pay_run' } });
    await expectLedgerClean(t, owner);
  });

  it('an AI channel reads exactly what a person read before the posting: no entry, no line, no balance, no check row', async () => {
    const owner = as(p, 'owner');
    const seen = await model(owner);
    expect(seen).toEqual(before);
    expect(seen.entries.map((e) => e.label)).toContain('Frais bancaires fictifs');
    expect(seen.checks.find((r) => r.code === 'balanced')).toMatchObject({ diff_centimes: '0' });
    expect(seen.checks.map((r) => r.code)).not.toContain('payroll_net_due');
    await expect(ai(owner, 'SELECT app.ledger_entry($1) AS e', [payEntry])).rejects.toThrow('not_found');
    // The ordinary entry is still readable whole.
    const plain = seen.entries.find((e) => e.label === 'Frais bancaires fictifs')!;
    expect((await ai(owner, 'SELECT app.ledger_entry($1) AS e', [plain.entry_id]))[0]!.e).toMatchObject({ total_centimes: 12500 });
  });

  it('a connector device counts as an AI channel (ledger.view is not connector-safe either); the finance role too', async () => {
    const hidden = 'SELECT app._ledger_ai_hidden_entries($1)::text[] AS h';
    expect((await one(as(p, 'owner'), hidden, [p.companyId])).h).toEqual([]);
    expect((await one(as(p, 'owner', connector), hidden, [p.companyId])).h).toEqual([payEntry]);
    expect((await ai(as(p, 'owner'), hidden, [p.companyId]))[0]!.h).toEqual([payEntry]);
    await expect(q(as(p, 'owner', connector), 'SELECT app.ledger_entry($1) AS e', [payEntry])).rejects.toThrow('forbidden_role');
    expect(await q(as(p, 'owner', connector), 'SELECT count(*)::int AS n FROM ledger_lines')).toEqual([{ n: 0 }]);
    const accountant = as(p, 'finance');
    expect((await human(accountant)).entries.map((e) => e.source_type)).toContain('pay_run');
    expect((await model(accountant)).entries.map((e) => e.source_type)).not.toContain('pay_run');
  });
});

describe('reversal and year-close entries', () => {
  it('a reversed run: neither the posting nor its mirror reaches an AI channel', async () => {
    const owner = as(p, 'owner');
    await q(owner, 'SELECT app.payroll_run_reverse_once($1, $2, $3)::text AS id', [randomUUID(), run, 'Erreur de saisie fictive']);
    const now = await human(owner);
    expect(now.entries.filter((e) => e.source_type === 'pay_run')).toHaveLength(2);
    expect(now.lines4432).toHaveLength(2);
    expect(await model(owner)).toEqual(before);
    await expectLedgerClean(t, owner);
  });

  it('a closing or a-nouveaux entry with a payroll account line is hidden whole; one without stays visible', async () => {
    const owner = as(p, 'owner');
    const post = (origin: string, label: string, account: string, amount: number) => admin(
      `SELECT app._ledger_post($1, 'OD', '2026-12-31'::date, '2026-12-31'::date, $2, 'year_close', $3::uuid, $4, $5, $6::jsonb, 'closing')::text AS id`,
      [p.companyId, origin, randomUUID(), `${origin}:${randomUUID()}`, label,
        JSON.stringify([{ account_id: ids[account], credit: amount }, { account_id: ids['1191'], debit: amount }])]);
    const humanBefore = await human(owner);
    const aiBefore = await model(owner);
    await post('closing', 'Clôture fictive des salaires', '61711', 98765);
    await post('carry_forward', 'À-nouveaux fictifs des salaires dus', '4432', 4321);
    const humanAfter = await human(owner);
    expect(humanAfter.entries.length).toBe(humanBefore.entries.length + 2);
    expect(await model(owner)).toEqual(aiBefore);
    // A closing entry on ordinary accounts is not pay data.
    await post('closing', 'Clôture fictive des frais', '6147', 12500);
    const aiAfter = await model(owner);
    expect(aiAfter.entries.map((e) => e.label)).toContain('Clôture fictive des frais');
    expect(aiAfter.entries.map((e) => e.label)).not.toContain('Clôture fictive des salaires');
  });
});
