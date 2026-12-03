// Golden chain 2: PROCURE TO PAY + CHEQUE LOCKS (cross-module, real API + real test database).
// PO -> goods receipt into store A with batch/expiry -> supplier bill -> printed cheque (FR + AR words,
// bill reserved) -> direct payment and second cheque hard-blocked -> handover -> ledger + VAT deductions.
// Then WIRING_AUDIT P0-2: a handed-over cheque cancelled through the generic supplier_payments.set_status
// op and through a bank-match bounce, then the bill paid again.
// Then WIRING_AUDIT P1-18: a handed-over cheque's bill allocation released by hand (refused, 1174).
// Then WIRING_AUDIT P1-1: lot LOT-A1 received again with another expiry (refused, 1240).
// Fictitious data only. Helpers are local on purpose (chains are written in parallel).
import { createHash, randomUUID } from 'node:crypto';
import { DEFAULT_PRINT_PROFILE } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, ledgerOn, type TestDb } from '../../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import { parseVerifyLegalParameterArgs, verifyLegalParameter } from '../../src/cli/set-legal-parameter.js';
import type { DbPool } from '../../src/db.js';
import type { Session, SessionResolver } from '../../src/executor.js';
import { buildServer } from '../../src/server.js';
import { bearer, poolFor, testConfig } from '../helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let today = '';

// ---------- sessions: every token also has a real auth.sessions row (the cheque module rechecks the PIN in SQL)
const sessionHash = (name: string) => createHash('sha256').update('chain02-' + name).digest('hex');
const ROLES_USED: Role[] = ['owner', 'achats', 'magasin', 'finance'];
const sessionMap = new Map<string, Session>();
const sessions: SessionResolver = async (_conn, token) => sessionMap.get(token) ?? null;

// ---------- op helpers
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const printRoute = (path: string, payload: object = {}, token = 'owner') =>
  app.inject({ method: 'POST', url: '/v1/instrument-print/' + path, payload, headers: { ...bearer(token), 'accept-language': 'fr' } });
async function printJson<T>(path: string, payload: object = {}, token = 'owner'): Promise<T> {
  const res = await printRoute(path, payload, token);
  if (res.statusCode !== 200) throw new Error(`${path} -> ${res.statusCode} ${res.body}`);
  return res.json() as T;
}

// ---------- database probes
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
const co = () => L.co.companyId;

async function lastSeq(): Promise<number> {
  const [r] = await admin<{ s: string }>('SELECT coalesce(max(seq),0)::text AS s FROM ledger_entries WHERE company_id=$1', [co()]);
  return Number(r!.s);
}
interface PostedLine { seq: number; source: string; event: string; code: string; debit: number; credit: number }
async function postedSince(seq: number): Promise<PostedLine[]> {
  const rows = await admin<{ seq: string; source: string; event: string; code: string; d: string; c: string }>(
    `SELECT e.seq::text AS seq, e.source_type AS source, e.source_event AS event, a.code,
            l.debit_centimes::text AS d, l.credit_centimes::text AS c
       FROM ledger_entries e JOIN ledger_lines l ON (l.company_id,l.entry_id)=(e.company_id,e.id)
       JOIN ledger_accounts a ON (a.company_id,a.id)=(l.company_id,l.account_id)
      WHERE e.company_id=$1 AND e.seq>$2 ORDER BY e.seq, l.line_no`, [co(), seq]);
  return rows.map((r) => ({ seq: Number(r.seq), source: r.source, event: r.event, code: r.code, debit: Number(r.d), credit: Number(r.c) }));
}
/** Net (debit - credit) per account code over the given lines; zero nets dropped. */
function netByAccount(lines: PostedLine[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines) out[l.code] = (out[l.code] ?? 0) + l.debit - l.credit;
  for (const k of Object.keys(out)) if (out[k] === 0) delete out[k];
  return out;
}
/** Every entry posted since `seq` balances; the company's cumulative trial balance is 0; the ledger checks are clean. */
async function assertLedgerBalanced(seq: number): Promise<PostedLine[]> {
  const lines = await postedSince(seq);
  const perEntry = new Map<number, number>();
  for (const l of lines) perEntry.set(l.seq, (perEntry.get(l.seq) ?? 0) + l.debit - l.credit);
  for (const [s, diff] of perEntry) expect(diff, `entry seq ${s} unbalanced`).toBe(0);
  const [tb] = await admin<{ d: string; c: string }>(
    `SELECT coalesce(sum(debit_centimes),0)::text AS d, coalesce(sum(credit_centimes),0)::text AS c FROM ledger_lines WHERE company_id=$1`, [co()]);
  expect(Number(tb!.d) - Number(tb!.c), 'cumulative trial balance').toBe(0);
  const checks = await t.asUser(L.as('owner'), (q) =>
    q<{ code: string; diff_centimes: string }>('SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE blocking'));
  expect(checks.length).toBeGreaterThan(0);
  expect(checks.filter((r) => Number(r.diff_centimes) !== 0), 'ledger_checks blocking rows').toEqual([]);
  return lines;
}
async function stockAt(itemId: string, locationId: string, batchId: string | null) {
  const [r] = await admin<{ q: string }>(
    'SELECT coalesce(sum(qty_base),0)::text AS q FROM stock_levels WHERE item_id=$1 AND location_id=$2 AND batch_id IS NOT DISTINCT FROM $3::uuid',
    [itemId, locationId, batchId]);
  return r!.q;
}
async function registerDocFile(): Promise<string> {
  const fileId = randomUUID();
  await admin(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1,$2,'document','application/pdf',128,$3,$4)`,
    [fileId, co(), randomUUID().replace(/-/g, '').padEnd(64, '0'), L.co.userIds.achats]);
  return fileId;
}
async function paperRow(id: string) {
  const [r] = await admin<{ state: string; outcome: string | null; payment_id: string | null; words_lang: string; words_text: string | null }>(
    'SELECT state, outcome, payment_id::text, words_lang, words_text FROM issued_instruments WHERE id=$1', [id]);
  return r!;
}
async function paymentRow(id: string) {
  const [r] = await admin<{ status: string; method: string; amount: string }>(
    'SELECT status::text, method::text, amount_centimes::text AS amount FROM payments WHERE id=$1', [id]);
  return r!;
}

// ---------- shared chain state
let storeA = '';
let bankId = '';
let bookId = '';
let profileId = '';
let lotItem = '';
let poId = '';
let receiptId = '';
let batchId = '';
let billId = '';
let chequeA = '';
let chequeANumber = '';
const BILL_HT = 150000; // 10 x 150 DH HT
const BILL_VAT = 30000; // 20 %
const BILL_TTC = 180000;

async function deductions() {
  return data<{ status: string; htCentimes: string | number; vatCentimes: string | number; ttcCentimes: string | number; paymentMode: string | null; paymentDate: string | null; invoiceNo: string | null; vatRateBp: number; supplierName: string | null; kind: string }[]>(
    'ledger.vat_deductions', 'owner', { year: Number(today.slice(0, 4)), period: Number(today.slice(5, 7)), kind: 'monthly' });
}
async function calibrate(id: string) {
  for (const mode of ['scale', 'position'] as const) {
    const job = await printJson<{ id: string }>('specimen', { profileId: id, lang: 'fr', mode });
    expect((await printRoute(job.id + '/pdf')).statusCode).toBe(200);
    await printJson(job.id + '/confirm', { checkedAgainstRealLeaf: mode === 'position' });
  }
}
/** Live print of one prepared paper -> answer ok -> state printed. Returns the leaf number and the job snapshot words. */
async function printLive(paperId: string): Promise<{ number: string; words: string }> {
  const [leaf] = await admin<{ number: string }>(
    `SELECT l.number FROM issued_instruments i JOIN instrument_leaves l ON (l.company_id,l.id)=(i.company_id,i.leaf_id) WHERE i.id=$1`, [paperId]);
  const number = leaf!.number;
  const pdf = await printRoute('live', { profileId, papers: [{ paperId, number }] });
  expect(pdf.statusCode, pdf.rawPayload.subarray(0, 120).toString()).toBe(200);
  expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  const history = await printJson<{ jobId: string; state: string }[]>('history', { id: paperId });
  const job = history[history.length - 1]!;
  await printJson('answer', { jobId: job.jobId, answer: 'ok', receivedHash: createHash('sha256').update(pdf.rawPayload).digest('hex') });
  const [snap] = await admin<{ words: string }>(`SELECT snapshot#>>'{paper,words}' AS words FROM print_jobs WHERE id=$1`, [job.jobId]);
  return { number, words: snap!.words };
}
async function prepareCheque(bill: string, amount: number, lang: 'fr' | 'ar') {
  return op('issued.save', 'owner', {
    clientEventId: randomUUID(), bookId, supplierId: L.p.supplier, amountCentimes: amount, wordsLang: lang,
    place: 'Casablanca', issueDate: today, allocations: [{ documentId: bill, amountCentimes: amount }],
  });
}
async function giveCheque(paperId: string, number: string) {
  return printJson<{ id: string }>('give', { clientEventId: randomUUID(), paperId, number, givenTo: 'Coursier fournisseur (fictif)' });
}
/** A direct supplier bill (no PO) for the P0-2 probes. */
async function directBill(ref: string, ttc: number, vat: number): Promise<string> {
  const { id } = await data<{ id: string }>('bills.propose', 'achats', {
    clientEventId: randomUUID(), fileId: await registerDocFile(), kind: 'invoice',
    header: { supplierId: L.p.supplier, supplierRef: ref, invoiceDate: today, dueDate: null, totalCentimes: ttc, vatCentimes: vat, correctsId: null },
    lines: [{ description: 'Prestation essai P0-2', lineTotalCentimes: ttc, vatCentimes: vat, vatRateBp: 2000 }],
  });
  await data('bills.confirm', 'achats', { clientEventId: randomUUID(), billId: id });
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Négoce Chaîne Deux (test SARL)', { live: true });
  await t.asUser(L.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  today = (await admin<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d;
  await ledgerOn(t, co(), `${today.slice(0, 4)}-01-01`);
  for (const role of ROLES_USED) {
    await admin(`INSERT INTO auth.sessions (token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
      VALUES ($1,$2,$3,$4,now()+interval '2 hours',now())`, [sessionHash(role), co(), L.co.userIds[role], L.co.deviceId]);
    sessionMap.set(role, {
      companyId: co(), userId: L.co.userIds[role], deviceId: L.co.deviceId, isShop: false,
      pinVerifiedAt: new Date(), customerSessionHash: sessionHash(role),
    } as Session);
  }
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesMasterKey: { id: 'chain02', key: Buffer.alloc(32, 7) } }), sessions });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('chain 02: procure to pay + cheque locks', () => {
  it('step 0: setup - store A, batch-tracked item, bank account (RIB), cheque book, calibrated print profile', async () => {
    storeA = (await data<{ id: string }>('locations.save', 'owner', { kind: 'warehouse', name: 'Magasin A' })).id;
    // The relevé des déductions needs the supplier's IF (fictitious) next to the seeded ICE.
    await data('suppliers.update', 'owner', { supplierId: L.p.supplier, fields: { taxId: '40123456' } });
    lotItem = (await data<{ id: string }>('items.save', 'owner', {
      name: 'Résine époxy lot (fictif)', baseUnitId: L.cat.piece, tracksBatches: true, salePriceCentimes: 25000, saleVatRateBp: 2000,
    })).id;
    bankId = (await data<{ id: string }>('bank_accounts.add', 'owner', {
      clientEventId: randomUUID(), label: 'Compte courant essai', bankName: 'Banque Essai Atlas', rib: '007000000000000000006789',
    })).id;
    bookId = (await data<{ id: string }>('instrument_books.create', 'owner', {
      clientEventId: randomUUID(), kind: 'cheque', bankAccountId: bankId, firstNumber: '0000100', lastNumber: '0000119',
    })).id;
    profileId = (await printJson<{ id: string }>('profile/save', { bookId, printer: 'Imprimante essai', settings: { ...DEFAULT_PRINT_PROFILE, sheet: 'exact' } })).id;
    await calibrate(profileId);
    const [book] = await admin<{ status: string; free: string }>(
      `SELECT b.status, (SELECT count(*) FROM instrument_leaves l WHERE l.book_id=b.id AND l.state='free')::text AS free FROM instrument_books b WHERE b.id=$1`, [bookId]);
    expect(book).toEqual({ status: 'active', free: '20' });
    expect(await postedSince(0)).toEqual([]);
  });

  it('step 1: purchase order created and sent (no ledger posting)', async () => {
    const seq = await lastSeq();
    poId = (await data<{ id: string }>('purchase_orders.create', 'achats', {
      clientEventId: randomUUID(), supplierId: L.p.supplier,
      lines: [{ itemId: lotItem, unitId: L.cat.piece, qty: 10, unitPriceCentimes: 15000, vatRateBp: 2000 }],
    })).id;
    await data('purchase_orders.send', 'achats', { clientEventId: randomUUID(), purchaseOrderId: poId });
    expect(await data('purchase_orders.get', 'achats', { purchaseOrderId: poId })).toMatchObject({
      status: 'sent', receiptStatus: 'nothing', billingStatus: 'nothing_to_bill',
    });
    const [po] = await admin<{ number: number | null }>('SELECT number FROM purchase_orders WHERE id=$1', [poId]);
    expect(po!.number).toBe(1);
    expect(await assertLedgerBalanced(seq)).toEqual([]);
  });

  it('step 2: goods receipt into store A with batch LOT-A1 / expiry 2027-06-30', async () => {
    const seq = await lastSeq();
    const poLineId = (await data<{ poLineId: string }[]>('purchase_orders.remaining', 'achats', { purchaseOrderId: poId }))[0]!.poLineId;
    receiptId = (await data<{ id: string }>('receipts.draft', 'magasin', {
      clientEventId: randomUUID(), supplierId: L.p.supplier, purchaseOrderId: poId,
      lines: [{ itemId: lotItem, unitId: L.cat.piece, qty: 10, batchNumber: 'LOT-A1', expiryDate: '2027-06-30', poLineId }],
    })).id;
    await data('receipts.update', 'achats', { clientEventId: randomUUID(), receiptId, header: { locationId: storeA } });
    await data('receipts.post', 'achats', { clientEventId: randomUUID(), receiptId });

    const [rc] = await admin<{ status: string; number: number; location: string }>(
      'SELECT status::text, number, location_id::text AS location FROM receipts WHERE id=$1', [receiptId]);
    expect(rc).toEqual({ status: 'posted', number: 1, location: storeA });
    const [b] = await admin<{ id: string; expiry: string }>(
      `SELECT id::text, expiry_date::text AS expiry FROM batches WHERE company_id=$1 AND item_id=$2 AND batch_number='LOT-A1'`, [co(), lotItem]);
    expect(b!.expiry).toBe('2027-06-30');
    batchId = b!.id;
    expect(await stockAt(lotItem, storeA, batchId)).toBe('10.000');
    expect(Number(await stockAt(lotItem, L.cat.warehouse, null))).toBe(0);
    expect(Number(await stockAt(lotItem, L.cat.warehouse, batchId))).toBe(0);
    expect(await data('purchase_orders.get', 'achats', { purchaseOrderId: poId })).toMatchObject({ receiptStatus: 'full', billingStatus: 'to_bill' });

    const lines = await assertLedgerBalanced(seq);
    // Mosaid keeps stock on the periodic method: a receipt posts nothing; the bill books the purchase (6111).
    expect(lines).toEqual([]);
  });

  it('step 3: supplier bill from the PO, confirmed', async () => {
    const seq = await lastSeq();
    billId = (await data<{ id: string }>('bills.propose', 'achats', {
      clientEventId: randomUUID(), purchaseOrderId: poId, fileId: await registerDocFile(), kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: 'FAC-CH02-001', invoiceDate: today, dueDate: null, totalCentimes: null, vatCentimes: null, correctsId: null },
      lines: [],
    })).id;
    await data('bills.confirm', 'achats', { clientEventId: randomUUID(), billId });
    expect(await data('bills.get', 'finance', { billId })).toMatchObject({
      status: 'confirmed', totalCentimes: BILL_TTC, openCentimes: BILL_TTC, paymentState: 'not_paid',
    });
    expect(await data('purchase_orders.get', 'achats', { purchaseOrderId: poId })).toMatchObject({ billingStatus: 'fully_billed' });
    const lines = await assertLedgerBalanced(seq);
    expect(lines.every((l) => l.source === 'supplier_invoice' && l.event === 'confirm')).toBe(true);
    expect(netByAccount(lines)).toEqual({ '6111': BILL_HT, '34552': BILL_VAT, '4411': -BILL_TTC });
  });

  it('step 4: cheque prepared in Arabic (needs the cheque_words_ar_confirmed sign-off), printed live; FR + AR words; bill reserved', async () => {
    const seq = await lastSeq();
    // Arabic refused until the legal parameter is signed (fictitious signature, test DB only).
    expect(await prepareCheque(billId, BILL_TTC, 'ar')).toMatchObject({ status: 400, body: { code: 'arabic_words_unconfirmed' } });
    expect((await printJson<{ arabicWordsConfirmed: boolean }>('issue-place')).arabicWordsConfirmed).toBe(false);
    const args = parseVerifyLegalParameterArgs(['--code', 'cheque_words_ar_confirmed', '--valid-from', '2026-12-01',
      '--verified-by', 'Signataire fictif chaîne 2', '--verified-at', '2026-12-01T09:00:00Z', '--verified-doc', 'test:chain-02']);
    await verifyLegalParameter(t.db, args); // runs app.admin_verify_legal_parameter as the migration login
    expect((await printJson<{ arabicWordsConfirmed: boolean }>('issue-place')).arabicWordsConfirmed).toBe(true);

    const saved = await prepareCheque(billId, BILL_TTC, 'ar');
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    chequeA = (saved.body.data as { id: string }).id;
    expect(await paperRow(chequeA)).toMatchObject({ state: 'prepared', payment_id: null, words_lang: 'ar' });

    // Reserved: the bill stays open in the books but its gross is held by the paper.
    expect(await data('issued.document_reserved', 'finance', { documentId: billId })).toEqual({ reservedCentimes: BILL_TTC });
    expect(await data('bills.get', 'finance', { billId })).toMatchObject({ openCentimes: BILL_TTC, paymentState: 'not_paid' });

    const printed = await printLive(chequeA);
    chequeANumber = printed.number;
    expect(chequeANumber).toBe('0000100');
    const [w] = await admin<{ ar: string; fr: string }>(
      `SELECT app.cheque_amount_in_words($1,'ar') AS ar, app.cheque_amount_in_words($1,'fr') AS fr`, [BILL_TTC]);
    expect(printed.words).toBe(w!.ar);
    expect(w!.ar).toMatch(/[؀-ۿ]/);
    expect(w!.fr.toLowerCase()).toContain('mille huit cents dirhams');
    const row = await paperRow(chequeA);
    expect(row).toMatchObject({ state: 'printed', payment_id: null, words_text: w!.ar });
    expect(await data('issued.document_reserved', 'finance', { documentId: billId })).toEqual({ reservedCentimes: BILL_TTC });
    // Printing posts nothing.
    expect(await assertLedgerBalanced(seq)).toEqual([]);
  });

  it('step 5: the reserved bill cannot be paid by a direct supplier payment nor by a second cheque', async () => {
    const seq = await lastSeq();
    const direct = await op('supplier_payments.record', 'finance', {
      clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'transfer', amountCentimes: BILL_TTC, paidOn: today,
      allocations: [{ documentId: billId, amountCentimes: BILL_TTC }],
    });
    expect(direct.body.code).toBe('over_allocated');
    expect(direct.status).not.toBe(200);
    const partial = await op('supplier_payments.record', 'finance', {
      clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'transfer', amountCentimes: 1000, paidOn: today,
      allocations: [{ documentId: billId, amountCentimes: 1000 }],
    });
    expect(partial.body.code).toBe('over_allocated');
    const second = await prepareCheque(billId, BILL_TTC, 'fr');
    expect(second.body.code).toBe('over_allocated');
    expect(second.status).not.toBe(200);
    const [n] = await admin<{ papers: string; payments: string }>(
      `SELECT (SELECT count(*) FROM issued_instruments WHERE company_id=$1)::text AS papers,
              (SELECT count(*) FROM payments WHERE company_id=$1)::text AS payments`, [co()]);
    expect(n).toEqual({ papers: '1', payments: '0' });
    expect(await data('bills.get', 'finance', { billId })).toMatchObject({ openCentimes: BILL_TTC, paymentState: 'not_paid' });
    expect(await assertLedgerBalanced(seq)).toEqual([]);
  });

  it('step 6: cheque handed over -> supplier payment recorded, bill paid; ledger 4411 / cheques issued; VAT deductions list', async () => {
    const seq = await lastSeq();
    expect(await giveCheque(chequeA, chequeANumber)).toEqual({ id: chequeA });
    const row = await paperRow(chequeA);
    expect(row).toMatchObject({ state: 'given', outcome: null });
    expect(row.payment_id).toBeTruthy();
    expect(await paymentRow(row.payment_id!)).toEqual({ status: 'recorded', method: 'cheque', amount: String(BILL_TTC) });
    // A handed-over cheque settles the bill but stays "in payment" until it is cashed.
    expect(await data('bills.get', 'finance', { billId })).toMatchObject({ openCentimes: 0, paymentState: 'in_payment' });
    expect(await data('issued.document_reserved', 'finance', { documentId: billId })).toEqual({ reservedCentimes: 0 });
    const [leaf] = await admin<{ state: string }>(`SELECT state FROM instrument_leaves WHERE book_id=$1 AND number=$2`, [bookId, chequeANumber]);
    expect(leaf!.state).toBe('used');

    const lines = await assertLedgerBalanced(seq);
    // SPEC GAP: per-bank 5141x sub-accounts are in open PR #250, not main; main posts on the
    // generic cheques-issued account (rule key cheques_issued -> 51419) and later the bank 5141.
    expect(netByAccount(lines)).toEqual({ '4411': BILL_TTC, '51419': -BILL_TTC });

    // Supplier account 4411 for this supplier is settled (bill credit = cheque debit).
    const [sup] = await admin<{ net: string }>(
      `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes),0)::text AS net FROM ledger_lines l
         JOIN ledger_accounts a ON (a.company_id,a.id)=(l.company_id,l.account_id)
        WHERE l.company_id=$1 AND a.code='4411' AND l.supplier_id=$2`, [co(), L.p.supplier]);
    expect(sup!.net).toBe('0');

    const ded6 = await deductions();
    expect(await data('issued.get', 'owner', { id: chequeA })).toMatchObject({ state: 'given', outcome: null, paymentId: row.payment_id, leafNumber: chequeANumber });
  });

  it('step 7: supplier cashes the cheque (cheque module outcome) -> payment cleared, bill paid; ledger cheques issued -> bank', async () => {
    const seq = await lastSeq();
    expect(await printJson<{ id: string }>('outcome', { clientEventId: randomUUID(), paperId: chequeA, outcome: 'cashed', on: today })).toEqual({ id: chequeA });
    const row = await paperRow(chequeA);
    expect(row).toMatchObject({ state: 'given' });
    expect(await data('issued.get', 'owner', { id: chequeA })).toMatchObject({ state: 'given', outcome: 'cashed', outcomeOn: today });
    expect((await paymentRow(row.payment_id!)).status).toBe('cleared');
    expect(await data('bills.get', 'finance', { billId })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    const lines = await assertLedgerBalanced(seq);
    // SPEC GAP: generic bank account 5141 (per-bank 5141x sub-accounts are PR #250, not main).
    expect(netByAccount(lines)).toEqual({ '51419': BILL_TTC, '5141': -BILL_TTC });
    // Cumulative position of the chain so far: stock bought on 6111, VAT 34552, supplier settled, bank paid out.
    const all = netByAccount(await postedSince(0));
    expect(all).toEqual({ '6111': BILL_HT, '34552': BILL_VAT, '5141': -BILL_TTC });

    // VAT deductions list (relevé des déductions) for the month of payment.
    const ded = await deductions();
    const mine = ded.filter((d) => d.invoiceNo === 'FAC-CH02-001');
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ status: 'deducted', missing: null, vatRateBp: 2000, paymentDate: today, kind: 'bill', supplierIf: '40123456' });
    expect(Number(mine[0]!.htCentimes)).toBe(BILL_HT);
    expect(Number(mine[0]!.vatCentimes)).toBe(BILL_VAT);
    expect(Number(mine[0]!.ttcCentimes)).toBe(BILL_TTC);
  });

  // KNOWN OPEN DEFECT — AUDIT P1-16 (new, chains 2026-12-02): VAT of a bill from a typed-total PO line never reaches the deductions list (0318:195). it.fails until fixed; the fix must turn this into a plain it().
  it.fails('step 7b: same chain with the typed-total PO line (still sent by the web and site requests) -> its bill VAT must reach the relevé', async () => {
    // Same procure-to-pay path, PO line in the deprecated 0025 shape (TTC + VAT typed, no rate), paid by transfer.
    const po = (await data<{ id: string }>('purchase_orders.create', 'achats', {
      clientEventId: randomUUID(), supplierId: L.p.supplier,
      lines: [{ itemId: lotItem, unitId: L.cat.piece, qty: 2, lineTotalCentimes: 36000, vatCentimes: 6000 }],
    })).id;
    await data('purchase_orders.send', 'achats', { clientEventId: randomUUID(), purchaseOrderId: po });
    const poLineId = (await data<{ poLineId: string }[]>('purchase_orders.remaining', 'achats', { purchaseOrderId: po }))[0]!.poLineId;
    const rc = (await data<{ id: string }>('receipts.draft', 'magasin', {
      clientEventId: randomUUID(), supplierId: L.p.supplier, purchaseOrderId: po,
      lines: [{ itemId: lotItem, unitId: L.cat.piece, qty: 2, batchNumber: 'LOT-A2', expiryDate: '2027-09-30', poLineId }],
    })).id;
    await data('receipts.update', 'achats', { clientEventId: randomUUID(), receiptId: rc, header: { locationId: storeA } });
    await data('receipts.post', 'achats', { clientEventId: randomUUID(), receiptId: rc });
    const [lot2] = await admin<{ id: string; expiry: string }>(
      `SELECT id::text, expiry_date::text AS expiry FROM batches WHERE company_id=$1 AND item_id=$2 AND batch_number='LOT-A2'`, [co(), lotItem]);
    expect(lot2!.expiry).toBe('2027-09-30');
    expect(await stockAt(lotItem, storeA, lot2!.id)).toBe('2.000');
    expect(await stockAt(lotItem, storeA, batchId)).toBe('10.000');
    const seq = await lastSeq();
    const bill = (await data<{ id: string }>('bills.propose', 'achats', {
      clientEventId: randomUUID(), purchaseOrderId: po, fileId: await registerDocFile(), kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: 'FAC-CH02-TYPED', invoiceDate: today, dueDate: null, totalCentimes: null, vatCentimes: null, correctsId: null },
      lines: [],
    })).id;
    await data('bills.confirm', 'achats', { clientEventId: randomUUID(), billId: bill });
    await data('supplier_payments.record', 'finance', {
      clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'transfer', amountCentimes: 36000, paidOn: today,
      allocations: [{ documentId: bill, amountCentimes: 36000 }],
    });
    const lines = await assertLedgerBalanced(seq);
    // The ledger books the deductible VAT on 34552 ...
    expect(netByAccount(lines)).toEqual({ '6111': 30000, '34552': 6000, '5141': -36000 });
    const [line] = await admin<{ rate: number | null }>('SELECT vat_rate_bp AS rate FROM supplier_invoice_lines WHERE supplier_invoice_id=$1', [bill]);
    // DEFECT: VAT of a bill made from a typed-total PO line never reaches the relevé des déductions or the VAT return.
    // The PO line has no rate (purchase_order_lines.vat_rate_bp NULL, price_source 'typed_total'), the bill line and its
    // 34552 ledger line inherit NULL, and the relevé reads only rated 3455x lines:
    // db/migrations/0318_ledger_vat_frozen_rates.sql:195 (`AND l.vat_rate_bp IS NOT NULL`). 60 DH of booked VAT go missing.
    expect.soft(line!.rate, 'bill line from the PO carries a VAT rate').toBe(2000);
    const mine = (await deductions()).filter((d) => d.invoiceNo === 'FAC-CH02-TYPED');
    expect(mine.map((d) => [d.status, Number(d.vatCentimes), d.vatRateBp]), 'typed-total PO bill in the relevé').toEqual([['deducted', 6000, 2000]]);
  });

  // ---------------- WIRING_AUDIT P0-2 ----------------
  it('P0-2a: a handed-over cheque cancelled through the generic supplier_payments.set_status op must not reopen the bill for a second payment', async () => {
    const bill = await directBill('FAC-CH02-P02A', 60000, 10000);
    const saved = await prepareCheque(bill, 60000, 'fr');
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const paper = (saved.body.data as { id: string }).id;
    const printed = await printLive(paper);
    const [fr] = await admin<{ w: string }>(`SELECT app.cheque_amount_in_words(60000,'fr') AS w`);
    expect(printed.words).toBe(fr!.w);
    expect(printed.words.toLowerCase()).toContain('six cents dirhams');
    await giveCheque(paper, printed.number);
    const paymentId = (await paperRow(paper)).payment_id!;
    expect(await data('bills.get', 'finance', { billId: bill })).toMatchObject({ openCentimes: 0, paymentState: 'in_payment' });

    const seq = await lastSeq();
    const cancel = await op('supplier_payments.set_status', 'finance', { clientEventId: randomUUID(), paymentId, status: 'cancelled', statusOn: today });
    const paperView = await data<{ state: string; outcome: string | null }>('issued.get', 'owner', { id: paper });
    const billAfter = await data<{ openCentimes: number; paymentState: string }>('bills.get', 'finance', { billId: bill });
    const again = await op('supplier_payments.record', 'finance', {
      clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'transfer', amountCentimes: 60000, paidOn: today,
      allocations: [{ documentId: bill, amountCentimes: 60000 }],
    });
    // The supplier still holds the real paper and cashes it: the cheque module must be able to record it.
    const cashed = await printRoute('outcome', { clientEventId: randomUUID(), paperId: paper, outcome: 'cashed', on: today });
    console.log('P0-2a', JSON.stringify({ cancel, paperView: { state: paperView.state, outcome: paperView.outcome }, billAfter: { open: billAfter.openCentimes, state: billAfter.paymentState }, again, cashed: [cashed.statusCode, cashed.body] }));
    // WIRING_AUDIT P0-2 (fixed by 1170): set_payment_status (db/migrations/0035_plan3_final_fixes.sql:546-556) accepted
    // recorded -> cancelled on a payment linked to an issued paper and released its allocation; the paper stayed
    // 'given' (0993:432 only instrument_outcome touches it; 0991:311-318 reservations count prepared/printed only),
    // the bill reopened and a second payment was accepted; the real cheque could then never be recorded as cashed.
    // Now the generic op refuses (issued_paper_managed) for a handed-over paper; its outcome goes through instrument_outcome.
    expect.soft(cancel.status, 'generic cancel of a paper-linked payment must be refused').not.toBe(200);
    expect.soft(billAfter, 'bill must stay settled by the handed-over cheque').toMatchObject({ openCentimes: 0, paymentState: 'in_payment' });
    expect.soft(again.status, 'second payment of the same bill must be refused').not.toBe(200);
    expect.soft(cashed.statusCode, 'the handed-over cheque must stay recordable as cashed').toBe(200);
    expect(cancel.body, 'refusal names the cheque module').toEqual({ code: 'issued_paper_managed' });
    const lines = await assertLedgerBalanced(seq);
    console.log('P0-2a ledger', JSON.stringify(lines));
    // The cancel and the second payment wrote nothing; cashing the real cheque clears it from the bank
    // (Dr 51419 / Cr 5141).
    expect(netByAccount(lines)).toEqual({ '51419': 60000, '5141': -60000 });
  });

  it('P0-2b: a handed-over cheque bounced through a bank-statement match: paper shows rejected, bill reopens, re-payment legit, late cashing refused', async () => {
    const bill = await directBill('FAC-CH02-P02B', 36000, 6000);
    const saved = await prepareCheque(bill, 36000, 'ar');
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const paper = (saved.body.data as { id: string }).id;
    const printed = await printLive(paper);
    const [ar] = await admin<{ w: string }>(`SELECT app.cheque_amount_in_words(36000,'ar') AS w`);
    expect(printed.words).toBe(ar!.w);
    await giveCheque(paper, printed.number);
    const paymentId = (await paperRow(paper)).payment_id!;

    const seq = await lastSeq();
    const { id: statementId } = await data<{ id: string }>('bank_statements.grid', 'owner', {
      clientEventId: randomUUID(), accountId: bankId, start: today, end: today, opening: '0', closing: '36000',
      rows: [[today, `REJET CHQ ${printed.number} FOURNISSEUR`, '36000', '36000']],
    });
    const [line] = await data<{ id: string }[]>('bank_statements.lines', 'owner', { statementId });
    const bounce = await op('bank_statements.confirm', 'owner', {
      clientEventId: randomUUID(), lineId: line!.id, items: [{ kind: 'payment', id: paymentId, amount: '36000', action: 'bounce' }],
    });
    expect(bounce.status, JSON.stringify(bounce.body)).toBe(200);
    expect((await paymentRow(paymentId)).status).toBe('bounced');
    const billAfter = await data<{ openCentimes: number; paymentState: string }>('bills.get', 'finance', { billId: bill });
    expect(billAfter).toMatchObject({ openCentimes: 36000, paymentState: 'not_paid' });
    // The paper view derives its outcome from the payment status (0993:318-325 _issued_summary), so the cheque
    // module shows the rejection even though the bank match bypassed instrument_outcome. The stored column stays NULL.
    const view = await data<{ state: string; outcome: string | null; outcomeOn: string | null }>('issued.get', 'owner', { id: paper });
    console.log('P0-2b', JSON.stringify({ view: { state: view.state, outcome: view.outcome, on: view.outcomeOn }, stored: await paperRow(paper) }));
    expect(view).toMatchObject({ state: 'given', outcome: 'rejected', outcomeOn: today });
    // After a real rejection the bill is open again and paying it again is legitimate.
    const again = await op('supplier_payments.record', 'finance', {
      clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'transfer', amountCentimes: 36000, paidOn: today,
      allocations: [{ documentId: bill, amountCentimes: 36000 }],
    });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await data('bills.get', 'finance', { billId: bill })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    // A late "cashed" notice on a rejected paper stays refused (no double settlement through this channel).
    const cashed = await printRoute('outcome', { clientEventId: randomUUID(), paperId: paper, outcome: 'cashed', on: today });
    expect(cashed.json()).toEqual({ code: 'invalid_transition' });
    const lines = await assertLedgerBalanced(seq);
    console.log('P0-2b ledger', JSON.stringify(lines));
    expect(netByAccount(lines)).toEqual({ '51419': 36000, '5141': -36000 });
  });

  // ---------------- WIRING_AUDIT P1-18 ----------------
  it('P1-18: a handed-over cheque\'s bill allocation cannot be released by hand (409 issued_paper_managed); the bill stays paid and cannot be paid twice', async () => {
    const bill = await directBill('FAC-CH02-P118', 48000, 8000);
    const saved = await prepareCheque(bill, 48000, 'fr');
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const paper = (saved.body.data as { id: string }).id;
    const printed = await printLive(paper);
    await giveCheque(paper, printed.number);
    const paymentId = (await paperRow(paper)).payment_id!;
    const [allocation] = await admin<{ id: string }>(
      'SELECT id::text FROM payment_allocations WHERE payment_id=$1 AND supplier_invoice_id=$2 AND released_at IS NULL', [paymentId, bill]);
    expect(allocation).toBeTruthy();

    const seq = await lastSeq();
    const release = await op('supplier_payments.release_allocation', 'finance', { clientEventId: randomUUID(), allocationId: allocation!.id });
    expect(release.status).toBe(409);
    expect(release.body).toEqual({ code: 'issued_paper_managed' });
    const [still] = await admin<{ n: string }>(
      'SELECT count(*)::text AS n FROM payment_allocations WHERE id=$1 AND released_at IS NULL', [allocation!.id]);
    expect(still!.n).toBe('1');
    expect(await data('bills.get', 'finance', { billId: bill })).toMatchObject({ openCentimes: 0, paymentState: 'in_payment' });
    const again = await op('supplier_payments.record', 'finance', {
      clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'transfer', amountCentimes: 48000, paidOn: today,
      allocations: [{ documentId: bill, amountCentimes: 48000 }],
    });
    expect(again.body.code).toBe('over_allocated');
    expect((await paymentRow(paymentId)).status).toBe('recorded');
    expect(await paperRow(paper)).toMatchObject({ state: 'given', outcome: null });
    expect(await assertLedgerBalanced(seq)).toEqual([]);
  });

  // ---------------- WIRING_AUDIT P1-1 ----------------
  it('P1-1: lot LOT-A1 received again with another expiry -> 409 batch_expiry_conflict, nothing posted; the same expiry posts', async () => {
    const line = { itemId: lotItem, unitId: L.cat.piece, qty: 1, batchNumber: 'LOT-A1', expiryDate: '2027-12-31' };
    const rc = (await data<{ id: string }>('receipts.draft', 'magasin', { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [line] })).id;
    await data('receipts.update', 'achats', {
      clientEventId: randomUUID(), receiptId: rc, header: { locationId: storeA }, lines: [{ ...line, lineTotalCentimes: 18000, vatCentimes: 3000 }],
    });
    const before = await stockAt(lotItem, storeA, batchId);
    const refused = await op('receipts.post', 'achats', { clientEventId: randomUUID(), receiptId: rc });
    expect([refused.status, refused.body]).toEqual([409, { code: 'batch_expiry_conflict' }]);
    const [state] = await admin<{ status: string }>('SELECT status::text FROM receipts WHERE id=$1', [rc]);
    expect(state!.status).toBe('draft');
    const [lot] = await admin<{ expiry: string }>('SELECT expiry_date::text AS expiry FROM batches WHERE id=$1', [batchId]);
    expect(lot!.expiry).toBe('2027-06-30');
    expect(await stockAt(lotItem, storeA, batchId)).toBe(before);
    await data('receipts.update', 'achats', {
      clientEventId: randomUUID(), receiptId: rc, lines: [{ ...line, expiryDate: '2027-06-30', lineTotalCentimes: 18000, vatCentimes: 3000 }],
    });
    await data('receipts.post', 'achats', { clientEventId: randomUUID(), receiptId: rc });
    expect(Number(await stockAt(lotItem, storeA, batchId))).toBe(Number(before) + 1);
  });
});
