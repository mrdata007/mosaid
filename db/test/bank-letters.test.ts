// 1483: bank letters (ordre de virement OV-YYYY-NNNN, demande de chéquier DC-YYYY-NNNN). The database half: the
// gap-free series, the RIB rule, one debit account per order, the totals and the words, tenant isolation, permissions.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let a: SeededCompany;
let b: SeededCompany;
let keyA: string;
let accountA1: string;
let accountA2: string;
let supplierA: string;
let supplierB: string;
let supplierC: string;

const as = (c: SeededCompany, role: Role): UserCtx => ({ companyId: c.companyId, userId: c.userIds[role], deviceId: c.deviceId });
const q = <T>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (run) => run<T>(sql, args));
const wrapped = 'test:' + Buffer.alloc(60, 65).toString('base64');
const encrypted = Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, 70)]);
const fp = 'f'.repeat(64);
// Real RIBs (the MOD 97 key is the last two digits): 011 519 0000012050005349 21 is the published iban.com example.
const RIB_OK = '011519000001205000534921';
const RIB_OK_2 = '0070000000000000000067' + keyOf('0070000000000000000067');
function keyOf(first22: string): string {
  return String(97n - ((BigInt(first22) * 100n) % 97n)).padStart(2, '0');
}

async function account(c: SeededCompany, key: string, label: string): Promise<string> {
  const id = randomUUID();
  await q(as(c, 'owner'), 'SELECT app.bank_account_add_once($1,$2,$3,$4,$5,$6,$7,$8)::text', [randomUUID(), id, label, 'Banque fictive', key, encrypted, '6789', fp]);
  return id;
}
async function supplier(c: SeededCompany, name: string): Promise<string> {
  const [r] = await q<{ id: string }>(as(c, 'owner'), `SELECT app.create_supplier($1, 'test/f.jpg')::text AS id`, [name]);
  return r!.id;
}
async function transfer(c: SeededCompany, supplierId: string, amount: number, bankId: string | null, method = 'transfer'): Promise<string> {
  const [r] = await q<{ id: string }>(
    as(c, 'owner'),
    `SELECT app.record_supplier_payment_noted($1,$2,$3::app.payment_method,$4,$5::date,'{}',NULL,'[]',$6)::text AS id`,
    [randomUUID(), supplierId, method, amount, new Date().toISOString().slice(0, 10), bankId],
  );
  return r!.id;
}
const setRib = (c: SeededCompany, supplierId: string, rib: string, role: Role = 'owner') =>
  q(as(c, role), 'SELECT app.bank_letters_supplier_rib_set($1,$2,$3)', [supplierId, rib, 'Banque du fournisseur']);
const issue = (c: SeededCompany, ids: string[], opts: { event?: string; role?: Role; city?: string | null } = {}) =>
  q<{ v: { id: string; replay: boolean } }>(
    as(c, opts.role ?? 'owner'),
    'SELECT app._bank_letter_issue_transfer($1,$2::uuid[],$3,NULL,$4,$5) AS v',
    [opts.event ?? randomUUID(), ids, opts.city === undefined ? 'Casablanca' : opts.city, 'Agence Maarif', fp],
  ).then(([r]) => r!.v);
const letter = (c: SeededCompany, id: string, role: Role = 'owner') =>
  q<{ v: Record<string, unknown> }>(as(c, role), 'SELECT app._bank_letter_get($1) AS v', [id]).then(([r]) => r!.v);

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Essai lettres A');
  b = await seedCompany(t, 'Essai lettres B');
  keyA = randomUUID();
  await t.asAdmin((run) =>
    run('INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES ($1,$2,$3), ($4,$5,$3)', [keyA, a.companyId, wrapped, randomUUID(), b.companyId]),
  );
  accountA1 = await account(a, keyA, 'Compte 1');
  accountA2 = await account(a, keyA, 'Compte 2');
  supplierA = await supplier(a, 'Bois du Nord SARL');
  supplierB = await supplier(a, 'Quincaillerie Atlas');
  supplierC = await supplier(b, 'Fournisseur de B');
  await setRib(a, supplierA, RIB_OK);
  await setRib(a, supplierB, RIB_OK_2);
}, 120_000);
afterAll(async () => {
  await t?.db.close();
});

it('rejects a RIB that is not 24 digits or whose key is wrong, and keeps one RIB per supplier', async () => {
  await expect(setRib(a, supplierA, RIB_OK.slice(0, 23))).rejects.toThrow('rib_invalid');
  await expect(setRib(a, supplierA, RIB_OK.slice(0, 22) + '00')).rejects.toThrow('rib_invalid');
  await expect(setRib(a, supplierA, 'ABCDEFGHIJKLMNOPQRSTUVWX')).rejects.toThrow('rib_invalid');
  await setRib(a, supplierA, RIB_OK); // same again: an update, no second row
  const rows = await t.asAdmin((run) => run<{ n: number }>('SELECT count(*)::int AS n FROM public.supplier_bank_details WHERE supplier_id = $1', [supplierA]));
  expect(rows[0]!.n).toBe(1);
  await expect(setRib(a, supplierC, RIB_OK)).rejects.toThrow('not_found'); // another company's supplier
});

it('numbers OV-YYYY-NNNN gap-free, keeps the number on reprint, and a failed letter gives its number back', async () => {
  const year = new Date().getFullYear();
  const p1 = await transfer(a, supplierA, 1234567, accountA1);
  const p2 = await transfer(a, supplierB, 50000, accountA1);
  const first = await issue(a, [p1]);
  const l1 = await letter(a, first.id);
  expect(l1.displayNumber).toBe(`OV-${year}-0001`);

  // A refused letter (bad city) consumes nothing: the next good one is 0002.
  await expect(issue(a, [p2], { city: null })).rejects.toThrow('invalid_input');
  const second = await issue(a, [p2]);
  expect((await letter(a, second.id)).displayNumber).toBe(`OV-${year}-0002`);

  // A replay of the same event: the same letter, no new number.
  const p3 = await transfer(a, supplierA, 100, accountA1);
  const event = randomUUID();
  const third = await issue(a, [p3], { event });
  expect(await issue(a, [p3], { event })).toEqual({ id: third.id, replay: true });
  expect((await letter(a, third.id)).displayNumber).toBe(`OV-${year}-0003`);
  const counter = await t.asAdmin((run) => run<{ n: number }>(`SELECT last_number AS n FROM public.document_counters WHERE company_id = $1 AND doc_type = 'bank_letter_transfer'`, [a.companyId]));
  expect(counter[0]!.n).toBe(3);

  // Prints: the first needs no reason, later ones do; the number never changes.
  const sha = 'a'.repeat(64);
  const rec = (id: string, reason: string | null) => q<{ n: number }>(as(a, 'owner'), 'SELECT app._bank_letter_print_record($1,$2,$3) AS n', [id, reason, sha]);
  expect((await rec(first.id, null))[0]!.n).toBe(1);
  await expect(rec(first.id, null)).rejects.toThrow('reason_required');
  await expect(rec(first.id, 'x')).rejects.toThrow('reason_required');
  expect((await rec(first.id, 'Papier froissé'))[0]!.n).toBe(2);
  expect((await letter(a, first.id)).displayNumber).toBe(`OV-${year}-0001`);
  expect((await letter(a, first.id)).printCount).toBe(2);
});

it('prints the totals and the words from the database, centimes included (12 345,67)', async () => {
  const p = await transfer(a, supplierB, 1234567, accountA1);
  const built = await q<{ v: { totalCentimes: number; totalWordsFr: string; lines: { amountCentimes: number; reference: string; rib: string; beneficiary: string }[] } }>(
    as(a, 'owner'), 'SELECT app._bank_letter_transfer_build($1::uuid[]) AS v', [[p]]);
  const v = built[0]!.v;
  expect(v.totalCentimes).toBe(1234567);
  expect(v.totalWordsFr).toMatch(/douze mille trois cent quarante-cinq dirhams/);
  expect(v.totalWordsFr).toMatch(/soixante-sept centimes/);
  expect(v.lines).toHaveLength(1);
  expect(v.lines[0]).toMatchObject({ beneficiary: 'Quincaillerie Atlas', rib: RIB_OK_2, amountCentimes: 1234567 });
  expect(v.lines[0]!.reference).toMatch(/^Paiement n° /); // no allocated invoice: the payment's own number
});

it('blocks mixed debit accounts, a cheque, a missing RIB and a payment already in an order', async () => {
  const onA1 = await transfer(a, supplierA, 100, accountA1);
  const onA2 = await transfer(a, supplierA, 100, accountA2);
  await expect(issue(a, [onA1, onA2])).rejects.toThrow('mixed_debit_accounts');
  const [cheque] = await q<{ id: string }>(as(a, 'owner'),
    `SELECT app.record_supplier_payment_noted($1,$2,'cheque',100,$3::date,'{"number":"0001234","bank_name":"Banque"}',NULL,'[]',$4)::text AS id`,
    [randomUUID(), supplierA, new Date().toISOString().slice(0, 10), accountA1]);
  await expect(issue(a, [cheque!.id])).rejects.toThrow('not_a_transfer');
  await expect(issue(a, [onA1, onA1])).rejects.toThrow('invalid_input');
  await expect(issue(a, [])).rejects.toThrow('invalid_input');

  const noRib = await supplier(a, 'Sans RIB');
  const p = await transfer(a, noRib, 100, accountA1);
  await expect(issue(a, [p])).rejects.toThrow('rib_missing');
  // Every other line of a refused letter is untouched: nothing was linked.
  const links = await t.asAdmin((run) => run<{ n: number }>('SELECT count(*)::int AS n FROM public.bank_letter_payments WHERE payment_id = $1', [p]));
  expect(links[0]!.n).toBe(0);

  const first = await issue(a, [onA1]);
  await expect(issue(a, [onA1])).rejects.toThrow('already_in_letter');
  expect(first.replay).toBe(false);
});

it('keeps every company apart', async () => {
  const p = await transfer(a, supplierA, 100, accountA1);
  const l = await issue(a, [p]);
  await expect(letter(b, l.id)).rejects.toThrow('not_found');
  await expect(issue(b, [p])).rejects.toThrow('not_found');
  const own = await q<{ v: { id: string }[] }>(as(b, 'owner'), `SELECT app.bank_letters_list('transfer_order') AS v`);
  expect(own[0]!.v).toEqual([]);
  const cand = await q<{ v: { paymentId: string }[] }>(as(b, 'owner'), 'SELECT app.bank_letters_transfer_candidates() AS v');
  expect(cand[0]!.v).toEqual([]);
});

it('asks the rights of the supplier payments', async () => {
  const p = await transfer(a, supplierA, 100, accountA1);
  // comptable_lecture reads supplier payments but cannot record: no preview, issue, RIB or print.
  await expect(issue(a, [p], { role: 'comptable_lecture' })).rejects.toThrow('forbidden_role');
  await expect(setRib(a, supplierA, RIB_OK, 'comptable_lecture')).rejects.toThrow('forbidden_role');
  await expect(q(as(a, 'ventes'), 'SELECT app.bank_letters_transfer_candidates()')).rejects.toThrow('forbidden_role');
  await expect(q(as(a, 'ventes'), `SELECT app.bank_letters_list('transfer_order')`)).rejects.toThrow('forbidden_role');
  const l = await issue(a, [p], { role: 'achats' });
  await expect(letter(a, l.id, 'comptable_lecture')).rejects.toThrow('forbidden_role');
  await expect(q(as(a, 'comptable_lecture'), 'SELECT app._bank_letter_print_record($1,NULL,$2)', [l.id, 'b'.repeat(64)])).rejects.toThrow('forbidden_role');
});

it('makes a book request DC-YYYY-NNNN for a cheque book and suggests a new book when few leaves remain', async () => {
  const year = new Date().getFullYear();
  const [book] = await q<{ id: string }>(
    as(a, 'owner'),
    `SELECT app.instrument_book_create($1::jsonb)::text AS id`,
    [JSON.stringify({ client_event_id: randomUUID(), kind: 'cheque', bank_account_id: accountA1, first_number: '0000100', last_number: '0000103' })],
  );
  const [books] = await q<{ v: { id: string; freeLeaves: number; suggest: boolean; kind: string }[] }>(as(a, 'owner'), 'SELECT app.bank_letters_books() AS v');
  expect(books!.v.find((x) => x.id === book!.id)).toMatchObject({ freeLeaves: 4, suggest: true, kind: 'cheque' });
  const [made] = await q<{ v: { id: string } }>(
    as(a, 'owner'), 'SELECT app._bank_letter_issue_book($1,$2,50,$3,NULL,NULL,$4) AS v', [randomUUID(), book!.id, 'Rabat', fp]);
  const got = await letter(a, made!.v.id);
  expect(got.displayNumber).toBe(`DC-${year}-0001`);
  expect(got.snapshot).toMatchObject({ quantity: 50, city: 'Rabat', book: { kind: 'cheque' } });
  await expect(q(as(a, 'owner'), 'SELECT app._bank_letter_issue_book($1,$2,0,$3,NULL,NULL,$4)', [randomUUID(), book!.id, 'Rabat', fp])).rejects.toThrow('invalid_input');
  await expect(q(as(a, 'comptable_lecture'), 'SELECT app._bank_letter_issue_book($1,$2,10,$3,NULL,NULL,$4)', [randomUUID(), book!.id, 'Rabat', fp])).rejects.toThrow('forbidden_role');
  await expect(q(as(b, 'owner'), 'SELECT app._bank_letter_issue_book($1,$2,10,$3,NULL,NULL,$4)', [randomUUID(), book!.id, 'Rabat', fp])).rejects.toThrow('not_found');
});

it('keeps the tables and the audit log private: no app_user privilege, letters audited with their content masked', async () => {
  const priv = await t.asAdmin((run) =>
    run<{ t: string; ok: boolean }>(
      `SELECT x AS t, has_any_column_privilege('app_user', ('public.' || x)::regclass, 'SELECT,INSERT,UPDATE') AS ok
         FROM unnest(ARRAY['supplier_bank_details','bank_letters','bank_letter_prints','bank_letter_payments']) x`));
  expect(priv.filter((r) => r.ok)).toEqual([]);
  const audit = await t.asAdmin((run) =>
    run<{ new_row: Record<string, unknown> }>(`SELECT new_row FROM public.audit_log WHERE company_id = $1 AND table_name = 'bank_letters' LIMIT 1`, [a.companyId]));
  expect(audit[0]!.new_row.snapshot).toBe('[masqué]');
  const ribAudit = await t.asAdmin((run) =>
    run<{ new_row: Record<string, unknown> }>(`SELECT new_row FROM public.audit_log WHERE company_id = $1 AND table_name = 'supplier_bank_details' LIMIT 1`, [a.companyId]));
  expect(ribAudit[0]!.new_row.rib).toBe('[masqué]');
  await expect(t.asAdmin((run) => run('UPDATE public.bank_letters SET total_centimes = 1'))).rejects.toThrow('immutable_row');
});
