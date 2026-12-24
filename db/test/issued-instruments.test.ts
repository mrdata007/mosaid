import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { ROLES } from '../src/seed.js';
import { createTestDb, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { instrumentAccount, instrumentBill } from './fixtures/issued-instruments.js';

let db: TestDb;
let a: InvoicingCo;
let b: InvoicingCo;
let account: string;
let otherAccount: string;
const day = '2026-09-10';
const query = <T>(who: UserCtx, sql: string, args: unknown[] = []) => db.asUser(who, (q) => q<T>(sql, args));
async function value<T>(who: UserCtx, sql: string, args: unknown[] = []) {
  return (await query<{ v: T }>(who, sql, args))[0]!.v;
}
const createBookSql = 'SELECT app.instrument_book_create($1::jsonb) AS v';
const saveSql = 'SELECT app.issued_save($1::jsonb) AS v';
const bookInput = (fields: object = {}) => ({
  client_event_id: randomUUID(), bank_account_id: account, kind: 'cheque', first_number: '0000100', last_number: '0000104',
  series: randomUUID(), ...fields,
});
const book = (fields: object = {}, who = a.as('achats')) => value<string>(who, createBookSql, [JSON.stringify(bookInput(fields))]);
const draft = (bookId: string, fields: object = {}) => ({
  client_event_id: randomUUID(), book_id: bookId, payee_name: 'Essai papier', amount_centimes: 100,
  words_lang: 'fr', place: 'Rabat', issue_date: day, ...fields,
});
const save = (input: object, who = a.as('achats')) => value<string>(who, saveSql, [JSON.stringify(input)]);
const cancel = (id: string) => query(a.as('achats'), "SELECT app.issued_cancel($1,'Papier annulé')", [id]);
const pinHash = '9'.repeat(64);
const withPin = <T>(sql: string, args: unknown[]) => db.asUser({ ...a.as('achats'), deviceId: a.co.deviceId }, async q => {
  await q("SELECT set_config('app.cheque_session_hash',$1,true)", [pinHash]);
  return q<T>(sql,args);
});
const reserved = (id: string) => value<number>(a.as('comptable_lecture'), 'SELECT app.document_reserved($1)::int AS v', [id]);
type Leaf = { id: string; number: string; state: string; issuedInstrumentId: string | null };
const getBook = (id: string) => value<{ status: string; leaves: Leaf[] }>(a.as('comptable_lecture'), 'SELECT app.instrument_book_get($1) AS v', [id]);
const getPaper = (id: string) => value<{ id: string; state: string; leafId: string | null; leafNumber: string | null; amountCentimes: number; allocations: unknown[] }>(
  a.as('comptable_lecture'), 'SELECT app.issued_get($1) AS v', [id],
);

// Reproduce an outstanding conflict created before the recorder began protecting reserved bills.
// On those installations the ordinary payment really could consume the bill after preparation/printing.
async function recordHistoricalConflict(who: UserCtx, paper: string, sql: string, args: unknown[]) {
  const upgraded = await db.db.query("SELECT 1 FROM schema_migrations WHERE version='1100'");
  if (!upgraded.length) return query(who, sql, args);
  const lines = await db.asAdmin(q => q<{ id: string }>(`UPDATE issued_instrument_allocations SET released=true
    WHERE company_id=$1 AND issued_instrument_id=$2 AND NOT released RETURNING id`, [who.companyId, paper]));
  expect(lines.length).toBeGreaterThan(0);
  try {
    await query(who, sql, args);
  } finally {
    await db.asAdmin(q => q('UPDATE issued_instrument_allocations SET released=false WHERE company_id=$1 AND id=ANY($2::uuid[])',
      [who.companyId, lines.map(line => line.id)]));
  }
}

async function bankExpense(totalCentimes: number, vatCentimes = 0) {
  const finance = a.as('finance');
  const id = await value<string>(finance, "SELECT app.propose_expense($1,'test/t.jpg',NULL,$2::jsonb) AS v",
    [randomUUID(), JSON.stringify({ total_centimes: totalCentimes, vat_centimes: vatCentimes })]);
  await query(finance, 'SELECT app.confirm_expense($1,$2::jsonb)',
    [id, JSON.stringify({ expense_date: '2026-09-01', paid_from: 'bank' })]);
  return id;
}

beforeAll(async () => {
  db = await createTestDb();
  a = await seedInvoicing(db, 'Papiers A');
  b = await seedInvoicing(db, 'Papiers B');
  await db.asAdmin(q => q(`INSERT INTO auth.sessions(token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
    VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`, [pinHash,a.co.companyId,a.co.userIds.achats,a.co.deviceId]));
  account = await instrumentAccount(db, a);
  otherAccount = await instrumentAccount(db, b);
});
afterAll(async () => { await db?.db.close(); });

it('defaults preparation to admin, finance and achats; issue follows the existing recording right', async () => {
  for (const role of ROLES) {
    const [grants] = await query(a.as(role), `SELECT app.has_permission('cheques.prepare') AS prepare,
      app.has_permission('cheques.issue') AS issue, app.has_permission('supplier_payments.record') AS record`);
    const prepare = ['owner', 'admin', 'finance', 'achats'].includes(role);
    expect(grants, role).toEqual({ prepare, issue: prepare, record: prepare });
  }
  expect(await value(a.as('achats'), 'SELECT app.instrument_book_accounts() AS v')).toEqual([
    { id: account, label: 'Compte essai', bankName: 'Banque essai' },
  ]);
  expect(await value(a.as('comptable_lecture'), 'SELECT app.instrument_book_accounts() AS v')).toEqual([
    { id: account, label: 'Compte essai', bankName: 'Banque essai' },
  ]);
  await expect(query(a.as('achats'), 'SELECT * FROM app.bank_accounts_list()')).rejects.toThrow('forbidden_role');
  await expect(query(a.as('comptable_lecture'), 'SELECT * FROM app.bank_accounts_list()')).rejects.toThrow('forbidden_role');
  await expect(query(a.as('office'), 'SELECT app.instrument_book_accounts()')).rejects.toThrow('forbidden_role');
  await expect(book({}, a.as('comptable_lecture'))).rejects.toThrow('forbidden_role');
  await expect(book({}, a.as('office'))).rejects.toThrow('forbidden_role');
});

it('lets a custom role with only supplier_payments.view read active bank account labels without cheques.issue or bank.view (#509)', async () => {
  const customUser = await db.asAdmin(async (q) => {
    const roleId = (await q<{ id: string }>(
      `INSERT INTO company_roles(company_id, name, template_key) VALUES ($1, 'Lecture paiements seuls', NULL) RETURNING id`,
      [a.co.companyId],
    ))[0]!.id;
    await q(
      `INSERT INTO role_permissions(company_id, role_id, permission_code) VALUES ($1, $2, 'purchases.view'), ($1, $2, 'supplier_payments.view')`,
      [a.co.companyId, roleId],
    );
    const userId = (await q<{ id: string }>(
      `INSERT INTO users(display_name) VALUES ('Lecteur paiements') RETURNING id`,
    ))[0]!.id;
    await q(`INSERT INTO memberships(company_id, user_id, role_id) VALUES ($1, $2, $3)`, [a.co.companyId, userId, roleId]);
    return { userId, companyId: a.co.companyId, deviceId: a.co.deviceId };
  });
  const accounts = await value<Array<Record<string, unknown>>>(customUser, 'SELECT app.instrument_book_accounts() AS v');
  expect(accounts).toEqual([{ id: account, label: 'Compte essai', bankName: 'Banque essai' }]);
  expect(Object.keys(accounts[0]!).sort()).toEqual(['bankName', 'id', 'label']);
  await expect(query(customUser, 'SELECT * FROM app.bank_accounts_list()')).rejects.toThrow('forbidden_role');
  await expect(book({}, customUser)).rejects.toThrow('forbidden_role');
});

it('preserves leading zeros, rejects overlapping ranges across widths, permits distinct series and counts at most 500 leaves', async () => {
  const first = bookInput({ series: 'RG', first_number: '0000900', last_number: '0000902' });
  const id = await value<string>(a.as('achats'), createBookSql, [JSON.stringify(first)]);
  expect(await value(a.as('achats'), createBookSql, [JSON.stringify(first)])).toBe(id);
  await expect(value(a.as('achats'), createBookSql, [JSON.stringify({ ...first, last_number: '0000905' })])).rejects.toThrow('invalid_event');
  expect((await getBook(id)).leaves.map((leaf) => [leaf.number, leaf.state])).toEqual([
    ['0000900', 'free'], ['0000901', 'free'], ['0000902', 'free'],
  ]);
  await expect(book({ series: 'RG', first_number: '0000902', last_number: '0000903' })).rejects.toThrow('number_taken');
  await expect(book({ series: 'RG', first_number: '0000903', last_number: '0000903' })).resolves.toBeTruthy();
  await expect(book({ series: 'OTHER', first_number: '0000900', last_number: '0000902' })).resolves.toBeTruthy();
  await expect(book({ kind: 'lcn', series: 'RG', first_number: '900', last_number: '902' })).resolves.toBeTruthy();
  await expect(book({ kind: 'lcn', series: 'RG', first_number: '0901', last_number: '0902' })).rejects.toThrow('number_taken');
  await expect(book({ first_number: '0001000', last_number: '0001500' })).rejects.toThrow();
  const full = await book({ first_number: '0001000', last_number: '0001499' });
  expect((await getBook(full)).leaves).toHaveLength(500);
  await expect(book({ bank_account_id: otherAccount })).rejects.toThrow('not_found');
});

it('reserves two bills by gross, releases them on cancel and keeps payment and ledger rows untouched', async () => {
  const id = await book();
  const ras = await instrumentBill(db, a, 120000, 20000, 'EQUIPMENT_WORKS');
  const ordinary = await instrumentBill(db, a, 60000, 10000);
  // 120,000 gross - 20,000 withheld = 100,000 on the cheque. The invoice is fully reserved.
  const line = { document_id: ras, amount_centimes: 100000, fiscal: { gross_centimes: 120000, certificate_ref: 'RAS-200' } };
  const input = draft(id, { supplier_id: a.p.supplier, amount_centimes: 100000, allocations: [line] });
  const beforeMoney = () => db.asAdmin((q) => q(`SELECT
    (SELECT count(*)::int FROM payments WHERE company_id=$1) AS payments,
    (SELECT count(*)::int FROM ledger_entries WHERE company_id=$1) AS entries`, [a.co.companyId]));
  const before = await beforeMoney();
  const paper = await save(input);
  expect(await save(input)).toBe(paper);
  const details = await getPaper(paper);
  expect(details).toMatchObject({ state: 'prepared', amountCentimes: 100000, wordsText: null, paymentId: null, leafNumber: '0000100',
    allocations: [{ documentId: ras, amountCentimes: 100000, grossCentimes: 120000, fiscal: { grossCentimes: 120000, certificateRef: 'RAS-200' } }] });
  expect(await value(a.as('owner'), 'SELECT app.cheque_amount_in_words($1,$2) AS v', [details.amountCentimes, 'fr'])).toBe('mille dirhams');
  expect(await reserved(ras)).toBe(120000);
  expect(await value(a.as('finance'), `SELECT (open_centimes - app.document_reserved($1))::int AS v
    FROM app.document_open('out',ARRAY[$1::uuid],app.today())`, [ras])).toBe(0);
  await expect(save(draft(id, { supplier_id: a.p.supplier, amount_centimes: 1, allocations: [{ document_id: ras, amount_centimes: 1 }] })))
    .rejects.toMatchObject({ message: 'over_allocated', detail: paper + ' 0000100' });
  const edited = draft(id, { id: paper, supplier_id: a.p.supplier, amount_centimes: 160000,
    allocations: [line, { document_id: ordinary, amount_centimes: 60000 }] });
  expect(await save(edited)).toBe(paper);
  expect((await getPaper(paper)).leafId).toBe(details.leafId);
  expect(await reserved(ordinary)).toBe(60000);
  await expect(save({ ...edited, client_event_id: randomUUID(), amount_centimes: 160001, allocations: [line, { document_id: ordinary, amount_centimes: 60001 }] }))
    .rejects.toThrow('over_allocated');
  expect((await getPaper(paper)).amountCentimes).toBe(160000);
  await cancel(paper);
  expect(await reserved(ras)).toBe(0);
  expect(await reserved(ordinary)).toBe(0);
  expect((await getPaper(paper)).allocations).toHaveLength(2);
  expect((await getBook(id)).leaves[0]).toMatchObject({ state: 'free', issuedInstrumentId: null });
  expect(await beforeMoney()).toEqual(before);
  // Feed the saved allocation to the existing recorder to check B4's eventual handover input.
  const payment = await value<string>(a.as('finance'), `SELECT app.record_supplier_payment_once(
    $1,$2,'cheque',$3,$4::date,$5::jsonb,NULL,$6::jsonb) AS v`, [randomUUID(), a.p.supplier, details.amountCentimes,
    day, JSON.stringify({ number: details.leafNumber }), JSON.stringify([line])]);
  const receipt = await db.asAdmin((q) => q(`SELECT p.amount_centimes::int AS cheque,
    (a.fiscal_evidence->>'gross')::int AS gross, (a.fiscal_evidence->>'ras')::int AS withheld,
    a.fiscal_evidence->>'certificate_ref' AS certificate FROM payments p JOIN payment_allocations a
    ON (a.company_id,a.payment_id)=(p.company_id,p.id) WHERE p.id=$1`, [payment]));
  expect(receipt).toEqual([{ cheque: 100000, gross: 120000, withheld: 20000, certificate: 'RAS-200' }]);
});

it('refuses unmatched targets, malformed settlement evidence and duplicate bill lines atomically', async () => {
  const id = await book();
  const bill = await instrumentBill(db, a, 120000, 20000, 'EQUIPMENT_WORKS');
  const alien = await instrumentBill(db, b, 120000, 20000);
  const line = { document_id: bill, amount_centimes: 100000, fiscal: { gross_centimes: 120000, certificate_ref: 'RAS-200' } };
  for (const fields of [
    { allocations: [line] }, { supplier_id: b.p.supplier, allocations: [line] },
    { supplier_id: a.p.supplier, allocations: [{ ...line, document_id: alien }] },
    { supplier_id: a.p.supplier, allocations: [{ ...line, fiscal: { gross_centimes: 99999 } }] },
    { supplier_id: a.p.supplier, allocations: [{ ...line, fiscal: { gross_centimes: 120000 } }] },
    { supplier_id: a.p.supplier, amount_centimes: 200000, allocations: [line, line] },
  ]) {
    await expect(save(draft(id, { amount_centimes: 100000, ...fields }))).rejects.toThrow();
  }
  expect(await reserved(bill)).toBe(0);
  expect((await getBook(id)).leaves.every((leaf) => leaf.state === 'free')).toBe(true);
});

it('requires the LCN due date, tracks a future agreed cheque day, and never reuses lost or spoiled leaves', async () => {
  const lcn = await book({ kind: 'lcn', first_number: '00050', last_number: '00050' });
  await expect(save(draft(lcn))).rejects.toThrow();
  const lcnPaper = await save(draft(lcn, { due_date: '2027-01-03', cause: 'Livraison' }));
  expect(await getPaper(lcnPaper)).toMatchObject({ kind: 'lcn', leafNumber: '00050', dueDate: '2027-01-03' });
  expect((await getBook(lcn)).status).toBe('finished');
  await cancel(lcnPaper);
  expect((await getBook(lcn)).status).toBe('active');
  const [supplier] = await db.asAdmin((q) => q<{ name: string; address: string }>(
    "UPDATE suppliers SET address='Avenue essai' WHERE id=$1 RETURNING name,address", [a.p.supplier]));
  const supplierLcn = draft(lcn, { supplier_id: a.p.supplier, payee_name: undefined, due_date: '2027-01-03' });
  const auto = await save(supplierLcn);
  expect(await getPaper(auto)).toMatchObject({ payeeName: supplier!.name, drawerName: supplier!.name, drawerAddress: supplier!.address });
  await save({ ...supplierLcn, id: auto, client_event_id: randomUUID(), payee_name: 'Bénéficiaire modifié', drawer_name: 'Tireur modifié', drawer_address: 'Adresse modifiée' });
  expect(await getPaper(auto)).toMatchObject({ payeeName: 'Bénéficiaire modifié', drawerName: 'Tireur modifié', drawerAddress: 'Adresse modifiée' });
  const id = await book();
  await expect(save(draft(id, { issue_date: '2099-01-01' }))).rejects.toThrow('invalid_date');
  const paper = await save(draft(id, { due_date: '2099-01-01', reserve_leaf: false }));
  expect(await getPaper(paper)).toMatchObject({ kind: 'cheque', leafId: null, dueDate: '2099-01-01' });
  const [torn, lost] = (await getBook(id)).leaves;
  await query(a.as('finance'), "SELECT app.instrument_leaf_void($1,'spoiled','Déchiré',NULL)", [torn!.id]);
  await query(a.as('finance'), "SELECT app.instrument_leaf_void($1,'lost','Perdu',NULL)", [lost!.id]);
  await expect(query(a.as('finance'), "SELECT app.instrument_leaf_void($1,'lost','Perdu',NULL)", [torn!.id])).rejects.toThrow();
  expect((await getPaper(await save(draft(id)))).leafNumber).toBe('0000102');
});

it('keeps other-company identifiers opaque and denies direct writes, connector and model sessions', async () => {
  const bookId = await book();
  const paper = await save(draft(bookId));
  const leaf = (await getBook(bookId)).leaves[0]!;
  for (const [sql, params] of [
    ['SELECT app.instrument_book_get($1)', [bookId]], ['SELECT app.issued_get($1)', [paper]],
    ["SELECT app.issued_cancel($1,'Essai')", [paper]], ["SELECT app.instrument_leaf_void($1,'spoiled','Essai',NULL)", [leaf.id]],
  ] as const) await expect(query(b.as('owner'), sql, [...params])).rejects.toThrow('not_found');
  await expect(save(draft(bookId), b.as('owner'))).rejects.toThrow('not_found');
  await expect(query(a.as('owner'), 'UPDATE instrument_leaves SET state=state WHERE id=$1', [leaf.id])).rejects.toThrow(/permission denied/);
  await expect(query(a.as('comptable_lecture'), "SELECT app.issued_cancel($1,'Essai')", [paper])).rejects.toThrow('forbidden_role');
  const [device] = await db.asAdmin((q) => q<{ id: string }>(
    "INSERT INTO enrolled_devices (company_id,label,user_id,enrolled_by,kind) VALUES ($1,'Test',$2,$2,'connector') RETURNING id",
    [a.co.companyId, a.co.userIds.owner],
  ));
  const connector = { ...a.as('owner'), deviceId: device!.id };
  await expect(query(connector, 'SELECT app.issued_get($1)', [paper])).rejects.toThrow('forbidden_role');
  await expect(save(draft(bookId), connector)).rejects.toThrow('forbidden_role');
  for (const [sql, input] of [
    ['SELECT app.issued_get($1)', paper],
    [saveSql, JSON.stringify(draft(bookId))],
  ] as const) {
    await expect(db.asUser(a.as('owner'), async (q) => {
      await q("SELECT set_config('app.ai_channel', '1', true)");
      return q(sql, [input]);
    })).rejects.toThrow('forbidden_role');
  }
  const rows = await db.asAdmin((q) => q<{ table_name: string }>(
    "SELECT DISTINCT table_name FROM audit_log WHERE company_id=$1 AND table_name=ANY($2) ORDER BY table_name",
    [a.co.companyId, ['instrument_books','instrument_leaves','issued_instruments']],
  ));
  expect(rows.map((r) => r.table_name)).toEqual(['instrument_books','instrument_leaves','issued_instruments']);
  const tables = ['instrument_books','instrument_leaves','issued_instrument_allocations','issued_instruments'];
  const protections = await db.asAdmin((q) => q(`SELECT c.relname AS name, c.relforcerowsecurity AS forced,
    pg_get_userbyid(c.relowner) AS owner, p.polroles=ARRAY['app_owner'::regrole::oid] AS owner_only,
    (has_any_column_privilege('app_user',c.oid,'SELECT,INSERT,UPDATE') OR has_table_privilege('app_user',c.oid,'DELETE,TRUNCATE')) AS direct,
    r.permission_code AS audit_permission FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_policy p ON p.polrelid=c.oid LEFT JOIN audit_read_rules r ON r.table_name=c.relname::text
    WHERE n.nspname='public' AND c.relname::text=ANY($1) ORDER BY 1`, [tables]));
  expect(protections).toEqual(tables.map((name) => ({ name, forced: true, owner: 'app_owner', owner_only: true,
    direct: false, audit_permission: 'supplier_payments.view' })));
  // A general auditor can see history for other tables, but needs supplier-payment viewing for these four.
  const auditor = await value<string>(a.as('owner'), "SELECT app.create_role('Audit papiers',NULL,false) AS v");
  await query(a.as('owner'), "SELECT app.set_role_permissions($1,ARRAY['audit.view'])", [auditor]);
  await query(a.as('owner'), 'SELECT app.set_member_role($1,$2)', [a.co.userIds.rep, auditor]);
  const history = () => value<number>(a.as('rep'), 'SELECT count(*)::int AS v FROM audit_log WHERE table_name=ANY($1)', [tables]);
  expect(await history()).toBe(0);
  await query(a.as('owner'), "SELECT app.set_role_permissions($1,ARRAY['audit.view','supplier_payments.view'])", [auditor]);
  expect(await history()).toBeGreaterThan(0);
  expect(await value(b.as('comptable_lecture'), 'SELECT app.issued_list() AS v')).toEqual([]);
});

it('releases a pristine leaf, refuses an unanswered print and permanently spoils a leaf that went to the printer', async () => {
  const id = await book();
  const pristine = await save(draft(id));
  await query(a.as('finance'), 'SELECT app.issued_cancel($1,NULL)', [pristine]);
  await query(a.as('finance'), 'SELECT app.issued_cancel($1,NULL)', [pristine]);
  expect((await getBook(id)).leaves[0]!.state).toBe('free');
  for (const answer of ['printed', 'nothing_out']) {
    const paper = await save(draft(id));
    const leaf = (await getPaper(paper)).leafId;
    // Exercise the database states shared with B4 before its printer endpoints exist.
    await db.asAdmin((q) => q("UPDATE instrument_leaves SET state='printing' WHERE id=$1", [leaf]));
    await expect(cancel(paper)).rejects.toThrow('invalid_transition');
    if (answer === 'printed') {
      await db.asAdmin(async q => {
        await q("UPDATE instrument_leaves SET state='printed' WHERE id=$1", [leaf]);
        await q("UPDATE issued_instruments SET state='printed' WHERE id=$1", [paper]);
      });
    } else {
      await expect(db.asAdmin(q => q("UPDATE instrument_leaves SET state='reserved' WHERE id=$1",[leaf]))).rejects.toThrow('invalid_transition');
    }
    if (answer === 'nothing_out') {
      await db.asAdmin(q => q(`UPDATE instrument_leaves SET state='spoiled',spoiled_reason='Rien sorti',spoiled_by=$2,
        spoiled_at=now() WHERE id=$1`, [leaf, a.co.userIds.achats]));
    }
    await expect(save(draft(id, { id: paper, reserve_leaf: false }))).rejects.toThrow('invalid_transition');
    await expect(query(a.as('finance'), 'SELECT app.issued_cancel($1,NULL)', [paper])).rejects.toThrow();
    await expect(cancel(paper)).rejects.toThrow('pin_required');
    await withPin("SELECT app.issued_cancel($1,'Papier annulé')",[paper]);
    const saved = (await getBook(id)).leaves.find((row) => row.id === leaf);
    expect(saved).toMatchObject({ state: 'spoiled', issuedInstrumentId: paper });
    await expect(db.asAdmin((q) => q("UPDATE instrument_leaves SET state='free',issued_instrument_id=NULL WHERE id=$1", [leaf]))).rejects.toThrow();
  }
  expect((await getPaper(await save(draft(id)))).leafNumber).toBe('0000102');
});

it('validates withheld tax before print and gives exactly 100,000 for a 120,000 gross reservation', async () => {
  const id = await book();
  const bill = await instrumentBill(db,a,120000,20000,'EQUIPMENT_WORKS');
  const line = { document_id:bill,amount_centimes:100000,fiscal:{ gross_centimes:120000,certificate_ref:'RAS-B4' } };
  const p = await save(draft(id,{ supplier_id:a.p.supplier,amount_centimes:100000,allocations:[line] }));
  const [dbProfile] = await db.asAdmin(q => q<{ id: string }>(`INSERT INTO printer_profiles
    (company_id,kind,bank_scope,printer,layout_id,settings,accounts,scale_ok_at,position_leaf_ok_at)
    SELECT a.company_id,'cheque','007','Essai B4',l.id,'{}',jsonb_build_object(a.id::text,encode(sha256(a.rib_enc),'hex')),now(),now()
    FROM bank_accounts a CROSS JOIN instrument_layouts l WHERE a.id=$1 AND l.kind='cheque' AND l.company_id IS NULL RETURNING id`,[account]));
  const begin = (pid: string, number: string) => withPin<{ id:string }>(
    'SELECT app.instrument_live_begin($1,$2,$3,NULL,NULL) AS id',[pid,dbProfile!.id,number]);
  const count = async () => (await db.asAdmin(q => q<{ payments:number;entries:number }>(
    'SELECT (SELECT count(*)::int FROM payments WHERE company_id=$1) AS payments,(SELECT count(*)::int FROM ledger_entries WHERE company_id=$1) AS entries',[a.co.companyId])))[0]!;
  const before = await count();
  const [job] = await begin(p,'0000100');
  expect(await count()).toEqual(before);
  expect(await reserved(bill)).toBe(120000);
  const hash = 'f'.repeat(64);
  await withPin('SELECT app.instrument_print_delivered($1,$2)',[job!.id,hash]);
  await withPin("SELECT app.instrument_print_answer($1,'ok',NULL,NULL,$2)",[job!.id,hash]);
  const ev=randomUUID();
  const give = () => withPin("SELECT app.instrument_give($1,$2,'0000100',false,NULL,NULL)",[ev,p]);
  await give(); await give();
  expect((await count()).payments).toBe(before.payments+1);
  expect(await reserved(bill)).toBe(0);
  const [recorded] = await db.asAdmin(q => q(`SELECT pay.method,pay.status,pay.instrument_number,pay.amount_centimes::int AS net,
    (a.fiscal_evidence->>'gross')::int AS gross,(a.fiscal_evidence->>'ras')::int AS ras,i.words_text AS words
    FROM issued_instruments i JOIN payments pay ON pay.id=i.payment_id
    JOIN payment_allocations a ON a.payment_id=pay.id WHERE i.id=$1`,[p]));
  expect(recorded).toEqual({ method:'cheque',status:'recorded',instrument_number:'0000100',net:100000,gross:120000,ras:20000,words:'mille dirhams' });
  const bounced = randomUUID();
  await withPin("SELECT app.instrument_outcome($1,$2,'rejected',app.today(),'Provision insuffisante',NULL)",[bounced,p]);
  expect((await getPaper(p))).toMatchObject({ outcome:'rejected',rejectReason:'Provision insuffisante' });
  expect(await db.asAdmin(q => q('SELECT id FROM auth.account_notices WHERE instrument_id=$1',[p]))).toHaveLength(1);
  await withPin("SELECT app.instrument_outcome($1,$2,'rejected',app.today(),'Provision insuffisante',app.today())",[randomUUID(),p]);
  const [dayRow]=await db.db.query<{ today:string }>('SELECT app.today()::text AS today');
  expect(await getPaper(p)).toMatchObject({ noticeReceivedOn:dayRow!.today });
  await expect(withPin("SELECT app.instrument_outcome($1,$2,'rejected',app.today(),'Autre motif',app.today())",[randomUUID(),p])).rejects.toThrow('already_decided');
  expect(await db.asAdmin(q => q('SELECT id FROM payment_allocations WHERE supplier_invoice_id=$1 AND released_at IS NULL',[bill]))).toHaveLength(0);

  const mismatched = await save(draft(id,{ supplier_id:a.p.supplier,amount_centimes:119999,
    allocations:[{ ...line,amount_centimes:119999 }] }));
  await expect(begin(mismatched,'0000101')).rejects.toThrow('net_settlement_mismatch');
  expect((await getBook(id)).leaves[1]?.state).toBe('reserved');
  await cancel(mismatched);
  const drafted = await save(draft(id,{ supplier_id:a.p.supplier,amount_centimes:100000,allocations:[line] }));
  await recordHistoricalConflict(a.as('achats'),drafted,"SELECT app.record_supplier_payment_once($1,$2,'cheque',100000,app.today(),$3,NULL,$4)",
    [randomUUID(),a.p.supplier,{ number:'ext-essai' },JSON.stringify([line])]);
  await expect(begin(drafted,'0000101')).rejects.toThrow('over_allocated');
  expect((await getBook(id)).leaves[1]?.state).toBe('reserved');
});

it('holds new physical numbers and restored cheque and LCN leaves, including an unsent print', async () => {
  const cheque = await book();
  const paper = await save(draft(cheque));
  const startPaper = await save(draft(cheque));
  const lcn = await book({ kind: 'lcn' });
  const handwritten = await save(draft(lcn, { supplier_id: a.p.supplier, due_date: '2099-07-01' }));
  const [profile] = await db.asAdmin(q => q<{ id: string }>(`INSERT INTO printer_profiles
    (company_id,kind,bank_scope,printer,layout_id,settings,accounts,scale_ok_at,position_leaf_ok_at)
    SELECT a.company_id,'cheque','007','Recovery',l.id,'{}',jsonb_build_object(a.id::text,encode(sha256(a.rib_enc),'hex')),now(),now()
    FROM bank_accounts a CROSS JOIN instrument_layouts l WHERE a.id=$1 AND l.kind='cheque' AND l.company_id IS NULL RETURNING id`, [account]));
  const begin = (paperId: string, number: string) => withPin<{ id: string }>(
    'SELECT app.instrument_live_begin($1,$2,$3,NULL,NULL) AS id', [paperId, profile!.id, number]);
  const [job] = await begin(paper, '0000100');
  const give = () => withPin("SELECT app.instrument_give($1,$2,'0000100',true,NULL,NULL)", [randomUUID(), handwritten]);
  await db.db.exec('CREATE SCHEMA numbering_recovery_hold');
  try {
    await expect(book()).rejects.toThrow('recovery_numbering_hold');
    await expect(save(draft(cheque))).rejects.toThrow('recovery_numbering_hold');
    await expect(begin(startPaper, '0000101')).rejects.toThrow('recovery_numbering_hold');
    await expect(query(a.as('achats'), 'SELECT app.instrument_print_open($1)', [job!.id])).rejects.toThrow('recovery_numbering_hold');
    await expect(give()).rejects.toThrow('recovery_numbering_hold');
    expect((await getBook(cheque)).leaves.map(leaf => leaf.state)).toEqual(['printing', 'reserved', 'free', 'free', 'free']);
  } finally {
    await db.db.exec('DROP SCHEMA numbering_recovery_hold');
  }
  await expect(query(a.as('achats'), 'SELECT app.instrument_print_open($1)', [job!.id])).resolves.toHaveLength(1);
});

it('declares a handwritten LCN on the confirmed number exactly once, without a print job', async () => {
  const id = await book({ kind:'lcn' });
  const paper = await save(draft(id,{ supplier_id:a.p.supplier,due_date:'2099-07-01' }));
  const ev = randomUUID();
  const sql = "SELECT app.instrument_give($1,$2,'0000100',true,NULL,NULL)";
  await expect(query(a.as('achats'),sql,[ev,paper])).rejects.toThrow('pin_required');
  await withPin(sql,[ev,paper]); await withPin(sql,[ev,paper]);
  expect((await getPaper(paper))).toMatchObject({ state:'given',handwritten:true,paymentId:expect.any(String) });
  expect(await db.asAdmin(q => q(`SELECT method,status,instrument_number FROM payments WHERE id=
    (SELECT payment_id FROM issued_instruments WHERE id=$1)`,[paper]))).toEqual([{method:'lcn',status:'recorded',instrument_number:'0000100'}]);
  expect(await db.asAdmin(q => q("SELECT id FROM print_jobs WHERE issued_instrument_id=$1",[paper]))).toHaveLength(0);
});

async function ledgerIssuer() {
  const c=await seedInvoicing(db,'Registre comptable essai');
  const co=c.co.companyId, who={...c.as('owner'),deviceId:c.co.deviceId}, hash=randomUUID().replaceAll('-','').repeat(2);
  const bank=await instrumentAccount(db,c);
  await ledgerOn(db,co);
  await db.asAdmin(q => q(`INSERT INTO auth.sessions(token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
    VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`,[hash,co,who.userId,who.deviceId]));
  const today=(await db.db.query<{d:string}>('SELECT app.today()::text AS d'))[0]!.d;
  const protectedQuery=<T>(sql:string,args:unknown[])=>db.asUser(who,async q=>{
    await q("SELECT set_config('app.cheque_session_hash',$1,true)",[hash]); return q<T>(sql,args);
  });
  const count=async()=>(await db.asAdmin(q=>q<{n:number}>('SELECT count(*)::int AS n FROM ledger_entries WHERE company_id=$1',[co])))[0]!.n;
  async function confirmed(kind:'cheque'|'lcn', amount:number, fields: object = {}, bookBank = bank) {
    const bookId=await book({bank_account_id:bookBank,kind},who);
    const paper=await save(draft(bookId,{supplier_id:c.p.supplier,amount_centimes:amount,...(kind==='lcn' && {due_date:today}),...fields}),who);
    const [profile]=await db.asAdmin(q=>q<{id:string}>(`INSERT INTO printer_profiles
      (company_id,kind,bank_scope,printer,layout_id,settings,accounts,scale_ok_at,position_leaf_ok_at)
      SELECT a.company_id,l.kind,'007',$2,l.id,'{}',jsonb_build_object(a.id::text,encode(sha256(a.rib_enc),'hex')),now(),now()
      FROM bank_accounts a CROSS JOIN instrument_layouts l WHERE a.id=$1 AND l.kind=$3 AND l.company_id IS NULL RETURNING id`,
      [bookBank,randomUUID(),kind]));
    const [job]=await protectedQuery<{id:string}>("SELECT app.instrument_live_begin($1,$2,'0000100',NULL,NULL) AS id",[paper,profile!.id]);
    const receipt='7'.repeat(64);
    await protectedQuery('SELECT app.instrument_print_delivered($1,$2)',[job!.id,receipt]);
    await protectedQuery("SELECT app.instrument_print_answer($1,'ok',NULL,NULL,$2)",[job!.id,receipt]);
    return paper;
  }
  const give=(id:string)=>protectedQuery("SELECT app.instrument_give($1,$2,'0000100',false,NULL,NULL)",[randomUUID(),id]);
  return { c, co, who, today, protectedQuery, count, confirmed, give };
}

async function ledgerLines(paper: string) {
  return db.asAdmin(q => q<{ code: string; debit: number; credit: number }>(`SELECT a.code,
    l.debit_centimes::int AS debit, l.credit_centimes::int AS credit
    FROM issued_instruments i JOIN ledger_entries e ON e.source_type='payment' AND e.source_id=i.payment_id
    JOIN ledger_lines l ON l.entry_id=e.id JOIN ledger_accounts a ON a.id=l.account_id
    WHERE i.id=$1 ORDER BY substr(e.source_event,8)::bigint,a.code`, [paper]));
}

it('posts a cheque and LCN only on handover and leaves a confirmed cheque intact when the period closes', async () => {
  const { co, who, today, protectedQuery, count, confirmed, give } = await ledgerIssuer();
  for (const [kind,holding,amount] of [['cheque','51419',10000],['lcn','4415',25000]] as const) {
    const before=await count();
    const paper=await confirmed(kind,amount);
    expect(await count()).toBe(before);
    await give(paper);
    expect(await ledgerLines(paper)).toEqual([{code:'4411',debit:amount,credit:0},{code:holding,debit:0,credit:amount}]);
    await protectedQuery("SELECT app.instrument_outcome($1,$2,'cashed',$3,NULL,NULL)",[randomUUID(),paper,today]);
    const posted=await ledgerLines(paper);
    expect(posted).toHaveLength(4);
    expect(posted.slice(2)).toEqual(expect.arrayContaining([{code:holding,debit:amount,credit:0},{code:'5141',debit:0,credit:amount}]));
  }
  const paper=await confirmed('cheque',1000);
  await lockPeriodForTest(db,co,Number(today.slice(0,4)),Number(today.slice(5,7)));
  const before=await count();
  await expect(give(paper)).rejects.toThrow('period_locked');
  expect(await count()).toBe(before);
  expect(await value(who,'SELECT app.issued_get($1) AS v',[paper])).toMatchObject({state:'printed',paymentId:null});
});

it.each(['bounced', 'cancelled'] as const)('reverses a given cheque to Dr 51419 / Cr 4411 when %s', async outcome => {
  const { c, who, today, confirmed, give, protectedQuery } = await ledgerIssuer();
  const otherBank = randomUUID();
  const [key] = await db.asAdmin(q => q<{ id: string }>('SELECT id FROM company_file_keys WHERE company_id=$1', [who.companyId]));
  await query(who, "SELECT app.bank_account_add_once($1,$2,'Second compte','Banque essai',$3,$4,'7890',$5)",
    [randomUUID(), otherBank, key!.id, Buffer.concat([Buffer.from('MSDRV1\0\0'),Buffer.alloc(56,71)]), 'e'.repeat(64)]);
  const paper = await confirmed('cheque', 12345, {}, otherBank);
  await give(paper);
  const { paymentId } = await value<{ paymentId: string }>(who, 'SELECT app.issued_get($1) AS v', [paper]);
  const [bank] = await db.asAdmin(q => q<{ per_bank: boolean; chosen: string | null }>(
    "SELECT to_jsonb(p) ? 'bank_account_id' AS per_bank,to_jsonb(p)->>'bank_account_id' AS chosen FROM payments p WHERE id=$1", [paymentId]));
  if (bank!.per_bank) expect(bank!.chosen).toBe(otherBank);
  if (outcome === 'bounced') {
    await query(c.as('finance'), "SELECT app.set_payment_status($1,'bounced',$2)", [paymentId, today]);
    const notices = await db.asAdmin(q => q(`SELECT user_id,subject_user_id FROM auth.account_notices
      WHERE instrument_id=$1 AND kind='issued_paper_rejected'`, [paper]));
    expect(notices).toEqual([{ user_id: who.userId, subject_user_id: c.as('finance').userId }]);
  } else {
    await protectedQuery("SELECT app.instrument_outcome($1,$2,'cancelled',$3,$4,NULL)",
      [randomUUID(), paper, today, 'Annulation après remise']);
    expect(await value(who,'SELECT app.issued_get($1) AS v',[paper])).toMatchObject({ rejectReason: null });
  }
  expect(await ledgerLines(paper)).toEqual([
    { code: '4411', debit: 12345, credit: 0 }, { code: '51419', debit: 0, credit: 12345 },
    { code: '4411', debit: 0, credit: 12345 }, { code: '51419', debit: 12345, credit: 0 }
  ]);
});

it('refuses a generic cancel or bounce of a handed-over paper and keeps the cheque module outcome (P0-2, 1170)', async () => {
  const { c, who, today, confirmed, give, protectedQuery } = await ledgerIssuer();
  const paper = await confirmed('cheque', 4321);
  await give(paper);
  const { paymentId } = await value<{ paymentId: string }>(who, 'SELECT app.issued_get($1) AS v', [paper]);
  const status = async () => (await db.asAdmin(q => q<{ status: string }>('SELECT status FROM payments WHERE id=$1', [paymentId])))[0]!.status;
  for (const target of ['cancelled', 'bounced'] as const) {
    await expect(query(c.as('finance'), "SELECT app.set_payment_status_once($1,$2,'out',$3,$4)", [randomUUID(), paymentId, target, today]))
      .rejects.toThrow('issued_paper_managed');
    expect(await status()).toBe('recorded');
  }
  // deposited releases nothing: still allowed; a generic bounce of the deposited paper is refused.
  await query(c.as('finance'), "SELECT app.set_payment_status_once($1,$2,'out','deposited',$3)", [randomUUID(), paymentId, today]);
  expect(await status()).toBe('deposited');
  await expect(query(c.as('finance'), "SELECT app.set_payment_status_once($1,$2,'out','bounced',$3)", [randomUUID(), paymentId, today]))
    .rejects.toThrow('issued_paper_managed');
  expect(await status()).toBe('deposited');
  await protectedQuery("SELECT app.instrument_outcome($1,$2,'cashed',$3,NULL,NULL)", [randomUUID(), paper, today]);
  expect(await status()).toBe('cleared');
  expect(await value(who, 'SELECT app.issued_get($1) AS v', [paper])).toMatchObject({ outcome: 'cashed' });
  // A cashed handed-over cheque is not bounced from the generic op either (cheque module or bank match only).
  await expect(query(c.as('finance'), "SELECT app.set_payment_status_once($1,$2,'out','bounced',$3)", [randomUUID(), paymentId, today]))
    .rejects.toThrow('issued_paper_managed');
  expect(await status()).toBe('cleared');
});

it('refuses a manual release of a handed-over paper’s bill allocation; after a cheque-module cancel it behaves as before (P1-18, 1174)', async () => {
  const { c, who, today, confirmed, give, protectedQuery } = await ledgerIssuer();
  const finance = c.as('finance');
  const open = async (bill: string) => (await query<{ v: number }>(finance,
    "SELECT open_centimes::int AS v FROM app.document_open('out',ARRAY[$1::uuid],$2)", [bill, today]))[0]!.v;
  const live = (bill: string) => db.asAdmin(q => q<{ id: string; payment_id: string }>(
    'SELECT id,payment_id::text FROM payment_allocations WHERE supplier_invoice_id=$1 AND released_at IS NULL', [bill]));
  const release = (id: string, via: 'once' | 'direct' = 'once') => query(finance, via === 'once'
    ? "SELECT app.release_allocation_once($1,'out',$2)" : 'SELECT app.release_allocation($1)', via === 'once' ? [randomUUID(), id] : [id]);
  const payAgain = (bill: string, amount: number) => query(finance,
    "SELECT app.record_supplier_payment_once($1,$2,'transfer',$3,$4,NULL,NULL,$5)",
    [randomUUID(), c.p.supplier, amount, today, JSON.stringify([{ document_id: bill, amount_centimes: amount }])]);

  // Handed over: release refused (wrapper and direct), nothing released, the bill stays settled, no second payment.
  const bill = await instrumentBill(db, c, 60000, 10000);
  const paper = await confirmed('cheque', 60000, { allocations: [{ document_id: bill, amount_centimes: 60000 }] });
  await give(paper);
  const [allocation] = await live(bill);
  const { paymentId } = await value<{ paymentId: string }>(who, 'SELECT app.issued_get($1) AS v', [paper]);
  expect(allocation!.payment_id).toBe(paymentId);
  for (const via of ['once', 'direct'] as const) {
    await expect(release(allocation!.id, via)).rejects.toThrow('issued_paper_managed');
    expect(await live(bill)).toHaveLength(1);
    expect(await open(bill)).toBe(0);
  }
  await expect(payAgain(bill, 60000)).rejects.toThrow('over_allocated');
  // Deposited, then cashed through the cheque module: still refused.
  await query(finance, "SELECT app.set_payment_status_once($1,$2,'out','deposited',$3)", [randomUUID(), paymentId, today]);
  await expect(release(allocation!.id)).rejects.toThrow('issued_paper_managed');
  await protectedQuery("SELECT app.instrument_outcome($1,$2,'cashed',$3,NULL,NULL)", [randomUUID(), paper, today]);
  await expect(release(allocation!.id)).rejects.toThrow('issued_paper_managed');
  expect(await live(bill)).toHaveLength(1);
  expect(await open(bill)).toBe(0);

  // Cancelled in the cheque module: the allocation is released there and the bill reopens (as before 1174);
  // a manual release of that allocation answers as today (already_decided), not issued_paper_managed.
  const bill2 = await instrumentBill(db, c, 36000, 6000);
  const paper2 = await confirmed('cheque', 36000, { allocations: [{ document_id: bill2, amount_centimes: 36000 }] });
  await give(paper2);
  const [allocation2] = await live(bill2);
  await protectedQuery("SELECT app.instrument_outcome($1,$2,'cancelled',$3,$4,NULL)", [randomUUID(), paper2, today, 'Annulation après remise']);
  expect(await live(bill2)).toHaveLength(0);
  expect(await open(bill2)).toBe(36000);
  await expect(release(allocation2!.id)).rejects.toThrow('already_decided');

  // An ordinary supplier payment (no issued paper; before handover a paper has no payment): release still works.
  const bill3 = await instrumentBill(db, c, 24000, 4000);
  await payAgain(bill3, 24000);
  const [allocation3] = await live(bill3);
  expect(await open(bill3)).toBe(0);
  await release(allocation3!.id);
  expect(await live(bill3)).toHaveLength(0);
  expect(await open(bill3)).toBe(24000);
});

it('keeps a free-payee clearance comment out of the rejection reason', async () => {
  const { who, today, confirmed, give, protectedQuery } = await ledgerIssuer();
  const paper = await confirmed('cheque', 7800, { supplier_id: null });
  await give(paper);
  await protectedQuery("SELECT app.instrument_outcome($1,$2,'cashed',$3,$4,NULL)",
    [randomUUID(), paper, today, 'Commentaire de confirmation']);
  expect(await value(who,'SELECT app.issued_get($1) AS v',[paper])).toMatchObject({ outcome: 'cashed', rejectReason: null });
});

it.each(['paper','payment'] as const)('uses the handover actor and notifies only the active owner for a background %s rejection', async source => {
  const { c, who, confirmed, give } = await ledgerIssuer();
  const paper = await confirmed('cheque', 7800, source === 'paper' ? { supplier_id: null } : {});
  await give(paper);
  const { paymentId } = await value<{ paymentId: string | null }>(who, 'SELECT app.issued_get($1) AS v', [paper]);
  const inactive = c.as('finance').userId;
  // 1085: an inactive user can no longer be given a second owner seat (the database refuses it),
  // so the only owner left to notify is the active one.
  await expect(db.asAdmin(async q => {
    await q('UPDATE users SET active=false WHERE id=$1', [inactive]);
    await q(`UPDATE memberships SET role_id=(SELECT role_id FROM memberships WHERE company_id=$1 AND user_id=$2)
      WHERE company_id=$1 AND user_id=$3`, [who.companyId, who.userId, inactive]);
  })).rejects.toThrow('owner_role_not_assignable');
  await db.asAdmin(async q => {
    await q('UPDATE users SET active=false WHERE id=$1', [inactive]);
    // A payment's status history retains the former membership as a foreign key.
    const formerMember = c.as('achats').userId;
    await q('UPDATE memberships SET active=false WHERE company_id=$1 AND user_id=$2', [who.companyId, formerMember]);
    await q("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)",
      [who.companyId, paymentId ? formerMember : b.co.userIds.owner]);
    if (paymentId) {
      await q("UPDATE payments SET status='bounced',status_changed_on=app.today() WHERE id=$1", [paymentId]);
    } else {
      await q("UPDATE issued_instruments SET outcome='rejected',outcome_on=app.today() WHERE id=$1", [paper]);
    }
  });
  const notices = await db.asAdmin(q => q('SELECT user_id,subject_user_id FROM auth.account_notices WHERE instrument_id=$1', [paper]));
  expect(notices).toEqual([{ user_id: who.userId, subject_user_id: who.userId }]);
});

it('refuses handover when an ordinary payment consumed the bill after printing', async () => {
  const { c, who, confirmed, give, count } = await ledgerIssuer();
  const bill = await instrumentBill(db, c, 18000, 0);
  const lines = [{ document_id: bill, amount_centimes: 18000 }];
  const paper = await confirmed('cheque', 18000, { allocations: lines });
  await recordHistoricalConflict(c.as('finance'), paper, "SELECT app.record_supplier_payment_once($1,$2,'transfer',18000,app.today(),'{}',NULL,$3)",
    [randomUUID(), c.p.supplier, JSON.stringify(lines)]);
  const before = await count();
  await expect(give(paper)).rejects.toThrow('over_allocated');
  expect(await count()).toBe(before);
  expect(await value(who,'SELECT app.issued_get($1) AS v',[paper])).toMatchObject({ state: 'printed', paymentId: null });
  expect(await ledgerLines(paper)).toEqual([]);
});

it('tracks a bank-paid expense and a supplier opening, and preserves a voided leaf’s visible photo', async () => {
  const id = await book();
  const open = await value<string>(a.as('admin'), "SELECT app.set_supplier_opening_balance($1,50000,'2025-01-01') AS v", [a.p.supplier]);
  const paper = await save(draft(id, { supplier_id: a.p.supplier, amount_centimes: 20000,
    allocations: [{ document_id: open, amount_centimes: 20000 }] }));
  expect(await reserved(open)).toBe(20000);
  await cancel(paper);
  await query(a.as('finance'), `SELECT app.record_supplier_payment_once($1,$2,'transfer',35000,$3::date,'{}',NULL,$4::jsonb)`,
    [randomUUID(), a.p.supplier, day, JSON.stringify([{ document_id: open, amount_centimes: 35000 }])]);
  const onOpening = (amount: number) => save(draft(id, { supplier_id: a.p.supplier, amount_centimes: amount,
    reserve_leaf: false, allocations: [{ document_id: open, amount_centimes: amount }] }));
  await expect(onOpening(15001)).rejects.toThrow('over_allocated');
  await onOpening(15000);
  expect(await reserved(open)).toBe(15000);
  const expense = await bankExpense(24000, 4000);
  const tracking = await save(draft(id, { expense_id: expense, amount_centimes: 24000 }), a.as('finance'));
  expect(await getPaper(tracking)).toMatchObject({ expenseId: expense, supplierId: null, paymentId: null, allocations: [] });
  const leaves = (await getBook(id)).leaves;
  const ownPhoto = randomUUID();
  const foreignPhoto = randomUUID();
  for (const [who, image] of [[a, ownPhoto], [b, foreignPhoto]] as const) {
    await query(who.as('admin'), "SELECT app.register_file($1,'document','image/jpeg',40,$2)", [image, 'b'.repeat(64)]);
  }
  const voidWithPhoto = (photo: string) => query(a.as('finance'), "SELECT app.instrument_leaf_void($1,'spoiled','Déchiré',$2)", [leaves[1]!.id, photo]);
  await expect(voidWithPhoto(foreignPhoto)).rejects.toThrow('not_found');
  await voidWithPhoto(ownPhoto);
  expect((await getBook(id)).leaves[1]).toMatchObject({ state: 'spoiled', photoFileId: ownPhoto });
});

it('caps live expense papers to the centime and releases room on edits, cancellation and rejection', async () => {
  const expense = await bankExpense(24000);
  const bookId = await book();
  const claim = (amount: number, id?: string) =>
    save(draft(bookId, { id, expense_id: expense, amount_centimes: amount }), a.as('finance'));
  const first = await claim(15001);
  await expect(claim(9000)).rejects.toMatchObject({ message: 'over_allocated', detail: first + ' 0000100' });
  const second = await claim(8999);
  await expect(claim(15002, first)).rejects.toThrow('over_allocated');
  expect((await getPaper(first)).amountCentimes).toBe(15001);
  await claim(10000, first);
  await cancel(second);
  const rest = await claim(14000);

  // These later lifecycle states still cover the expense until the paper fails.
  for (const state of ['printed', 'given']) {
    await db.asAdmin((q) => q('UPDATE issued_instruments SET state=$2 WHERE id=$1', [first, state]));
    await expect(claim(1)).rejects.toThrow('over_allocated');
  }
  await db.asAdmin((q) => q("UPDATE issued_instruments SET outcome='cashed',outcome_on=$2 WHERE id=$1", [first, day]));
  await expect(claim(1)).rejects.toThrow('over_allocated');
  const number = (await getPaper(rest)).leafNumber;
  await withPin('SELECT app.instrument_give($1,$2,$3,true,NULL,NULL)',[randomUUID(),rest,number]);
  await withPin("SELECT app.instrument_outcome($1,$2,'rejected',app.today(),'Rejet essai',NULL)",[randomUUID(),rest]);
  await expect(claim(14001)).rejects.toThrow('over_allocated');
  await claim(14000);
});

// Each writer uses its own real PostgreSQL connection and transaction.
async function race(sql: string, bodies: object[], role: 'achats' | 'finance' = 'achats') {
  const connections: Db[] = [];
  try {
    for (const _ of bodies) connections.push(await openPg(db.url!));
    return await Promise.allSettled(connections.map(async (conn, i) => {
      await conn.exec('BEGIN');
      try {
        await conn.exec('SET LOCAL ROLE app_user');
        await conn.query("SELECT set_config('app.company_id',$1,true), set_config('app.user_id',$2,true)", [a.co.companyId, a.co.userIds[role]]);
        const [result] = await conn.query<{ v: string }>(sql, [JSON.stringify(bodies[i])]);
        await conn.exec('COMMIT');
        return result!.v;
      } catch (error) {
        await conn.exec('ROLLBACK');
        throw error;
      }
    }));
  } finally {
    await Promise.all(connections.map((conn) => conn.close()));
  }
}

it.skipIf(!process.env.TEST_DATABASE_URL)('serializes overlapping books, consecutive leaf claims and two books claiming the same bill', async () => {
  const range = { series: 'RACE', first_number: '0000001', last_number: '0000002' };
  const books = await race(createBookSql, [bookInput(range), bookInput(range)]);
  expect(books.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(books.find((r) => r.status === 'rejected')).toMatchObject({ reason: { message: 'number_taken' } });
  const first = await book();
  const sameBook = await race(saveSql, [draft(first), draft(first)]);
  expect(sameBook.every((r) => r.status === 'fulfilled')).toBe(true);
  expect((await getBook(first)).leaves.filter((leaf) => leaf.state === 'reserved').map((leaf) => leaf.number)).toEqual(['0000100','0000101']);
  const doc = await instrumentBill(db, a, 60000, 10000);
  const full = { supplier_id: a.p.supplier, amount_centimes: 60000, allocations: [{ document_id: doc, amount_centimes: 60000 }] };
  const second = await book();
  const claims = await race(saveSql, [draft(first, full), draft(second, full)]);
  expect(claims.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(claims.find((r) => r.status === 'rejected')).toMatchObject({ reason: { message: 'over_allocated' } });
  expect(await reserved(doc)).toBe(60000);
});

it.skipIf(!process.env.TEST_DATABASE_URL)('serializes two books claiming the same expense', async () => {
  const expense = await bankExpense(24000);
  const left = await book();
  const right = await book();
  const amount = { expense_id: expense, amount_centimes: 16000 };
  const claims = await race(saveSql, [draft(left, amount), draft(right, amount)], 'finance');
  expect(claims.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(claims.find((r) => r.status === 'rejected')).toMatchObject({ reason: { message: 'over_allocated' } });
  await save(draft(left, { expense_id: expense, amount_centimes: 8000 }), a.as('finance'));
});

it('a paper made whole is handed over even when VAT became due after it was printed; its bill keeps its nature meanwhile (1614)', async () => {
  const { c, today, confirmed, give } = await ledgerIssuer();
  const finance = c.as('finance');
  await query(c.as('owner'), "SELECT app.set_cgi_party('supplier',$1,'INDIVIDUAL_SUPPLIER',true,NULL,NULL)", [c.p.supplier]);
  const small = await instrumentBill(db, c, 120000, 20000, 'LISTED_SERVICE');
  const paper = await confirmed('cheque', 120000, { allocations: [{ document_id: small, amount_centimes: 120000 }] });
  await expect(query(c.as('owner'), "SELECT app.set_cgi_operation('out',$1,'GOODS')", [small])).rejects.toThrow('document_linked');
  // The month passes 50 000 DH with this supplier: the small service is now concerned as well.
  const large = await instrumentBill(db, c, 6000000, 1000000, 'LISTED_SERVICE');
  await query(finance, "SELECT app.record_supplier_payment_once($1,$2,'transfer',5000000,$3,NULL,NULL,$4)", [randomUUID(), c.p.supplier, today,
    JSON.stringify([{ document_id: large, amount_centimes: 5000000, fiscal: { gross_centimes: 6000000, certificate_ref: 'RAS 1' } }])]);
  await give(paper);
  const [settled] = await db.asAdmin(q => q<{ f: object }>('SELECT fiscal_evidence AS f FROM payment_allocations WHERE supplier_invoice_id=$1', [small]));
  expect(settled!.f).toMatchObject({ ras: 0, net: 120000, ras_due_bp: 10000, without_withholding: true });
});
