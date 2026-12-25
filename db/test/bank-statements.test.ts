import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPg } from '../src/db.js';
import { seedCompany, seedPartners, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let db: TestDb;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db?.db.close(); });

const rows = [
  ['2025-11-01', 'REM FICTIF', '6000000', '18000000'],
  ['2025-11-02', 'CHQ 4471', '-4000000', '14000000'],
  ['2025-11-03', 'FRAIS', '-15000', '13985000'],
  ['2025-11-04', 'VIR CLIENT', '5000000', '18985000'],
  ['2025-11-05', 'VIR INCONNU', '-1250000', '17735000'],
];
const owner = (c: SeededCompany) => ({ companyId: c.companyId, userId: c.userIds.owner });
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function fixture() {
  const company = await seedCompany(db, 'Société fictive');
  const account = randomUUID();
  const key = randomUUID();
  await db.asAdmin(async q => {
    await q('INSERT INTO company_file_keys(id,company_id,wrapped_key) VALUES ($1,$2,$3)',
      [key, company.companyId, 'test:' + Buffer.alloc(60).toString('base64')]);
    await q(`INSERT INTO bank_accounts(company_id,id,label,bank_name,rib_key_id,rib_enc,rib_last4)
      VALUES ($1,$2,'Compte fictif','Banque fictive',$3,$4,'0000')`,
      [company.companyId, account, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)])]);
  });
  return { company, account };
}

function call<T>(f: Fixture, sql: string, args: unknown[] = []) {
  return db.asUser(owner(f.company), q => q<T>(sql, args));
}

async function one(f: Fixture, sql: string, args: unknown[]) {
  const [record] = await call<{ id: string }>(f, sql, args);
  return record!.id;
}

type GridRows = (string | null)[][];
function stage(f: Fixture, lines: GridRows = rows, closing = '17735000', event = randomUUID()) {
  return one(f, "SELECT app.bank_statement_grid_once($1,$2,'2025-11-01','2025-11-30',12000000,$3,$4) AS id",
    [event, f.account, closing, JSON.stringify(lines)]);
}

const linesOf = (f: Fixture, statement: string) =>
  call<{ id: string; label: string; accountant_review:boolean }>(f, 'SELECT id,label,accountant_review FROM app.bank_lines($1)', [statement]);
const statementOf = (f: Fixture, id: string) =>
  call<{ status: string; checks: object[] }>(f, 'SELECT status,checks FROM app.bank_statements_list() WHERE id=$1', [id]);
const propose = (f: Fixture, id: string) =>
  call<{ target_id: string; action: string }>(f, 'SELECT target_id,action FROM app.bank_line_choices($1)', [id]);
const confirmSql = 'SELECT app.bank_confirm_once($1,$2,$3) AS id';
type Item = { kind: string; id: string; amount: string; action: string };
const confirm = (f: Fixture, line: string, items: Item[], event = randomUUID()) =>
  one(f, confirmSql, [event, line, JSON.stringify(items)]);
const link = (id: string, amount: string): Item => ({ id, amount, kind: 'payment', action: 'link' });

it('refuses an account from another company and an importer without bank.import', async () => {
  const a = await fixture();
  const b = await fixture();
  await expect(stage({ ...b, account: a.account })).rejects.toThrow('not_found');
  await expect(db.asUser({ ...owner(a.company), userId: a.company.userIds.worker }, q =>
    q('SELECT app.bank_statement_grid_once($1,$2,$3,$4,0,0,$5)', [randomUUID(), a.account, '2025-11-01', '2025-11-30', '[]'])))
    .rejects.toThrow('forbidden_role');
});

it('balances to the centime, replays by content and rejects duplicate lines', async () => {
  const a = await fixture();
  const e = randomUUID();
  const id = await stage(a, rows, '17735000', e);
  expect(await stage(a, rows, '17735000', e)).toBe(id);
  await expect(stage(a, rows, '17753000', e)).rejects.toThrow('invalid_event');
  await expect(stage(a)).rejects.toThrow('duplicate_document');
  expect(await statementOf(a, id)).toEqual([{ status: 'balanced', checks: [] }]);
  expect(await linesOf(a, id)).toHaveLength(5);
});

it('masks employee labels and RIBs in SQL and audit, including for a custom bank-only reader', async () => {
  const a = await fixture();
  const b = await fixture();
  await db.asAdmin(q => q("INSERT INTO employees(company_id,display_name,face_photo_path,hourly_cost_centimes) VALUES ($1,'Exemplefictif','test',0)", [a.company.companyId]));
  await db.asUser(owner(a.company), async q => {
    const [r] = await q<{ id: string }>("SELECT app.create_role('Banque fictive',NULL,false) AS id");
    await q("SELECT app.set_role_permissions($1,ARRAY['bank.view'])", [r!.id]);
    await q('SELECT app.set_member_role($1,$2)', [a.company.userIds.rh, r!.id]);
    const held = await q<{ permission_code: string }>('SELECT permission_code FROM role_permissions WHERE role_id=$1', [r!.id]);
    expect(held.map(p => p.permission_code)).toEqual(expect.arrayContaining(['bank.view', 'cash.view', 'payments.view', 'supplier_payments.view']));
  });
  const data = rows.map(row => row.slice());
  data[3]![1] = 'VIR Exemplefictif';
  data[4]![1] = 'VIR ٠٠٠٠:١١١١:٢٢٢٢:٣٣٣٣:٤٤٤٤:٥٥٥٥';
  const id = await stage(a, data);
  const reader = { companyId: a.company.companyId, userId: a.company.userIds.rh };
  const labels = await db.asUser(reader, q => q<{ label: string }>('SELECT label FROM app.bank_lines($1)', [id]));
  expect(labels.map(r => r.label)).toEqual(['REM FICTIF', 'CHQ 4471', 'FRAIS', 'Virement — masqué', 'Virement — masqué']);
  expect(await linesOf(b, id)).toEqual([]);
  await expect(db.asUser(reader, q => q('SELECT label FROM bank_statement_lines'))).rejects.toMatchObject({ code: '42501' });
  const audit = await call<{ label: string }>(a, "SELECT new_row->>'label' AS label FROM audit_log WHERE table_name='bank_statement_lines'");
  expect(audit).toHaveLength(5);
  expect(audit.every(r => r.label === '[masqué]')).toBe(true);
});

it('keeps personal labels masked until payroll is on and withholds raw statements and running balances from AI', async () => {
  const f = await fixture();
  await db.asAdmin(q => q("INSERT INTO employees(company_id,display_name,face_photo_path,hourly_cost_centimes) VALUES ($1,'Collèguefictif','test',0)", [f.company.companyId]));
  const personal = rows.map(row => row.slice());
  personal[3]![1] = 'VIR Collèguefictif';
  const id = await stage(f, personal);
  // 0972: a Marches company has payroll from its plan; the owner switches it off to start from "off" (was the default).
  await call(f, 'SELECT app.set_payroll_enabled(false)');
  expect((await linesOf(f, id))[3]?.label).toBe('Virement — masqué');
  const readAsAi = (source: Fixture, statement: string) => db.asUser(owner(source.company), async q => {
    await q("SELECT set_config('app.ai_channel', '1', true)");
    return q('SELECT line_no FROM app.bank_lines($1)', [statement]);
  });
  await expect(readAsAi(f, id)).rejects.toThrow('forbidden_role');
  await call(f, 'SELECT app.set_payroll_enabled(true)');
  expect((await linesOf(f, id))[3]?.label).toBe('VIR Collèguefictif');
  await expect(readAsAi(f, id)).rejects.toThrow('forbidden_role');
  const plain = await fixture();
  const plainId = await stage(plain);
  await expect(readAsAi(plain, plainId)).rejects.toThrow('forbidden_role');
});

// 0972: payroll is on by default for Pro / Marches, so the company switch alone must never unmask a salary label. Who
// reads it (app.bank_lines, 0950): payroll on AND the caller holds payroll.view; an AI or connector session never
// (the payroll wall refuses the whole read); everyone else with bank.view sees 'Virement — masqué'.
it('payroll on unmasks a personal label only for a payroll.view holder, never for AI, and not when payroll is off', async () => {
  const f = await fixture();
  await db.asAdmin(q => q("INSERT INTO employees(company_id,display_name,face_photo_path,hourly_cost_centimes) VALUES ($1,'Salariéfictif','test',0)", [f.company.companyId]));
  const personal = rows.map(row => row.slice());
  personal[3]![1] = 'VIR Salariéfictif';
  const id = await stage(f, personal);
  const finance = { companyId: f.company.companyId, userId: f.company.userIds.finance };
  const rights = (ctx: typeof finance) => db.asUser(ctx, q => q<{ bank: boolean; pay: boolean }>(
    "SELECT app.has_permission('bank.view') AS bank, app.has_permission('payroll.view') AS pay"));
  const labelAs = async (ctx: typeof finance) =>
    (await db.asUser(ctx, q => q<{ label: string }>('SELECT label FROM app.bank_lines($1) ORDER BY line_no', [id])))[3]?.label;
  const asAi = (ctx: typeof finance) => db.asUser(ctx, async q => {
    await q("SELECT set_config('app.ai_channel', '1', true)");
    return q('SELECT label FROM app.bank_lines($1)', [id]);
  });

  // Payroll on (plan), a bank reader without payroll rights: masked.
  expect(await rights(finance)).toEqual([{ bank: true, pay: false }]);
  expect(await call<{ on: boolean }>(f, 'SELECT app.payroll_enabled() AS on')).toEqual([{ on: true }]);
  expect(await labelAs(finance)).toBe('Virement — masqué');
  // Payroll on, a payroll.view holder (the owner): shown.
  expect(await labelAs(owner(f.company))).toBe('VIR Salariéfictif');
  // The same bank reader once given payroll.view (and its prerequisite wages.view): shown. The right decides.
  await db.asAdmin(q => q(`INSERT INTO role_permissions (company_id, role_id, permission_code)
    SELECT $1, $2, c FROM unnest(ARRAY['wages.view', 'payroll.view']) c ON CONFLICT DO NOTHING`,
  [f.company.companyId, f.company.roleIds.finance]));
  expect(await rights(finance)).toEqual([{ bank: true, pay: true }]);
  expect(await labelAs(finance)).toBe('VIR Salariéfictif');
  // AI channel: the read is refused whole, payroll right or not.
  await expect(asAi(owner(f.company))).rejects.toThrow('forbidden_role');
  await expect(asAi(finance)).rejects.toThrow('forbidden_role');
  // Payroll off (owner's opt-out): masked even for payroll.view holders.
  await call(f, 'SELECT app.set_payroll_enabled(false)');
  expect(await labelAs(owner(f.company))).toBe('Virement — masqué');
  expect(await labelAs(finance)).toBe('Virement — masqué');
  // Payroll off by plan (Atelier): masked too.
  await call(f, 'SELECT app.set_payroll_enabled(true)');
  await db.asAdmin(q => q(`SELECT app.admin_set_plan_tier($1, 'atelier', 'test 0972')`, [f.company.companyId]));
  expect(await labelAs(owner(f.company))).toBe('Virement — masqué');
  await expect(asAi(owner(f.company))).rejects.toThrow('forbidden_role');
});

it('blocks proposals and confirm on a 180 DH discrepancy, then permits void and corrected import', async () => {
  const f = await fixture();
  const id = await stage(f, rows, '17753000');
  expect(await statementOf(f, id)).toEqual([{ status: 'needs_check', checks: [{ issue: 'closing', gap: '18000' }] }]);
  const [line] = await linesOf(f, id);
  expect(await propose(f, line!.id)).toEqual([]);
  await expect(confirm(f, line!.id, [link(randomUUID(), '1')])).rejects.toThrow('invalid_transition');
  const event = randomUUID();
  for (let i = 0; i < 2; i++) await one(f, 'SELECT app.bank_void_once($1,$2) AS id', [event, id]);
  expect((await statementOf(f, id))[0]!.status).toBe('void');
  expect(await linesOf(f, id)).toHaveLength(5);
  expect((await statementOf(f, await stage(f)))[0]!.status).toBe('balanced');
});

it('offers two exact candidates, links part of each only after confirmation and replays undo', async () => {
  const f = await fixture();
  const other = await fixture();
  const { customer } = await seedPartners(db, f.company);
  const ids = [];
  for (const amount of [6000000, 6000000, 5999999]) {
    ids.push(await one(f, "SELECT app.record_customer_payment($1,'transfer',$2,'2025-11-01') AS id", [customer, amount]));
  }
  const [line] = await linesOf(f, await stage(f));
  expect((await propose(f, line!.id)).map(r => r.target_id).sort()).toEqual(ids.slice(0, 2).sort());
  expect(await propose(other, line!.id)).toEqual([]);
  const matches = () => call<{ id: string }>(f, 'SELECT id FROM app.bank_line_matches($1)', [line!.id]);
  expect(await matches()).toEqual([]);
  const allocation = [link(ids[0]!, '2500000'), link(ids[1]!, '3500000')];
  const event = randomUUID();
  await expect(confirm(other, line!.id, allocation)).rejects.toThrow('not_found');
  await expect(confirm(f, line!.id, [allocation[0]!, link(randomUUID(), '3500000')])).rejects.toThrow('not_found');
  expect(await matches()).toEqual([]);
  expect(await confirm(f, line!.id, allocation, event)).toBe(await confirm(f, line!.id, allocation, event));
  await expect(confirm(f, line!.id, allocation.slice(0, 1), event)).rejects.toThrow('invalid_event');
  await expect(confirm(f, line!.id, allocation)).rejects.toThrow('invalid_amount');
  const matched = await matches();
  expect(matched).toHaveLength(2);
  const undo = randomUUID();
  for (let i = 0; i < 2; i++) await one(f, 'SELECT app.bank_undo_once($1,$2) AS id', [undo, matched[0]!.id]);
  expect(await matches()).toHaveLength(1);
});

async function confirmTwice(f: Fixture, line: string, item: Item) {
  const event = randomUUID();
  if (!db.url) {
    await confirm(f, line, [item], event);
    await confirm(f, line, [item], event);
    return;
  }
  const connections = await Promise.all([openPg(db.url), openPg(db.url)]);
  try {
    await Promise.all(connections.map(async conn => {
      await conn.exec('BEGIN');
      await conn.exec('SET LOCAL ROLE app_user');
      await conn.query("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [f.company.companyId, f.company.userIds.owner]);
    }));
    const results = await Promise.all(connections.map(async conn => {
      try {
        const result = await conn.query(confirmSql, [event, line, JSON.stringify([item])]);
        await conn.exec('COMMIT');
        return result;
      } catch (err) {
        await conn.exec('ROLLBACK');
        throw err;
      }
    }));
    expect(results).toEqual([[{ id: line }], [{ id: line }]]);
  } finally {
    await Promise.all(connections.map(conn => conn.close()));
  }
}

it('reconciles the brief’s slip, outgoing cheque 4471, bank fee and transfer while leaving the unknown line open', async () => {
  const f = await fixture();
  const { customer, supplier } = await seedPartners(db, f.company);
  const checks: string[] = [];
  for (const [number, amount] of [['FICTIF-25', 2500000], ['FICTIF-35', 3500000]]) {
    checks.push(await one(f, "SELECT app.record_customer_payment($1,'cheque',$2,'2025-10-30',$3) AS id",
      [customer, amount, JSON.stringify({ number, bank_name: 'Banque fictive', drawer_name: 'Client fictif' })]));
  }
  const slip = await one(f, 'SELECT app.save_bank_deposit($1) AS id', [JSON.stringify({ payment_ids: checks })]);
  await one(f, "SELECT app.bank_deposit_done_once($1,$2,'2025-10-31') AS id", [randomUUID(), slip]);
  const outgoing = await one(f, `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'cheque', 4000000, '2025-11-01', '{"number":"4471"}', NULL, '[]'::jsonb) AS id`, [supplier]);
  const transfer = await one(f, "SELECT app.record_customer_payment($1,'transfer',5000000,'2025-11-03') AS id", [customer]);
  const id = await stage(f);
  const [depositLine, chequeLine, feeLine, transferLine, unknownLine] = await linesOf(f, id);
  expect(await propose(f, depositLine!.id)).toContainEqual({ target_id: slip, action: 'clear' });
  const statuses = () => call<{ status: string; day: string }>(f, 'SELECT status,status_changed_on::text AS day FROM payments WHERE id=ANY($1::uuid[]) ORDER BY instrument_number', [checks]);
  expect((await statuses()).map(p => p.status)).toEqual(['deposited', 'deposited']);
  await confirmTwice(f, depositLine!.id, { kind: 'deposit', id: slip, amount: '6000000', action: 'clear' });
  expect(await statuses()).toEqual([{ status: 'cleared', day: '2025-11-01' }, { status: 'cleared', day: '2025-11-01' }]);
  await confirm(f, chequeLine!.id, [{ kind: 'payment', id: outgoing, amount: '4000000', action: 'clear' }]);
  const [paid] = await call<{ status: string; day: string }>(f, 'SELECT status,status_changed_on::text AS day FROM payments WHERE id=$1', [outgoing]);
  expect(paid).toEqual({ status: 'cleared', day: '2025-11-02' });
  expect(feeLine!.accountant_review).toBe(true);
  expect(await propose(f, feeLine!.id)).toEqual([]);
  expect(await call(f,'SELECT id FROM app.bank_line_matches($1)',[feeLine!.id])).toEqual([]);
  expect(await call(f,'SELECT id FROM expenses')).toEqual([]);
  await confirm(f, transferLine!.id, [link(transfer, '5000000')]);
  expect(await call(f, 'SELECT status_changed_on::text AS day FROM payments WHERE id=$1', [transfer])).toEqual([{ day: '2025-11-03' }]);
  expect(await call(f, 'SELECT id FROM app.bank_line_matches($1)', [unknownLine!.id])).toEqual([]);
  expect((await statementOf(f, id))[0]!.status).toBe('balanced');
});

it.each([55, 500])('1617 (#99): a slip of %i cheques is matched to its bank line, every cheque cleared, once', async count => {
  const f = await fixture();
  const { customer } = await seedPartners(db, f.company);
  const checks: string[] = [];
  await db.asUser(owner(f.company), async q => {
    for (let i = 1; i <= count; i++) {
      const [p] = await q<{ id: string }>("SELECT app.record_customer_payment($1,'cheque',$2,'2025-10-30',$3) AS id",
        [customer, 1000 + i, JSON.stringify({ number: `GR-${i}`, bank_name: 'Banque fictive', drawer_name: 'Client fictif' })]);
      checks.push(p!.id);
    }
  });
  const total = 1000 * count + (count * (count + 1)) / 2;
  const slip = await one(f, 'SELECT app.save_bank_deposit($1) AS id', [JSON.stringify({ payment_ids: checks })]);
  await one(f, "SELECT app.bank_deposit_done_once($1,$2,'2025-10-31') AS id", [randomUUID(), slip]);
  const id = await stage(f, [['2025-11-01', 'REM FICTIF', String(total), null]], String(12000000 + total));
  const [line] = await linesOf(f, id);
  expect(await propose(f, line!.id)).toContainEqual({ target_id: slip, action: 'clear' });
  const item = { kind: 'deposit', id: slip, amount: String(total), action: 'clear' };
  await expect(confirm(f, line!.id, [{ ...item, amount: String(total - 1) }])).rejects.toThrow('invalid_amount');
  const event = randomUUID();
  await confirm(f, line!.id, [item], event);
  expect(await confirm(f, line!.id, [item], event)).toBe(line!.id);
  expect(await call(f, 'SELECT status::text, count(*)::int AS n FROM payments WHERE id=ANY($1::uuid[]) GROUP BY status', [checks])).toEqual([{ status: 'cleared', n: count }]);
  expect(await db.asAdmin(q => q('SELECT count(*)::int AS n FROM bank_matches WHERE deposit_id=$1', [slip]))).toEqual([{ n: count }]);
  expect((await statementOf(f, id))[0]!.status).toBe('reconciled');
}, 120_000);

it('suggests an opposite-side rejection and bounces a cheque on the bank date only after confirmation', async () => {
  const f = await fixture();
  const { customer } = await seedPartners(db, f.company);
  const p = await one(f,`SELECT app.record_customer_payment($1,'cheque',2500000,'2025-11-01',
    '{"number":"X4471","bank_name":"Fictif","drawer_name":"Test"}') AS id`, [customer]);
  await call(f, "SELECT app.set_payment_status($1,'cleared','2025-11-02')", [p]);
  const [line] = await linesOf(f, await stage(f, [['2025-11-04', 'REJET X4471', '-2500000', null]], '9500000'));
  expect(await propose(f, line!.id)).toEqual([{ target_id: p, action: 'bounce' }]);
  await expect(confirm(f, line!.id, [{ kind: 'payment', id: p, amount: '1000', action: 'bounce' }])).rejects.toThrow('invalid_amount');
  expect(await call(f, 'SELECT status FROM payments WHERE id=$1', [p])).toEqual([{ status: 'cleared' }]);
  await confirm(f, line!.id, [{ kind: 'payment', id: p, amount: '2500000', action: 'bounce' }]);
  expect(await call(f, 'SELECT status,status_changed_on::text AS day FROM payments WHERE id=$1', [p])).toEqual([{ status: 'bounced', day: '2025-11-04' }]);
});

it('sets aside CNSS debits at import and allows an unmatched ordinary line to be flagged by a person', async () => {
  const f = await fixture();
  const [tax, other] = await linesOf(f, await stage(f, [['2025-11-01', 'PRELEVEMENT CNSS 0000 1111 2222 3333 4444 5555', '-100', null],
  ['2025-11-02', 'AUTRE', '-200', null]], '11999700'));
  expect(tax!.accountant_review).toBe(true);
  await one(f, 'SELECT app.bank_accountant_once($1,$2,false) AS id', [randomUUID(), tax!.id]);
  await one(f, 'SELECT app.bank_accountant_once($1,$2,true) AS id', [randomUUID(), other!.id]);
  await expect(confirm(f, other!.id, [link(randomUUID(), '1')])).rejects.toThrow('invalid_transition');
});

it.each(['cheque', 'lcn'])('links a partial %s, then explicitly clears the remaining centime once', async method => {
  const f = await fixture();
  const { customer } = await seedPartners(db, f.company);
  const payment = await one(f, "SELECT app.record_customer_payment($1,$2,100,'2025-11-01',$3) AS id",
    [customer, method, JSON.stringify({ number:'FICTIF123', bank_name:'Test', drawer_name:'Fictif', due_date:'2025-11-01' })]);
  const [early, first, last] = await linesOf(f, await stage(f, [
    ['2025-11-01','Essai','99',null], ['2025-11-02','FICTIF123','99',null], ['2025-11-03','FICTIF123','1',null]], '12000199'));
  const status = () => call(f,'SELECT status FROM payments WHERE id=$1',[payment]);
  const clear = (amount: string) => ({ ...link(payment, amount), action:'clear' });
  await expect(confirm(f,first!.id,[clear('99')])).rejects.toThrow('invalid_amount');
  await confirm(f,first!.id,[link(payment,'99')]);
  expect(await status()).toEqual([{status:'recorded'}]);
  await expect(confirm(f,early!.id,[clear('1')])).rejects.toThrow('invalid_date');
  expect(await propose(f,last!.id)).toContainEqual({target_id:payment,action:'clear'});
  await expect(confirm(f,last!.id,[link(payment,'1')])).rejects.toThrow('invalid_transition');
  await confirmTwice(f,last!.id,clear('1'));
  expect(await status()).toEqual([{status:'cleared'}]);
  const match = await one(f,'SELECT id FROM app.bank_line_matches($1)',[last!.id]);
  const partial = await one(f,'SELECT id FROM app.bank_line_matches($1)',[first!.id]);
  await expect(one(f,'SELECT app.bank_undo_once($1,$2) AS id',[randomUUID(),partial])).rejects.toThrow('invalid_transition');
  expect(await call(f, 'SELECT amount_centimes::text AS amount FROM app.bank_line_matches($1)',[first!.id])).toEqual([{amount:'99'}]);
  expect(await call(f,'SELECT amount_centimes::text AS amount FROM app.bank_line_matches($1)',[last!.id])).toEqual([{amount:'1'}]);
  expect(await propose(f,early!.id)).toEqual([]);
  expect(await call(f,'SELECT manual_override FROM app.bank_line_matches($1)',[first!.id])).toEqual([{manual_override:true}]);
  expect(await call(f,'SELECT manual_override FROM app.bank_line_matches($1)',[last!.id])).toEqual([{manual_override:false}]);
  expect(await call(f, "SELECT new_row->>'manual_override' AS flag FROM audit_log WHERE table_name='bank_matches' AND row_id=$1",[partial])).toEqual([{flag:'true'}]);
  expect(await status()).toEqual([{status:'cleared'}]);
  // 1621: the clearing first, then the part linked before it.
  await one(f,'SELECT app.bank_undo_once($1,$2) AS id',[randomUUID(),match]);
  expect(await status()).toEqual([{status:'recorded'}]);
  expect(await call(f,'SELECT amount_centimes::text AS amount FROM app.bank_line_matches($1)',[first!.id])).toEqual([{amount:'99'}]);
  await one(f,'SELECT app.bank_undo_once($1,$2) AS id',[randomUUID(),partial]);
  expect(await call(f,'SELECT id FROM app.bank_line_matches($1)',[first!.id])).toEqual([]);
});

it('masks account identifiers but preserves ordinary references', async () => {
  const f = await fixture();
  const labels = ['VIR FR76ABCDEF12345', 'compte : 1234567890', 'RIB 12345678901', 'IBAN: 1234567890', 'FR76 ABCD E123 456', 'Compte n° 1234567890', 'REF-12345678901', 'AB12 CLIENT FACTURE', 'AB12 1234 5678 9'];
  const id = await stage(f, labels.map(label => ['2025-11-02',label,'1',null]), '12000009');
  expect((await linesOf(f,id)).map(l => l.label)).toEqual([...Array(6).fill('Virement — masqué'), ...labels.slice(6)]);
  expect(await call(f, "SELECT DISTINCT new_row->>'label' AS label FROM audit_log WHERE table_name='bank_statement_lines'")).toEqual([{label:'[masqué]'}]);
});

it('routes accountant keywords and audits releasing a transport fee for matching', async () => {
  const f = await fixture();
  const labels = ['TVA','timbre','DGI','remboursement prêt','ECH PRET','frais de transport'];
  const lines = await linesOf(f,await stage(f,labels.map(label=>['2025-11-01',label,'1',null]),'12000006'));
  expect(lines.every(l=>l.accountant_review)).toBe(true);
  const line = lines[5]!.id;
  const {customer}=await seedPartners(db,f.company);
  const pay=await one(f,"SELECT app.record_customer_payment($1,'transfer',1,'2025-11-01') AS id",[customer]);
  await one(f,'SELECT app.bank_accountant_once($1,$2,false) AS id',[randomUUID(),line]);
  expect(await propose(f,line)).toContainEqual({target_id:pay,action:'link'});
  expect(await call(f,"SELECT new_row->>'accountant_review' AS flag FROM audit_log WHERE table_name='bank_statement_lines' AND row_id=$1 AND action='update'",[line])).toEqual([{flag:'false'}]);
});
