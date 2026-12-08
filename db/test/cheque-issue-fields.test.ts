// 1484: cheque/LCN issue fields (cause, remarks, invoice date, payment delay, due date), LCN drawer / drawee / due date,
// « Duplicata de » link and the print options (barré, payable à vue; acceptance date, bon pour aval).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { instrumentAccount } from './fixtures/issued-instruments.js';

let db: TestDb;
let a: InvoicingCo;
let b: InvoicingCo;
let account: string;
let secondAccount: string;
let otherAccount: string;
const day = '2026-09-10';
const pinHash = '8'.repeat(64);
const query = <T>(who: UserCtx, sql: string, args: unknown[] = []) => db.asUser(who, (q) => q<T>(sql, args));
async function value<T>(who: UserCtx, sql: string, args: unknown[] = []) {
  return (await query<{ v: T }>(who, sql, args))[0]!.v;
}
const withPin = <T>(sql: string, args: unknown[]) => db.asUser({ ...a.as('achats'), deviceId: a.co.deviceId }, async (q) => {
  await q("SELECT set_config('app.cheque_session_hash',$1,true)", [pinHash]);
  return q<T>(sql, args);
});
const book = (fields: object = {}, who = a.as('achats')) => value<string>(who, 'SELECT app.instrument_book_create($1::jsonb) AS v', [JSON.stringify({
  client_event_id: randomUUID(), bank_account_id: account, kind: 'cheque', first_number: '0000100', last_number: '0000106',
  series: randomUUID(), ...fields,
})]);
const lcnBook = (fields: object = {}, who = a.as('achats')) => book({ kind: 'lcn', first_number: '0100', last_number: '0106', ...fields }, who);
const draft = (bookId: string, fields: object = {}) => ({
  client_event_id: randomUUID(), book_id: bookId, payee_name: 'Essai papier', amount_centimes: 100,
  words_lang: 'fr', place: 'Rabat', issue_date: day, ...fields,
});
const lcnDraft = (bookId: string, fields: object = {}) => draft(bookId, { drawer_name: 'Tireur SARL', due_date: '2026-10-10', ...fields });
const save = (input: object, who = a.as('achats')) => value<string>(who, 'SELECT app.issued_save_for_api($1::jsonb) AS v', [JSON.stringify(input)]);
type Paper = {
  id: string; state: string; leafId: string | null; cause: string | null; remarks: string | null; invoiceDate: string | null;
  paymentDelayDays: number | null; dueDate: string | null; duplicateOfLeafId: string | null; duplicateOfLeafNumber: string | null;
  drawerName: string | null; drawee: { name: string | null; address: string | null; branch: string | null };
  printOptions: { crossed: boolean; payableAtSight: boolean; acceptanceDate: string | null; bonPourAval: boolean };
};
const get = (id: string) => value<Paper>(a.as('comptable_lecture'), 'SELECT app.issued_get($1) AS v', [id]);
type Candidate = { leafId: string; bookId: string; number: string; state: string; payeeName: string | null; amountCentimes: number | null };
const candidates = (bookId: string, who = a.as('achats')) => value<Candidate[]>(who, 'SELECT app.issued_duplicate_candidates($1) AS v', [bookId]);
type Leaf = { id: string; number: string; state: string };
const leaves = async (id: string) => (await value<{ leaves: Leaf[] }>(a.as('comptable_lecture'), 'SELECT app.instrument_book_get($1) AS v', [id])).leaves;
const spoil = (leaf: string, state = 'spoiled') => withPin('SELECT app.instrument_leaf_void($1,$2,$3,NULL)', [leaf, state, 'Essai ' + state]);

beforeAll(async () => {
  db = await createTestDb();
  a = await seedInvoicing(db, 'Champs A');
  b = await seedInvoicing(db, 'Champs B');
  await db.asAdmin((q) => q(`INSERT INTO auth.sessions(token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
    VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`, [pinHash, a.co.companyId, a.co.userIds.achats, a.co.deviceId]));
  account = await instrumentAccount(db, a);
  otherAccount = await instrumentAccount(db, b);
  const [{ id: key }] = await db.asAdmin((q) => q<{ id: string }>('SELECT id FROM company_file_keys WHERE company_id=$1', [a.co.companyId])) as [{ id: string }];
  secondAccount = randomUUID();
  await db.asUser(a.as('owner'), (q) => q("SELECT app.bank_account_add_once($1,$2,'Compte deux','Banque deux',$3,$4,'1234',$5)",
    [randomUUID(), secondAccount, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, 71)]), 'e'.repeat(64)]));
}, 300_000);
afterAll(async () => { await db?.db.close(); });

it('stores cause, remarks, invoice date, payment delay and due date on a cheque and returns each of them', async () => {
  const id = await book();
  const paper = await save(draft(id, {
    cause: 'Facture F-2026-14', remarks: 'À remettre en main propre', invoice_date: '2026-08-11', payment_delay_days: 30, due_date: '2026-09-10',
  }));
  expect(await get(paper)).toMatchObject({
    cause: 'Facture F-2026-14', remarks: 'À remettre en main propre', invoiceDate: '2026-08-11', paymentDelayDays: 30, dueDate: '2026-09-10',
    duplicateOfLeafId: null, duplicateOfLeafNumber: null,
  });
  // A bare draft keeps all of them empty, and every print option off.
  const bare = await get(await save(draft(id)));
  expect(bare).toMatchObject({ cause: null, remarks: null, invoiceDate: null, paymentDelayDays: null, dueDate: null,
    drawee: { name: null, address: null, branch: null },
    printOptions: { crossed: false, payableAtSight: false, acceptanceDate: null, bonPourAval: false } });
  // The fields are editable while the paper is only prepared, and a re-save with the same event answers the same paper.
  const edit = draft(id, { id: paper, cause: 'Autre objet', remarks: null, invoice_date: '2026-08-12', payment_delay_days: 0 });
  expect(await save(edit)).toBe(paper);
  expect(await save(edit)).toBe(paper);
  expect(await get(paper)).toMatchObject({ cause: 'Autre objet', remarks: null, invoiceDate: '2026-08-12', paymentDelayDays: 0, dueDate: null });
});

it('refuses out-of-range remarks, payment delay and a due date before the issue date', async () => {
  const id = await book();
  await expect(save(draft(id, { remarks: 'x'.repeat(501) }))).rejects.toThrow('invalid_event');
  await expect(save(draft(id, { cause: 'x'.repeat(251) }))).rejects.toThrow('invalid_event');
  await expect(save(draft(id, { payment_delay_days: 3651 }))).rejects.toThrow('invalid_event');
  await expect(save(draft(id, { payment_delay_days: -1 }))).rejects.toThrow('invalid_event');
  await expect(save(draft(id, { due_date: '2026-09-09' }))).rejects.toThrow('invalid_date');
  await expect(save(draft(id, { invoice_date: 'not a date' }))).rejects.toThrow();
  await expect(save(draft(id, { remarks: 'x'.repeat(500), payment_delay_days: 3650, due_date: day }))).resolves.toBeTruthy();
  // Nothing outside the agreed keys gets through.
  await expect(save(draft(id, { print_options: { crossed: true } }))).rejects.toThrow('invalid_event');
});

it('issues an LCN in the same save with drawer, drawee and a due date that cannot precede the issue date', async () => {
  const id = await lcnBook();
  const paper = await save(lcnDraft(id, { drawee_name: 'Tiré SA', drawee_address: '12 rue du Port, Casablanca', drawee_branch: 'Agence Maarif' }));
  expect(await get(paper)).toMatchObject({
    drawerName: 'Tireur SARL', dueDate: '2026-10-10', state: 'prepared',
    drawee: { name: 'Tiré SA', address: '12 rue du Port, Casablanca', branch: 'Agence Maarif' },
  });
  await expect(save(draft(id, { drawer_name: 'Tireur SARL' }))).rejects.toThrow('invalid_date');
  await expect(save(lcnDraft(id, { due_date: '2026-09-09' }))).rejects.toThrow('invalid_date');
  await expect(save(lcnDraft(id, { drawee_name: 'x'.repeat(201) }))).rejects.toThrow('invalid_event');
  await expect(save(lcnDraft(id, { drawee_branch: 'x'.repeat(201) }))).rejects.toThrow('invalid_event');
  // A cheque has no drawee.
  await expect(save(draft(await book(), { drawee_name: 'Tiré SA' }))).rejects.toThrow('invalid_event');
});

it('stores each print option, keeps them off by default and keeps each one on its own kind', async () => {
  const cheque = await book();
  const crossed = await get(await save(draft(cheque, { print_crossed: true })));
  expect(crossed.printOptions).toEqual({ crossed: true, payableAtSight: false, acceptanceDate: null, bonPourAval: false });
  const sight = await get(await save(draft(cheque, { print_payable_at_sight: true })));
  expect(sight.printOptions).toEqual({ crossed: false, payableAtSight: true, acceptanceDate: null, bonPourAval: false });
  const both = await save(draft(cheque, { print_crossed: true, print_payable_at_sight: true }));
  expect((await get(both)).printOptions).toMatchObject({ crossed: true, payableAtSight: true });
  // Unticking on edit switches the option off again.
  await save(draft(cheque, { id: both, print_payable_at_sight: false }));
  expect((await get(both)).printOptions).toEqual({ crossed: false, payableAtSight: false, acceptanceDate: null, bonPourAval: false });

  const lcn = await lcnBook();
  const acceptance = await get(await save(lcnDraft(lcn, { print_acceptance_date: '2026-09-12' })));
  expect(acceptance.printOptions).toEqual({ crossed: false, payableAtSight: false, acceptanceDate: '2026-09-12', bonPourAval: false });
  const aval = await get(await save(lcnDraft(lcn, { print_bon_pour_aval: true })));
  expect(aval.printOptions).toEqual({ crossed: false, payableAtSight: false, acceptanceDate: null, bonPourAval: true });
  // The acceptance date sits between the issue date and the due date, both included.
  await expect(save(lcnDraft(lcn, { print_acceptance_date: '2026-09-09' }))).rejects.toThrow('invalid_date');
  await expect(save(lcnDraft(lcn, { print_acceptance_date: '2026-10-11' }))).rejects.toThrow('invalid_date');
  await expect(save(lcnDraft(lcn, { print_acceptance_date: day }))).resolves.toBeTruthy();
  await expect(save(lcnDraft(lcn, { print_acceptance_date: '2026-10-10' }))).resolves.toBeTruthy();
  // « Barré » and « payable à vue » are cheque options; acceptance and aval are LCN options.
  await expect(save(lcnDraft(lcn, { print_crossed: true }))).rejects.toThrow('invalid_event');
  await expect(save(lcnDraft(lcn, { print_payable_at_sight: true }))).rejects.toThrow('invalid_event');
  await expect(save(draft(cheque, { print_acceptance_date: day }))).rejects.toThrow('invalid_event');
  await expect(save(draft(cheque, { print_bon_pour_aval: true }))).rejects.toThrow('invalid_event');
  // The table says the same, whatever the function does.
  await expect(db.asAdmin((q) => q('UPDATE issued_instruments SET print_crossed=true WHERE id=$1', [aval.id]))).rejects.toThrow(/issued_print_options_by_kind/);
  await expect(db.asAdmin((q) => q('UPDATE issued_instruments SET print_bon_pour_aval=true WHERE id=$1', [crossed.id]))).rejects.toThrow(/issued_print_options_by_kind/);
});

it('carries the ticked options and the drawee into the frozen print snapshot, and nothing for a paper that ticked none', async () => {
  const pid = async (kind: 'cheque' | 'lcn', printer: string) => (await db.asAdmin((q) => q<{ id: string }>(`INSERT INTO printer_profiles
    (company_id,kind,bank_scope,printer,layout_id,settings,accounts,scale_ok_at,position_leaf_ok_at)
    SELECT a.company_id,$2,'007',$3,l.id,'{}',jsonb_build_object(a.id::text,encode(sha256(a.rib_enc),'hex')),now(),now()
    FROM bank_accounts a CROSS JOIN instrument_layouts l WHERE a.id=$1 AND l.kind=$2 AND l.company_id IS NULL RETURNING id`,
  [account, kind, printer])))[0]!.id;
  const snapshot = async (paper: string) => (await db.asAdmin((q) => q<{ paper: Record<string, unknown> }>(
    "SELECT snapshot->'paper' AS paper FROM print_jobs WHERE issued_instrument_id=$1 AND result='pending'", [paper])))[0]!.paper;
  const begin = (profile: string, paper: string, number: string) =>
    withPin('SELECT app.instrument_live_begin($1,$2,$3,NULL,NULL) AS id', [paper, profile, number]);

  const chequeProfile = await pid('cheque', 'Essai cheque');
  const cheque = await book({ first_number: '0000300', last_number: '0000303' });
  const plain = await save(draft(cheque));
  await begin(chequeProfile, plain, '0000300');
  expect(await snapshot(plain)).not.toHaveProperty('options');
  expect(await snapshot(plain)).not.toHaveProperty('draweeName');
  const ticked = await save(draft(cheque, { print_crossed: true, print_payable_at_sight: true }));
  await begin(chequeProfile, ticked, '0000301');
  expect(await snapshot(ticked)).toMatchObject({ options: { crossed: true, payableAtSight: true, acceptanceDate: null, bonPourAval: false } });

  const lcnProfile = await pid('lcn', 'Essai LCN');
  const lcn = await lcnBook({ first_number: '0300', last_number: '0303' });
  const full = await save(lcnDraft(lcn, { drawee_name: 'Tiré SA', drawee_branch: 'Agence Maarif', print_acceptance_date: '2026-09-15', print_bon_pour_aval: true }));
  await begin(lcnProfile, full, '0300');
  const frozen = await snapshot(full);
  expect(frozen).toMatchObject({ draweeName: 'Tiré SA', draweeBranch: 'Agence Maarif', drawerName: 'Tireur SARL', dueDate: '2026-10-10',
    options: { crossed: false, payableAtSight: false, acceptanceDate: '2026-09-15', bonPourAval: true } });
  expect(frozen).not.toHaveProperty('draweeAddress');
});

it('links a duplicate only to a spoiled, lost or cancelled leaf of the same company, account and kind, once', async () => {
  const id = await book({ first_number: '0000400', last_number: '0000406' });
  const [l0, l1, l2, l3] = await leaves(id);
  expect(await candidates(id)).toEqual([]);
  await spoil(l1!.id);
  await spoil(l2!.id, 'lost');
  expect((await candidates(id)).map((c) => [c.number, c.state, c.payeeName])).toEqual([['0000401', 'spoiled', null], ['0000402', 'lost', null]]);

  const first = await save(draft(id, { duplicate_of_leaf_id: l1!.id }));
  const created = await get(first);
  expect(created).toMatchObject({ duplicateOfLeafId: l1!.id, duplicateOfLeafNumber: '0000401', state: 'prepared' });
  expect(created.leafId).not.toBe(l1!.id);
  expect((await candidates(id)).map((c) => c.number)).toEqual(['0000402']);
  // One live paper per replaced leaf, also for the second writer.
  await expect(save(draft(id, { duplicate_of_leaf_id: l1!.id }))).rejects.toThrow('invalid_event');
  // The paper that already replaces it can be saved again, and the lost leaf is a valid target.
  await expect(save(draft(id, { id: first, duplicate_of_leaf_id: l1!.id, cause: 'Remplace le 0000401' }))).resolves.toBe(first);
  await expect(save(draft(id, { id: first, duplicate_of_leaf_id: l2!.id }))).resolves.toBe(first);
  expect((await get(first)).duplicateOfLeafNumber).toBe('0000402');
  expect((await candidates(id)).map((c) => c.number)).toEqual(['0000401']);
  // Cancelling the replacement releases the leaf for the next one.
  await query(a.as('achats'), "SELECT app.issued_cancel($1,'Papier annulé')", [first]);
  expect((await candidates(id)).map((c) => c.number)).toEqual(['0000401', '0000402']);
  await expect(save(draft(id, { duplicate_of_leaf_id: l1!.id }))).resolves.toBeTruthy();

  // A free leaf and a leaf held by a live prepared paper are not spoiled, lost or cancelled.
  await expect(save(draft(id, { duplicate_of_leaf_id: l3!.id }))).rejects.toThrow('invalid_transition');
  const held = await save(draft(id));
  const heldLeaf = (await get(held)).leafId!;
  await expect(save(draft(id, { duplicate_of_leaf_id: heldLeaf }))).rejects.toThrow('invalid_transition');
  await expect(save(draft(id, { id: held, duplicate_of_leaf_id: heldLeaf }))).rejects.toThrow('invalid_event');
  expect(l0!.state).toBe('free');
});

it('accepts a leaf whose paper was cancelled after it was given, and shows it as cancelled', async () => {
  const id = await book({ first_number: '0000500', last_number: '0000504' });
  const given = await save(draft(id));
  const leaf = (await get(given)).leafId!;
  await db.asAdmin(async (q) => {
    await q('ALTER TABLE public.issued_instruments DISABLE TRIGGER USER');
    await q('ALTER TABLE public.instrument_leaves DISABLE TRIGGER USER');
    try {
      await q(`UPDATE public.issued_instruments SET state='given',handwritten=true,given_at=now(),given_by=prepared_by,given_to='Bénéficiaire',
        outcome='cancelled',outcome_on=$2 WHERE id=$1`, [given, day]);
      await q("UPDATE public.instrument_leaves SET state='used' WHERE id=$1", [leaf]);
    } finally {
      await q('ALTER TABLE public.issued_instruments ENABLE TRIGGER USER');
      await q('ALTER TABLE public.instrument_leaves ENABLE TRIGGER USER');
    }
  });
  // Candidates span every book of the same account and kind; look only at this book.
  expect((await candidates(id)).filter((c) => c.bookId === id)).toEqual([{ leafId: leaf, bookId: id, number: '0000500', state: 'cancelled', payeeName: 'Essai papier', amountCentimes: 100 }]);
  const replacement = await save(draft(id, { duplicate_of_leaf_id: leaf }));
  expect((await get(replacement)).duplicateOfLeafNumber).toBe('0000500');
  // A given paper that is only given (not cancelled) cannot be replaced.
  const live = await save(draft(id));
  const liveLeaf = (await get(live)).leafId!;
  await db.asAdmin(async (q) => {
    await q('ALTER TABLE public.issued_instruments DISABLE TRIGGER USER');
    await q('ALTER TABLE public.instrument_leaves DISABLE TRIGGER USER');
    try {
      await q("UPDATE public.issued_instruments SET state='given',handwritten=true,given_at=now(),given_by=prepared_by,given_to='X' WHERE id=$1", [live]);
      await q("UPDATE public.instrument_leaves SET state='used' WHERE id=$1", [liveLeaf]);
    } finally {
      await q('ALTER TABLE public.issued_instruments ENABLE TRIGGER USER');
      await q('ALTER TABLE public.instrument_leaves ENABLE TRIGGER USER');
    }
  });
  await expect(save(draft(id, { duplicate_of_leaf_id: liveLeaf }))).rejects.toThrow('invalid_transition');
});

it('never links across companies, kinds or bank accounts', async () => {
  // Another company's spoiled leaf is invisible: not_found, as for any foreign id.
  const foreignBook = await book({ bank_account_id: otherAccount, first_number: '0000600', last_number: '0000602' }, b.as('achats'));
  const [foreignLeaf] = await leaves(foreignBook).catch(async () => (await db.asAdmin((q) => q<Leaf>(
    'SELECT id,number,state FROM instrument_leaves WHERE book_id=$1 ORDER BY number', [foreignBook]))));
  await db.asAdmin((q) => q("UPDATE instrument_leaves SET state='spoiled',spoiled_reason='Essai',spoiled_by=$2,spoiled_at=now() WHERE id=$1",
    [foreignLeaf!.id, b.co.userIds.achats]));
  const mine = await book({ first_number: '0000610', last_number: '0000612' });
  await expect(save(draft(mine, { duplicate_of_leaf_id: foreignLeaf!.id }))).rejects.toThrow('not_found');
  await expect(save(draft(mine, { duplicate_of_leaf_id: randomUUID() }))).rejects.toThrow('not_found');
  // The other company sees none of mine either.
  expect(await candidates(foreignBook, b.as('achats'))).toEqual([{ leafId: foreignLeaf!.id, bookId: foreignBook, number: '0000600', state: 'spoiled', payeeName: null, amountCentimes: null }]);
  await expect(candidates(foreignBook)).rejects.toThrow('not_found');

  // An LCN leaf cannot be the origin of a cheque, nor the reverse.
  const lcn = await lcnBook({ first_number: '0600', last_number: '0602' });
  const lcnLeaf = (await leaves(lcn))[0]!;
  await spoil(lcnLeaf.id);
  await expect(save(draft(mine, { duplicate_of_leaf_id: lcnLeaf.id }))).rejects.toThrow('invalid_event');
  const chequeLeaf = (await leaves(mine))[0]!;
  await spoil(chequeLeaf.id);
  await expect(save(lcnDraft(lcn, { duplicate_of_leaf_id: chequeLeaf.id }))).rejects.toThrow('invalid_event');
  await expect(save(lcnDraft(lcn, { duplicate_of_leaf_id: lcnLeaf.id }))).resolves.toBeTruthy();

  // Another bank account of the same company is another cheque book series: no link either.
  const second = await book({ bank_account_id: secondAccount, first_number: '0000700', last_number: '0000702' });
  await expect(save(draft(second, { duplicate_of_leaf_id: chequeLeaf.id }))).rejects.toThrow('invalid_event');
  expect((await candidates(second)).map((c) => c.number)).toEqual([]);
  expect((await candidates(mine)).map((c) => c.leafId)).toContain(chequeLeaf.id);
});

it('keeps the new fields behind the same rights, in the audit trail and out of reach of a direct write', async () => {
  const id = await book();
  await expect(save(draft(id, { remarks: 'x' }), a.as('comptable_lecture'))).rejects.toThrow('forbidden_role');
  await expect(candidates(id, a.as('comptable_lecture'))).rejects.toThrow('forbidden_role');
  const paper = await save(draft(id, { remarks: 'Trace', print_crossed: true }));
  const audit = await db.asAdmin((q) => q<{ new_row: Record<string, unknown> }>(
    "SELECT new_row FROM audit_log WHERE table_name='issued_instruments' AND row_id=$1 ORDER BY id DESC LIMIT 1", [paper]));
  expect(audit[0]!.new_row).toMatchObject({ remarks: 'Trace', print_crossed: true });
  // The table stays closed to app_user (reads and writes go through the functions); another company gets not_found.
  await expect(db.asUser(b.as('owner'), (q) => q('SELECT id FROM issued_instruments WHERE id=$1', [paper]))).rejects.toThrow(/permission denied/);
  await expect(db.asUser(a.as('achats'), (q) => q('UPDATE issued_instruments SET remarks=$2 WHERE id=$1', [paper, 'direct']))).rejects.toThrow(/permission denied/);
  await expect(query(b.as('achats'), 'SELECT app.issued_get($1)', [paper])).rejects.toThrow('not_found');
});

async function withoutTriggers(run: (q: (sql: string, args?: unknown[]) => Promise<unknown[]>) => Promise<void>) {
  await db.asAdmin(async (q) => {
    await q('ALTER TABLE public.issued_instruments DISABLE TRIGGER USER');
    await q('ALTER TABLE public.instrument_leaves DISABLE TRIGGER USER');
    try { await run((sql, args) => q(sql, args)); } finally {
      await q('ALTER TABLE public.issued_instruments ENABLE TRIGGER USER');
      await q('ALTER TABLE public.instrument_leaves ENABLE TRIGGER USER');
    }
  });
}

it('refuses a spoiled leaf whose paper was reprinted on a new leaf, in the save and in the candidates', async () => {
  const id = await book({ first_number: '0000800', last_number: '0000806' });
  const [l1, l2] = await leaves(id);
  const x = await save(draft(id)); // X on 0000800
  expect((await get(x)).leafId).toBe(l1!.id);
  // X was printed on 0000800, which was spoiled, and X was reprinted on 0000801: the old leaf keeps pointing at X.
  await withoutTriggers(async (q) => {
    await q("UPDATE public.instrument_leaves SET state='spoiled',spoiled_reason='Bourrage',spoiled_by=$2,spoiled_at=now() WHERE id=$1", [l1!.id, a.co.userIds.achats]);
    await q("UPDATE public.instrument_leaves SET state='reserved',issued_instrument_id=$2 WHERE id=$1", [l2!.id, x]);
    await q('UPDATE public.issued_instruments SET leaf_id=$2 WHERE id=$1', [x, l2!.id]);
  });
  expect((await get(x)).leafId).toBe(l2!.id);
  expect((await candidates(id)).map((c) => c.number)).not.toContain('0000800');
  await expect(save(draft(id, { duplicate_of_leaf_id: l1!.id }))).rejects.toThrow('invalid_transition');
  // Once X itself is cancelled, its old leaf can be replaced.
  await query(a.as('achats'), "SELECT app.issued_cancel($1,'Annulé')", [x]);
  expect((await candidates(id)).map((c) => c.number)).toContain('0000800');
  await expect(save(draft(id, { duplicate_of_leaf_id: l1!.id }))).resolves.toBeTruthy();
});

it('applies the payroll wall through the leaf\'s own paper link, even when the paper no longer sits on the leaf', async () => {
  const id = await book({ first_number: '0000900', last_number: '0000906' });
  const salary = await value<string>(a.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [JSON.stringify(draft(id, { non_supplier_category: 'salaires', payee_name: 'Employé Confidentiel' }))]);
  const leaf = (await value<Paper>(a.as('owner'), 'SELECT app.issued_get($1) AS v', [salary])).leafId!;
  await withoutTriggers(async (q) => {
    await q("UPDATE public.issued_instruments SET state='cancelled',cancelled_by=prepared_by,cancelled_at=now(),cancel_reason='Essai',leaf_id=NULL WHERE id=$1", [salary]);
    await q("UPDATE public.instrument_leaves SET state='spoiled',spoiled_reason='Essai',spoiled_by=$2,spoiled_at=now() WHERE id=$1", [leaf, a.co.userIds.achats]);
  });
  // The paper is only reachable through leaf.issued_instrument_id now. Achats may not replace it nor see it.
  await expect(save(draft(id, { duplicate_of_leaf_id: leaf }))).rejects.toThrow('forbidden_role');
  expect((await candidates(id)).map((c) => c.leafId)).not.toContain(leaf);
  // The owner may.
  expect((await candidates(id, a.as('owner'))).map((c) => [c.leafId, c.state, c.payeeName])).toContainEqual([leaf, 'spoiled', 'Employé Confidentiel']);
  await expect(save(draft(id, { duplicate_of_leaf_id: leaf }), a.as('owner'))).resolves.toBeTruthy();
});
