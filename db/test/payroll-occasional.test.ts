// W4-4 (1030-1031): occasional outside workers. Invented people only. The golden arithmetic (half away from zero to
// the centime), the dated legal row (parameter_missing with no row, rate_unverified until signed), the posting
// (Dr 61351 / Cr 44525 / Cr 5141, balanced, journal BQ), the reversal (owner), the rights, the payroll switch, the
// yearly list, and the AI wall (functions refuse; the ledger entry is hidden whole; the bank row of the checks too).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, payrollRatesUnsigned, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
let t: TestDb;
let a: SeededCompany; // ledger live from 2026-01-01
let off: SeededCompany; // ledger off
const as = (co: SeededCompany, role: Role, deviceId = co.deviceId): UserCtx => ({ companyId: co.companyId, userId: co.userIds[role], deviceId });
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));
const ai = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, async (x) => {
  await x("SELECT set_config('app.ai_channel', '1', true)");
  return x<T & Json>(sql, args);
});

const SAVE = 'SELECT app.payroll_occasional_payee_save_once($1, $2, $3, $4, $5)::text AS id';
const CREATE = 'SELECT app.payroll_occasional_create_once($1, $2, $3, $4, $5, $6)::text AS id';
const CONFIRM = 'SELECT app.payroll_occasional_confirm_once($1, $2)::text AS id';
const REVERSE = 'SELECT app.payroll_occasional_reverse_once($1, $2, $3)::text AS id';
const DISCARD = 'SELECT app.payroll_occasional_discard_once($1, $2)::text AS id';
const GET = 'SELECT app.payroll_occasional_get($1) AS p';
const SIGN = `SELECT app.admin_verify_legal_parameter('payroll.occasional_withholding', '2026-01-01', 'Comptable fictif',
               '2026-12-01T09:00:00Z', 'Lettre fictive')`;

/** [gross, rate_bp, withholding, net]: hand-computed, half away from zero to the centime. */
export const GOLDEN: [number, number, number, number][] = [
  [100000, 3000, 30000, 70000], // 1 000,00 DH at 30 %
  [1, 3000, 0, 1], // 0,3 centime -> 0
  [2, 3000, 1, 1], // 0,6 -> 1
  [5, 3000, 2, 3], // 1,5 -> 2 (half away from zero, not to even)
  [15, 3000, 5, 10], // 4,5 -> 5
  [25, 3000, 8, 17], // 7,5 -> 8
  [123457, 3000, 37037, 86420], // 37 037,1 -> 37 037
  [333335, 3000, 100001, 233334], // 100 000,5 -> 100 001
  [100000000, 3000, 30000000, 70000000], // the ceiling, 1 000 000 DH
  [7, 2500, 2, 5], // 1,75 -> 2 (another rate)
  [12345, 0, 0, 12345], // a 0 % row
];

async function payee(co: SeededCompany, name: string, cin: string): Promise<string> {
  return (await one<{ id: string }>(as(co, 'rh'), SAVE, [randomUUID(), null, name, cin, 'Adresse fictive, Casablanca'])).id;
}
async function draft(co: SeededCompany, who: string, paidOn: string, gross: number, method = 'virement'): Promise<string> {
  return (await one<{ id: string }>(as(co, 'rh'), CREATE, [randomUUID(), who, paidOn, gross, 'Peinture fictive d’un local', method])).id;
}
const entryOf = async (co: SeededCompany, payment: string, event = 'post') => (await admin<{ id: string | null }>(
  `SELECT entry_id::text AS id FROM ledger_source_events WHERE company_id = $1 AND source_type = 'occasional_payment'
      AND source_id = $2 AND source_event = $3`, [co.companyId, payment, event]))[0]?.id ?? null;
const linesOf = (entry: string) => admin<{ code: string; debit: string; credit: string }>(
  `SELECT a.code, l.debit_centimes::text AS debit, l.credit_centimes::text AS credit
     FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.line_no`, [entry]);

beforeAll(async () => {
  t = await createTestDb();
  await payrollRatesUnsigned(t); // the gate before any evidence; 1640 itself: db/test/payroll-open.test.ts
  a = await seedCompany(t, 'Occasionnels fictifs A');
  off = await seedCompany(t, 'Occasionnels fictifs sans compta');
  for (const co of [a, off]) await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  await ledgerOn(t, a.companyId, '2026-01-01');
}, 240_000);

afterAll(async () => { await t?.db.close(); });

describe('data and the legal row', () => {
  it('the payee and payment tables are walled like the pay tables: forced RLS, owner app_owner, no direct read', async () => {
    for (const table of ['occasional_payees', 'occasional_payments', 'ledger_occasional_payment_events']) {
      await expect(q(as(a, 'owner'), `SELECT count(*) FROM public.${table}`)).rejects.toMatchObject({ code: '42501' });
    }
    for (const table of ['occasional_payees', 'occasional_payments']) {
      expect(await admin(`SELECT c.relforcerowsecurity AS forced, c.relrowsecurity AS enabled, pg_get_userbyid(c.relowner) AS owner
                            FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${table}`]))
        .toEqual([{ forced: true, enabled: true, owner: 'app_owner' }]);
      const [pol] = await admin<{ expr: string; roles: string }>(
        `SELECT string_agg(coalesce(qual, '') || ' ' || coalesce(with_check, ''), ' ') AS expr, string_agg(roles::text, ',') AS roles
           FROM pg_policies WHERE schemaname = 'public' AND tablename = $1`, [table]);
      expect(pol!.roles).toBe('{app_owner}');
      expect(pol!.expr).toMatch(/payroll\.view/);
      expect(pol!.expr).toMatch(/_payroll_ai_channel/);
      expect(pol!.expr).toMatch(/payroll_enabled/);
    }
  });

  it('the rate is the 2026 legal row with its official source, unsigned; no row for 2025: parameter_missing', async () => {
    expect((await one(as(a, 'rh'), "SELECT app.payroll_occasional_rate('2026-06-15') AS r")).r).toEqual({
      code: 'payroll.occasional_withholding', rate_bp: 3000, valid_from: '2026-01-01', valid_to: '2026-12-31',
      source_url: 'https://www.finances.gov.ma/Publication/dgi/2025/CGI-2026-FR.pdf', source_date: '2026-01-05', verified: false,
    });
    await expect(q(as(a, 'rh'), "SELECT app.payroll_occasional_rate('2025-06-15') AS r")).rejects.toThrow('parameter_missing');
    const who = await payee(a, 'Prestataire fictif 2025', 'ZA100001');
    await expect(q(as(a, 'rh'), CREATE, [randomUUID(), who, '2025-06-15', 100000, 'Travail fictif', 'virement']))
      .rejects.toThrow('parameter_missing');
  });

  it('golden arithmetic: gross × rate, half away from zero to the centime; net = gross − withholding', async () => {
    for (const [gross, bp, withholding, net] of GOLDEN) {
      expect([gross, bp, await admin('SELECT withholding::int AS w, net::int AS n FROM app._occasional_amounts($1, $2)', [gross, bp])])
        .toEqual([gross, bp, [{ w: withholding, n: net }]]);
    }
    await expect(admin('SELECT * FROM app._occasional_amounts(0, 3000)')).rejects.toThrow('invalid_input');
    // app_user cannot call the helpers directly.
    await expect(q(as(a, 'owner'), 'SELECT * FROM app._occasional_amounts(100, 3000)')).rejects.toMatchObject({ code: '42501' });
  });

  it('a draft stores the amounts of the row (the CHECK holds them); CIN unique; no future date; no cash', async () => {
    const who = await payee(a, 'Menuisier fictif', 'ZA100002');
    const id = await draft(a, who, '2026-03-10', 333335);
    expect((await one(as(a, 'rh'), GET, [id])).p).toMatchObject({
      status: 'brouillon', number: null, gross_centimes: 333335, rate_bp: 3000, withholding_centimes: 100001, net_centimes: 233334,
      payee: { full_name: 'Menuisier fictif', cin: 'ZA100002', rib_last4: null },
      rate: { code: 'payroll.occasional_withholding', valid_from: '2026-01-01' },
    });
    await expect(q(as(a, 'rh'), SAVE, [randomUUID(), null, 'Autre nom', 'za 100002', 'Rabat'])).rejects.toThrow('duplicate_id_number');
    await expect(q(as(a, 'rh'), CREATE, [randomUUID(), who, '2099-01-01', 1000, 'x', 'virement'])).rejects.toThrow('invalid_date');
    await expect(q(as(a, 'rh'), CREATE, [randomUUID(), who, '2026-03-10', 1000, 'x', 'especes'])).rejects.toThrow('invalid_input');
    // Virement only for now (Fable review): a cheque is refused in words, and the table holds no cheque either.
    await expect(q(as(a, 'rh'), CREATE, [randomUUID(), who, '2026-03-10', 1000, 'x', 'cheque'])).rejects.toThrow('occasional_cheque_unsupported');
    await expect(admin(`UPDATE occasional_payments SET method = 'cheque' WHERE id = $1`, [id])).rejects.toThrow(/check/i);
    await expect(admin(`UPDATE occasional_payments SET net_centimes = net_centimes + 1 WHERE id = $1`, [id])).rejects.toThrow(/check/i);
    // The same event again answers the first result; a discarded draft is never numbered.
    expect((await one(as(a, 'rh'), DISCARD, [randomUUID(), id])).id).toBe(id);
    expect((await one(as(a, 'rh'), GET, [id])).p).toMatchObject({ status: 'annule', number: null, cancel_reason: null });
    await expect(q(as(a, 'owner'), CONFIRM, [randomUUID(), id])).rejects.toThrow('already_decided');
  });
});

describe('confirm, posting and reversal (ledger live)', () => {
  let who: string;
  let pay1: string;
  let pay2: string;
  beforeAll(async () => {
    who = await payee(a, 'Électricien fictif', 'ZA100003');
    pay1 = await draft(a, who, '2026-04-20', 100000);
    pay2 = await draft(a, who, '2026-05-05', 123457);
  });

  it('confirming refuses an unsigned rate (rate_unverified); signed: numbered, posted, balanced, ledger clean', async () => {
    await expect(q(as(a, 'rh'), CONFIRM, [randomUUID(), pay1])).rejects.toThrow('rate_unverified');
    await admin(SIGN);
    expect((await one(as(a, 'rh'), CONFIRM, [randomUUID(), pay1])).id).toBe(pay1);
    const p = (await one(as(a, 'rh'), GET, [pay1])).p;
    expect(p).toMatchObject({ status: 'valide', number: 'OCC-2026-0001', withholding_centimes: 30000, net_centimes: 70000 });
    const entry = await entryOf(a, pay1);
    expect(entry).not.toBeNull();
    expect(await admin('SELECT j.code AS journal, e.label, e.entry_date::text AS d, e.origin FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id WHERE e.id = $1', [entry]))
      .toEqual([{ journal: 'BQ', label: 'Paiement occasionnel OCC-2026-0001', d: '2026-04-20', origin: 'auto' }]);
    expect(await linesOf(entry!)).toEqual([
      { code: '61351', debit: '100000', credit: '0' },
      { code: '44525', debit: '0', credit: '30000' },
      { code: '5141', debit: '0', credit: '70000' },
    ]);
    // No name in the books.
    expect(JSON.stringify(await admin('SELECT label FROM ledger_lines WHERE entry_id = $1', [entry]))).not.toMatch(/fictif/i);
    expect((await one(as(a, 'rh'), CONFIRM, [randomUUID(), pay2])).id).toBe(pay2);
    expect(await linesOf((await entryOf(a, pay2))!)).toEqual([
      { code: '61351', debit: '123457', credit: '0' },
      { code: '44525', debit: '0', credit: '37037' },
      { code: '5141', debit: '0', credit: '86420' },
    ]);
    await expect(q(as(a, 'rh'), CONFIRM, [randomUUID(), pay1])).rejects.toThrow('already_decided');
    await expectLedgerClean(t, as(a, 'owner'));
  });

  it('the yearly list: confirmed payments per payee, drafts and other years left out', async () => {
    const extra = await draft(a, who, '2026-06-01', 5);
    const y = (await one(as(a, 'rh'), 'SELECT app.payroll_occasional_year(2026) AS y')).y;
    expect(y.company).toMatchObject({ name: expect.any(String) });
    expect(y.rows.filter((r: Json) => r.payee_id === who)).toEqual([{
      payee_id: who, full_name: 'Électricien fictif', cin: 'ZA100003', address: 'Adresse fictive, Casablanca', payments: 2,
      gross_centimes: 223457, withholding_centimes: 67037, net_centimes: 156420,
    }]);
    expect((await one(as(a, 'rh'), 'SELECT app.payroll_occasional_year(2025) AS y')).y.rows).toEqual([]);
    await q(as(a, 'rh'), DISCARD, [randomUUID(), extra]);
  });

  it('reversing is the owner\'s, needs a reason, mirrors the entry; the number stays used and the list drops it', async () => {
    await expect(q(as(a, 'rh'), REVERSE, [randomUUID(), pay2, 'Erreur fictive'])).rejects.toThrow('forbidden_role');
    await expect(q(as(a, 'owner'), REVERSE, [randomUUID(), pay2, '   '])).rejects.toThrow('reason_required');
    expect((await one(as(a, 'owner'), REVERSE, [randomUUID(), pay2, 'Erreur fictive'])).id).toBe(pay2);
    expect((await one(as(a, 'rh'), GET, [pay2])).p).toMatchObject({ status: 'annule', number: 'OCC-2026-0002', cancel_reason: 'Erreur fictive' });
    const mirror = await entryOf(a, pay2, 'reverse');
    expect(await linesOf(mirror!)).toEqual(expect.arrayContaining([
      { code: '61351', debit: '0', credit: '123457' }, { code: '44525', debit: '37037', credit: '0' }, { code: '5141', debit: '86420', credit: '0' },
    ]));
    expect(await admin('SELECT reverses_id::text AS r FROM ledger_entries WHERE id = $1', [mirror])).toEqual([{ r: await entryOf(a, pay2) }]);
    const y = (await one(as(a, 'rh'), 'SELECT app.payroll_occasional_year(2026) AS y')).y;
    expect(y.rows.find((r: Json) => r.payee_id === who)).toMatchObject({ payments: 1, gross_centimes: 100000 });
    await expectLedgerClean(t, as(a, 'owner'));
    // A new payment of the year takes the next number.
    const pay3 = await draft(a, who, '2026-07-01', 1000);
    await q(as(a, 'rh'), CONFIRM, [randomUUID(), pay3]);
    expect((await one(as(a, 'rh'), GET, [pay3])).p.number).toBe('OCC-2026-0003');
  });

  it('confirm checks the three accounts exist now, ledger live or not (rule_missing)', async () => {
    const co = await seedCompany(t, 'Occasionnels fictifs sans règle');
    await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    const w = await payee(co, 'Vitrier fictif', 'ZE100001');
    const id = await draft(co, w, '2026-02-03', 10000);
    await admin("DELETE FROM ledger_account_rules WHERE company_id = $1 AND key = 'occasional_pay'", [co.companyId]);
    await expect(q(as(co, 'rh'), CONFIRM, [randomUUID(), id])).rejects.toThrow('rule_missing');
    expect((await one(as(co, 'rh'), GET, [id])).p).toMatchObject({ status: 'brouillon', number: null });
  });

  it('a locked occasional payment cannot be reversed or joined by another confirmation', async () => {
    const co = await seedCompany(t, 'TEST clôture occasionnels');
    await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    await ledgerOn(t, co.companyId, '2026-01-01');
    const w = await payee(co, 'Prestataire fictif', 'ZB100009');
    const posted = await draft(co, w, '2026-04-08', 100000);
    const pending = await draft(co, w, '2026-04-20', 120000);
    await q(as(co, 'rh'), CONFIRM, [randomUUID(), posted]);
    const entry = await entryOf(co, posted);
    expect(entry).toBeTruthy();
    await lockPeriodForTest(t, co.companyId, 2026, 4);
    await expect(q(as(co, 'owner'), REVERSE, [randomUUID(), posted, 'TEST correction'])).rejects.toThrow('period_locked');
    await expect(q(as(co, 'rh'), CONFIRM, [randomUUID(), pending])).rejects.toThrow('period_locked');
    expect(await entryOf(co, posted)).toBe(entry);
    expect(await entryOf(co, posted, 'reverse')).toBeNull();
    expect(await entryOf(co, pending)).toBeNull();
    expect((await one(as(co, 'rh'), GET, [posted])).p.status).toBe('valide');
    expect((await one(as(co, 'rh'), GET, [pending])).p).toMatchObject({ status: 'brouillon', number: null });
  });

  it('ledger off: confirming posts nothing now; the lines wait for the replay (pending events)', async () => {
    const w = await payee(off, 'Plombier fictif', 'ZB100001');
    const id = await draft(off, w, '2026-02-02', 50000);
    expect((await one(as(off, 'rh'), CONFIRM, [randomUUID(), id])).id).toBe(id);
    expect(await entryOf(off, id)).toBeNull();
    expect(await admin(`SELECT source_type, source_event, event_date::text AS d FROM app._ledger_pending_events($1)
                         WHERE source_id = $2`, [off.companyId, id])).toEqual([{ source_type: 'occasional_payment', source_event: 'post', d: '2026-02-02' }]);
    expect(await admin('SELECT lines FROM ledger_occasional_payment_events WHERE payment_id = $1', [id])).toEqual([{ lines: [
      { key: 'occasional_pay', debit: 50000, credit: 0 }, { key: 'payroll_ir', debit: 0, credit: 15000 }, { key: 'bank', debit: 0, credit: 35000 },
    ] }]);
  });
});

describe('rights and the payroll switch', () => {
  it('admin, finance and comptable_lecture are refused everywhere; rh prepares and confirms', async () => {
    for (const role of ['admin', 'finance', 'comptable_lecture', 'ventes'] as const) {
      await expect(q(as(a, role), 'SELECT app.payroll_occasional_list(2026) AS l'), role).rejects.toThrow('forbidden_role');
      await expect(q(as(a, role), SAVE, [randomUUID(), null, 'X', 'ZC100001', 'Y']), role).rejects.toThrow('forbidden_role');
      await expect(q(as(a, role), CONFIRM, [randomUUID(), randomUUID()]), role).rejects.toThrow('forbidden_role');
    }
    expect((await q(as(a, 'rh'), 'SELECT app.payroll_occasional_list(2026) AS l'))[0]!.l.length).toBeGreaterThan(0);
  });

  it('payroll switched off: every function answers forbidden_role', async () => {
    const co = await seedCompany(t, 'Occasionnels fictifs paie coupée');
    await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(false)');
    await expect(q(as(co, 'owner'), 'SELECT app.payroll_occasional_payees_list() AS l')).rejects.toThrow('forbidden_role');
    await expect(q(as(co, 'owner'), SAVE, [randomUUID(), null, 'X', 'ZD100001', 'Y'])).rejects.toThrow('forbidden_role');
  });
});

describe('later migrations keep the branches', () => {
  it('the replay, the AI ledger wall, the treasury check and the bank flag still carry occasional payments', async () => {
    const def = async (sig: string) => (await admin<{ d: string }>('SELECT pg_get_functiondef($1::regprocedure) AS d', [sig]))[0]!.d;
    expect(await def('app._ledger_pending_events(uuid)')).toContain("'occasional_payment'");
    expect(await def('app._ledger_event_post(text,uuid,text)')).toContain('app._ledger_from_occasional_payment');
    const wall = await def('app._ledger_ai_hidden_entries(uuid)');
    expect(wall).toContain("e.source_type IN ('pay_run', 'occasional_payment')");
    expect(wall).toContain("o.source_type IN ('pay_run', 'occasional_payment')");
    expect(wall).toContain("k.key = 'occasional_pay'");
    expect(await def('app._ledger_checks_treasury(date)')).toContain('ledger_occasional_payment_events');
    expect(await def('app.bank_statement_grid_once(uuid,uuid,date,date,bigint,bigint,jsonb,text)')).toContain('occasional_payee_name_tokens');
    expect(await admin('SELECT app._ledger_occasional_wired() AS w')).toEqual([{ w: true }]);
  });
});

describe('bank lines naming a payee are personal (1032)', () => {
  it('per payee, outflows only: a receipt or a supplier line sharing one name stays unflagged and keeps its proposals', async () => {
    const co = await seedCompany(t, 'Occasionnels fictifs banque');
    await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    const account = randomUUID();
    const key = randomUUID();
    await admin('INSERT INTO company_file_keys(id,company_id,wrapped_key) VALUES ($1,$2,$3)', [key, co.companyId, 'test:' + Buffer.alloc(60).toString('base64')]);
    await admin(`INSERT INTO bank_accounts(company_id,id,label,bank_name,rib_key_id,rib_enc,rib_last4)
      VALUES ($1,$2,'Compte fictif','Banque fictive',$3,$4,'0000')`, [co.companyId, account, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)])]);
    await payee(co, 'Mohamedfictif Âlamifictif', 'ZF100001');
    await payee(co, 'Zorrofictif', 'ZF100002');
    const { customer } = await seedPartners(t, co);
    const receipt = (await one<{ id: string }>(as(co, 'owner'), "SELECT app.record_customer_payment($1,'transfer',500000,'2026-11-02') AS id", [customer])).id;
    const lines = [
      ['2026-11-02', 'VIR RECU MOHAMEDFICTIF CLIENT', '500000', '12500000'], // receipt, one shared first name: no
      ['2026-11-03', 'VIR MOHAMEDFICTIF ALAMIFICTIF', '-70000', '12430000'], // outflow, both tokens of one payee: yes
      ['2026-11-04', 'ALAMIFICTIF TRANS', '-1000', '12429000'], // outflow, one token of a two-word payee: no
      ['2026-11-05', 'VIR ZORROFICTIF', '-2000', '12427000'], // outflow, the only token of a one-word payee: yes
      ['2026-11-06', 'VERSEMENT ZORROFICTIF', '3000', '12430000'], // receipt naming the one-word payee: no
      ['2026-11-07', 'VIR MOHAMEDFICTIF ZORROFICTIF', '-4000', '12426000'], // one token each of two payees: the one-word one: yes
    ];
    const statement = (await one<{ id: string }>(as(co, 'owner'), "SELECT app.bank_statement_grid_once($1,$2,'2026-11-01','2026-11-30',12000000,12426000,$3) AS id",
      [randomUUID(), account, JSON.stringify(lines)])).id;
    const labels = async (role: Role) => (await q<{ label: string }>(as(co, role), 'SELECT label FROM app.bank_lines($1) ORDER BY line_no', [statement])).map((r) => r.label);
    const M = 'Virement — masqué';
    expect(await labels('finance')).toEqual(['VIR RECU MOHAMEDFICTIF CLIENT', M, 'ALAMIFICTIF TRANS', M, 'VERSEMENT ZORROFICTIF', M]);
    expect(await labels('owner')).toEqual(lines.map((l) => l[1]));
    expect((await admin<{ personal: boolean }>('SELECT personal FROM bank_statement_lines WHERE statement_id = $1 ORDER BY line_no', [statement]))
      .map((r) => r.personal)).toEqual([false, true, false, true, false, true]);
    // The customer receipt still gets its match proposal (a personal line would get none, 0269).
    const [first] = await q<{ id: string }>(as(co, 'owner'), 'SELECT id FROM app.bank_lines($1) ORDER BY line_no LIMIT 1', [statement]);
    expect((await q<{ target_id: string }>(as(co, 'owner'), 'SELECT target_id FROM app.bank_line_choices($1)', [first!.id])).map((r) => r.target_id))
      .toContain(receipt);
    expect(await admin('SELECT token FROM occasional_payee_name_tokens WHERE company_id = $1 ORDER BY token', [co.companyId]))
      .toEqual([{ token: 'alamifictif' }, { token: 'mohamedfictif' }, { token: 'zorrofictif' }]);
    await expect(q(as(co, 'owner'), 'SELECT count(*) FROM occasional_payee_name_tokens')).rejects.toMatchObject({ code: '42501' });
  });
});

describe('AI wall', () => {
  it('on an AI channel every occasional function refuses before anything is read', async () => {
    for (const sql of ['SELECT app.payroll_occasional_list(2026) AS l', 'SELECT app.payroll_occasional_payees_list() AS l',
      "SELECT app.payroll_occasional_rate('2026-06-01') AS r", 'SELECT app.payroll_occasional_year(2026) AS y']) {
      await expect(ai(as(a, 'owner'), sql), sql).rejects.toThrow('forbidden_role');
    }
    await expect(ai(as(a, 'owner'), CONFIRM, [randomUUID(), randomUUID()])).rejects.toThrow('forbidden_role');
  });

  it('the ledger entries are hidden whole from an AI channel; a person sees them; the bank row of the checks too', async () => {
    const entries = (await admin<{ id: string }>(
      "SELECT id::text FROM ledger_entries WHERE company_id = $1 AND source_type = 'occasional_payment' ORDER BY seq", [a.companyId])).map((r) => r.id);
    const mirrors = (await admin<{ id: string }>(
      `SELECT r.id::text FROM ledger_entries r JOIN ledger_entries o ON o.id = r.reverses_id
        WHERE o.company_id = $1 AND o.source_type = 'occasional_payment'`, [a.companyId])).map((r) => r.id);
    expect(entries.length).toBeGreaterThanOrEqual(3);
    const hidden = 'SELECT app._ledger_ai_hidden_entries($1)::text[] AS h';
    expect((await one(as(a, 'owner'), hidden, [a.companyId])).h).toEqual([]);
    expect([...(await ai(as(a, 'owner'), hidden, [a.companyId]))[0]!.h].sort()).toEqual([...new Set([...entries, ...mirrors])].sort());
    const list = "SELECT entry_id::text AS id, source_type FROM app.ledger_entries_list(NULL, '2026-01-01', '2026-12-31', NULL, 1000)";
    expect((await q(as(a, 'finance'), list)).map((r) => r.source_type)).toContain('occasional_payment');
    expect((await ai(as(a, 'finance'), list)).map((r) => r.source_type)).not.toContain('occasional_payment');
    await expect(ai(as(a, 'owner'), 'SELECT app.ledger_entry($1) AS e', [entries[0]])).rejects.toThrow('not_found');
    expect(await ai(as(a, 'owner'), "SELECT count(*)::int AS n FROM ledger_lines l JOIN ledger_accounts x ON x.id = l.account_id WHERE x.code = '61351'"))
      .toEqual([{ n: 0 }]);
    // Bank vs typed balance: a person keeps the information row; an AI caller of this company gets none.
    await admin('INSERT INTO bank_balance_entries (company_id, as_of, amount_centimes, entered_by) VALUES ($1, $2, $3, $4)',
      [a.companyId, '2026-11-30', 0, a.userIds.owner]);
    const bankRow = "SELECT code FROM app.ledger_checks() WHERE code = 'bank_vs_typed'";
    expect(await q(as(a, 'owner'), bankRow)).toEqual([{ code: 'bank_vs_typed' }]);
    expect(await ai(as(a, 'owner'), bankRow)).toEqual([]);
    // The AI's core rows stay balanced without the hidden entries.
    expect((await ai(as(a, 'owner'), "SELECT diff_centimes::text AS d FROM app.ledger_checks() WHERE code = 'balanced'"))).toEqual([{ d: '0' }]);
  });
});
