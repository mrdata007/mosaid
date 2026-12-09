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
let keyB: string;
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
// The API seals the RIB (and checks the 24 digits + MOD 97 key); the database stores the sealed blob + last4.
const setRib = (c: SeededCompany, supplierId: string, rib: string, role: Role = 'owner', opts: { enc?: Buffer; last4?: string; replace?: boolean } = {}) =>
  q(as(c, role), 'SELECT app.bank_letters_supplier_rib_set($1,$2,$3,$4,$5,$6)',
    [supplierId, c === a ? keyA : keyB, opts.enc ?? encrypted, opts.last4 ?? rib.slice(-4), 'Banque du fournisseur', opts.replace ?? true]);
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
  keyB = randomUUID();
  await t.asAdmin((run) =>
    run('INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES ($1,$2,$3), ($4,$5,$3)', [keyA, a.companyId, wrapped, keyB, b.companyId]),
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

it('stores a supplier RIB sealed (blob + last4, no clear RIB), refuses a malformed seal, one RIB per supplier', async () => {
  // The 24 digits and the MOD 97 key are checked by the API before sealing (api test); the database checks the seal.
  await expect(setRib(a, supplierA, RIB_OK, 'owner', { last4: '12a4' })).rejects.toThrow('rib_invalid');
  await expect(setRib(a, supplierA, RIB_OK, 'owner', { enc: Buffer.alloc(4) })).rejects.toThrow('rib_invalid');
  const cols = await t.asAdmin((run) => run<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'supplier_bank_details' AND column_name LIKE 'rib%'`));
  expect(cols.map((c) => c.column_name).sort()).toEqual(['rib_enc', 'rib_key_id', 'rib_last4']);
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
  const built = await q<{ v: { totalCentimes: number; totalWordsFr: string; lines: { amountCentimes: number; reference: string; hasRib: boolean; ribLast4: string; beneficiary: string }[] } }>(
    as(a, 'owner'), 'SELECT app._bank_letter_transfer_build($1::uuid[]) AS v', [[p]]);
  const v = built[0]!.v;
  expect(v.totalCentimes).toBe(1234567);
  expect(v.totalWordsFr).toMatch(/douze mille trois cent quarante-cinq dirhams/);
  expect(v.totalWordsFr).toMatch(/soixante-sept centimes/);
  expect(v.lines).toHaveLength(1);
  expect(v.lines[0]).toMatchObject({ beneficiary: 'Quincaillerie Atlas', hasRib: true, ribLast4: RIB_OK_2.slice(-4), amountCentimes: 1234567 });
  expect(JSON.stringify(v)).not.toContain(RIB_OK_2); // never a clear RIB, only the sealed blob and the last 4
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
  expect(ribAudit[0]!.new_row.rib_enc).toBe('[masqué]');
  expect(ribAudit[0]!.new_row.rib_last4).toMatch(/^[0-9]{4}$/); // the last 4 stay visible: a change reads …1234 -> …5678
  await expect(t.asAdmin((run) => run('UPDATE public.bank_letters SET total_centimes = 1'))).rejects.toThrow('immutable_row');
});

it('refuses to replace an existing supplier RIB unless the caller says the PIN was met (no PIN race), row unchanged', async () => {
  const s = await supplier(a, 'Fournisseur course PIN');
  await setRib(a, s, RIB_OK, 'owner', { replace: false }); // first RIB: nothing to replace, no PIN
  const read = () => t.asAdmin((run) => run<{ rib_last4: string }>('SELECT rib_last4 FROM public.supplier_bank_details WHERE supplier_id = $1', [s])).then((r) => r[0]!.rib_last4);
  expect(await read()).toBe(RIB_OK.slice(-4));
  await expect(setRib(a, s, RIB_OK_2, 'owner', { replace: false })).rejects.toThrow('pin_required');
  expect(await read()).toBe(RIB_OK.slice(-4)); // unchanged
  await setRib(a, s, RIB_OK_2, 'owner', { replace: true });
  expect(await read()).toBe(RIB_OK_2.slice(-4));
  // The seal must carry the MSDRV1 header like bank_accounts.rib_enc
  await expect(setRib(a, s, RIB_OK, 'owner', { enc: Buffer.alloc(64, 1) })).rejects.toThrow();
});

it('keeps no clear RIB in a letter: the snapshot holds each line sealed (blob + last4)', async () => {
  const p = await transfer(a, supplierA, 321, accountA1);
  const l = await issue(a, [p]);
  const got = await letter(a, l.id);
  const lines = (got.snapshot as { lines: Record<string, unknown>[] }).lines;
  expect(lines[0]).toMatchObject({ hasRib: true, ribLast4: RIB_OK.slice(-4), ribKeyId: keyA });
  expect(lines[0]).not.toHaveProperty('rib');
  expect(JSON.stringify(got)).not.toContain(RIB_OK);
  expect(Object.keys(got.wrappedKeys as object)).toEqual([keyA]); // the key the API needs to open the line
});

it('a failure after the number was taken gives the number back (same transaction)', async () => {
  const counter = () => t.asAdmin((run) => run<{ n: number }>(
    `SELECT coalesce(max(last_number), 0)::int AS n FROM public.document_counters WHERE company_id = $1 AND doc_type = 'bank_letter_transfer'`, [a.companyId])).then((r) => r[0]!.n);
  const before = await counter();
  const p = await transfer(a, supplierA, 555, accountA1);
  await expect(t.asUser(as(a, 'owner'), async (run) => {
    await run('SELECT app._bank_letter_issue_transfer($1,$2::uuid[],$3,NULL,NULL,$4)', [randomUUID(), [p], 'Casablanca', fp]);
    throw new Error('render_failed');
  })).rejects.toThrow('render_failed');
  expect(await counter()).toBe(before); // the number went back with the rolled back transaction
  const links = await t.asAdmin((run) => run<{ n: number }>('SELECT count(*)::int AS n FROM public.bank_letter_payments WHERE payment_id = $1', [p]));
  expect(links[0]!.n).toBe(0);
  const l = await issue(a, [p]);
  expect((await letter(a, l.id)).displayNumber).toBe(`OV-${new Date().getFullYear()}-${String(before + 1).padStart(4, '0')}`);
});

it('totals the lines (total = sum) and writes a large amount in words (1 234 567,89)', async () => {
  const p1 = await transfer(a, supplierA, 123456789, accountA1);
  const p2 = await transfer(a, supplierB, 25001, accountA1);
  const p3 = await transfer(a, supplierA, 9, accountA1);
  const built = await q<{ v: { totalCentimes: number; totalWordsFr: string; lines: { amountCentimes: number }[] } }>(
    as(a, 'owner'), 'SELECT app._bank_letter_transfer_build($1::uuid[]) AS v', [[p1, p2, p3]]);
  const v = built[0]!.v;
  expect(v.lines).toHaveLength(3);
  expect(v.lines.reduce((s, l) => s + l.amountCentimes, 0)).toBe(v.totalCentimes);
  expect(v.totalCentimes).toBe(123456789 + 25001 + 9);
  const words = await q<{ w: string }>(as(a, 'owner'), 'SELECT app.amount_in_words($1::bigint) AS w', [123456789]);
  expect(words[0]!.w).toBe('un million deux cent trente-quatre mille cinq cent soixante-sept dirhams et quatre-vingt-neuf centimes');
  const l = await issue(a, [p1, p2, p3]);
  const got = await letter(a, l.id);
  expect((got.snapshot as { totalCentimes: number }).totalCentimes).toBe(v.totalCentimes);
});

it('refuses a cancelled payment (and does not offer it)', async () => {
  const p = await transfer(a, supplierA, 700, accountA1);
  await q(as(a, 'owner'), `SELECT app.set_payment_status_once($1,$2,'out','cancelled',$3::date)`, [randomUUID(), p, new Date().toISOString().slice(0, 10)]);
  await expect(issue(a, [p])).rejects.toThrow('not_a_transfer');
  const cand = await q<{ v: { paymentId: string }[] }>(as(a, 'owner'), 'SELECT app.bank_letters_transfer_candidates() AS v');
  expect(cand[0]!.v.some((x) => x.paymentId === p)).toBe(false);
});

it('refuses DELETE on the letters, the prints and the payment links (and UPDATE)', async () => {
  const p = await transfer(a, supplierA, 410, accountA1);
  const l = await issue(a, [p]);
  await q(as(a, 'owner'), 'SELECT app._bank_letter_print_record($1,NULL,$2)', [l.id, 'c'.repeat(64)]);
  for (const table of ['bank_letters', 'bank_letter_prints', 'bank_letter_payments']) {
    await expect(t.asAdmin((run) => run(`DELETE FROM public.${table}`)), `DELETE ${table}`).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((run) => run(`TRUNCATE public.${table} CASCADE`)), `TRUNCATE ${table}`).rejects.toThrow();
  }
  await expect(t.asAdmin((run) => run(`UPDATE public.bank_letter_prints SET reason = 'x y z'`))).rejects.toThrow('immutable_row');
  await expect(t.asAdmin((run) => run(`UPDATE public.bank_letter_payments SET payment_id = gen_random_uuid()`))).rejects.toThrow('immutable_row');
});

it('a custom role with supplier_payments.record but no cash / bank right can still make the order (bank account lookup)', async () => {
  const [r] = await q<{ id: string }>(as(a, 'owner'), `SELECT app.create_role('Virements seuls')::text AS id`);
  await q(as(a, 'owner'), `SELECT app.set_role_permissions($1, '{supplier_payments.view,supplier_payments.record}')`, [r!.id]);
  const perms = await t.asAdmin((run) => run<{ permission_code: string }>('SELECT permission_code FROM public.role_permissions WHERE role_id = $1', [r!.id]));
  expect(perms.map((x) => x.permission_code)).not.toContain('cash.manage');
  const [u] = await t.asAdmin((run) => run<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Virements') RETURNING id::text AS id`));
  await t.asAdmin((run) => run('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1,$2,$3)', [a.companyId, u!.id, r!.id]));
  const ctx: UserCtx = { companyId: a.companyId, userId: u!.id, deviceId: a.deviceId };
  const p = await transfer(a, supplierA, 1200, accountA1);
  const made = await q<{ v: { id: string } }>(ctx, 'SELECT app._bank_letter_issue_transfer($1,$2::uuid[],$3,NULL,NULL,$4) AS v', [randomUUID(), [p], 'Casablanca', fp]);
  const got = await q<{ v: { envelope: { id: string } } }>(ctx, 'SELECT app._bank_letter_get($1) AS v', [made[0]!.v.id]);
  expect(got[0]!.v.envelope.id).toBe(accountA1);
  const pre = await q<{ v: { debit: { id: string } } }>(ctx, 'SELECT app._bank_letter_transfer_envelope($1::uuid[]) AS v', [[p]]);
  expect(pre[0]!.v).toBeTruthy();
  // ...but the account itself stays closed to that role (no cash.manage): the policy is a lookup for the letters only.
  await expect(q(ctx, 'SELECT app.bank_accounts_list()')).rejects.toThrow('forbidden_role');
});
