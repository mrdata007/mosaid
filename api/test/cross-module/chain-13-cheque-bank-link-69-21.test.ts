// Golden chain 13 (W4-7a, MONEY - Fable review): supplier bill -> issued cheque handover (4411 -> 51419)
// -> bank statement line link -> 51419 -> paying bank 5141x (PR #250) + Loi 69-21 effective bank debit date
// + PR #292 issued_paper_managed guard + safe unlink reversal (_ledger_reverse_entry) + re-link via
// Rapprochement bancaire + ledger_checks() clean at every step.
import { createHash, randomUUID } from 'node:crypto';
import { DEFAULT_PRINT_PROFILE } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, ledgerOn, type TestDb } from '../../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../../src/db.js';
import type { Session, SessionResolver } from '../../src/executor.js';
import { buildServer } from '../../src/server.js';
import { bearer, poolFor, testConfig } from '../helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let today = '';

const sessionHash = (name: string) => createHash('sha256').update('chain07-' + name).digest('hex');
const ROLES_USED: Role[] = ['owner', 'achats', 'finance'];
const sessionMap = new Map<string, Session>();
const sessions: SessionResolver = async (_conn, token) => sessionMap.get(token) ?? null;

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

const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
const co = () => L.co.companyId;

function addDays(iso: string, delta: number): string {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

async function lastSeq(): Promise<number> {
  const [r] = await admin<{ s: string }>('SELECT coalesce(max(seq),0)::text AS s FROM ledger_entries WHERE company_id=$1', [co()]);
  return Number(r!.s);
}
interface PostedLine { seq: number; journal: string; code: string; debit: number; credit: number }
async function postedSince(seq: number): Promise<PostedLine[]> {
  const rows = await admin<{ seq: string; journal: string; code: string; d: string; c: string }>(
    `SELECT e.seq::text AS seq, j.code AS journal, a.code, l.debit_centimes::text AS d, l.credit_centimes::text AS c
       FROM ledger_entries e
       JOIN ledger_journals j ON (j.company_id, j.id) = (e.company_id, e.journal_id)
       JOIN ledger_lines l ON (l.company_id, l.entry_id) = (e.company_id, e.id)
       JOIN ledger_accounts a ON (a.company_id, a.id) = (l.company_id, l.account_id)
      WHERE e.company_id = $1 AND e.seq > $2 ORDER BY e.seq, l.line_no`,
    [co(), seq],
  );
  return rows.map((r) => ({ seq: Number(r.seq), journal: r.journal, code: r.code, debit: Number(r.d), credit: Number(r.c) }));
}
function netByAccount(lines: PostedLine[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines) out[l.code] = (out[l.code] ?? 0) + l.debit - l.credit;
  for (const k of Object.keys(out)) if (out[k] === 0) delete out[k];
  return out;
}
async function assertLedgerBalanced(seq: number): Promise<PostedLine[]> {
  const lines = await postedSince(seq);
  const perEntry = new Map<number, number>();
  for (const l of lines) perEntry.set(l.seq, (perEntry.get(l.seq) ?? 0) + l.debit - l.credit);
  for (const [s, diff] of perEntry) expect(diff, `entry seq ${s} unbalanced`).toBe(0);
  const checks = await t.asUser(L.as('owner'), (q) =>
    q<{ code: string; diff_centimes: string }>('SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE blocking'),
  );
  expect(checks.length).toBeGreaterThan(0);
  expect(checks.filter((r) => Number(r.diff_centimes) !== 0)).toEqual([]);
  return lines;
}

async function registerDocFile(): Promise<string> {
  const fileId = randomUUID();
  await admin(
    `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1,$2,'document','application/pdf',128,$3,$4)`,
    [fileId, co(), randomUUID().replace(/-/g, '').padEnd(64, '0'), L.co.userIds.achats],
  );
  return fileId;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Chaîne Sept Chèque Banque SARL', { live: true });
  today = (await admin<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d;
  await ledgerOn(t, co(), '2024-01-01');
  for (const role of ROLES_USED) {
    await admin(
      `INSERT INTO auth.sessions (token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
       VALUES ($1,$2,$3,$4,now()+interval '2 hours',now())`,
      [sessionHash(role), co(), L.co.userIds[role], L.co.deviceId],
    );
    sessionMap.set(role, {
      companyId: co(), userId: L.co.userIds[role], deviceId: L.co.deviceId, isShop: false,
      pinVerifiedAt: new Date(), customerSessionHash: sessionHash(role),
    } as Session);
  }
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesMasterKey: { id: 'chain07', key: Buffer.alloc(32, 9) } }), sessions });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('chain 13 (W4-7a): supplier bill -> cheque handover (4411->51419) -> bank link (51419->5141x) + Loi 69-21 + reversal', () => {
  let bank1 = '';
  let bank2 = '';
  let bank2Code = '';
  let bank2Journal = '';
  let book2 = '';
  let profile2 = '';
  let billId = '';
  let paperId = '';
  let leafNumber = '';
  let paymentId = '';
  let lineId = '';
  const AMOUNT = 240000;
  let invoiceDate = '';

  it('sets up two bank accounts, confirms a 75-day-old supplier bill, prints and hands over a cheque on bank 2 (4411 -> 51419)', async () => {
    invoiceDate = addDays(today, -75);
    bank1 = (await data<{ id: string }>('bank_accounts.add', 'owner', {
      clientEventId: randomUUID(), label: 'Compte Courant 1', bankName: 'Attijariwafa', rib: '007000000000000000001111',
    })).id;
    bank2 = (await data<{ id: string }>('bank_accounts.add', 'owner', {
      clientEventId: randomUUID(), label: 'Compte Courant 2', bankName: 'BMCE', rib: '011000000000000000002222',
    })).id;
    const [b2] = await admin<{ code: string; jcode: string }>(
      `SELECT a.code, j.code AS jcode FROM ledger_account_rules r
         JOIN ledger_accounts a ON (a.company_id, a.id) = (r.company_id, r.account_id)
         JOIN ledger_journals j ON j.company_id = r.company_id AND j.bank_account_id = r.scope_id
        WHERE r.company_id = $1 AND r.key = 'bank' AND r.scope_type = 'bank_account' AND r.scope_id = $2`,
      [co(), bank2],
    );
    bank2Code = b2!.code;
    bank2Journal = b2!.jcode;
    expect(bank2Code).toMatch(/^5141[0-8]$/);

    book2 = (await data<{ id: string }>('instrument_books.create', 'owner', {
      clientEventId: randomUUID(), kind: 'cheque', bankAccountId: bank2, firstNumber: '0005001', lastNumber: '0005010',
    })).id;
    profile2 = (await printJson<{ id: string }>('profile/save', { bookId: book2, printer: 'Bureau 2', settings: { ...DEFAULT_PRINT_PROFILE, sheet: 'exact' } })).id;
    for (const mode of ['scale', 'position'] as const) {
      const job = await printJson<{ id: string }>('specimen', { profileId: profile2, lang: 'fr', mode });
      expect((await printRoute(job.id + '/pdf')).statusCode).toBe(200);
      await printJson(job.id + '/confirm', { checkedAgainstRealLeaf: mode === 'position' });
    }

    billId = (await data<{ id: string }>('bills.propose', 'achats', {
      clientEventId: randomUUID(), fileId: await registerDocFile(), kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: 'FAC-W47A-001', invoiceDate, dueDate: null, totalCentimes: AMOUNT, vatCentimes: 40000, correctsId: null },
      lines: [{ description: 'Prestation chaîne 7', lineTotalCentimes: AMOUNT, vatCentimes: 40000, vatRateBp: 2000 }],
    })).id;
    await data('bills.confirm', 'achats', { clientEventId: randomUUID(), billId });

    paperId = (await data<{ id: string }>('issued.save', 'owner', {
      clientEventId: randomUUID(), bookId: book2, supplierId: L.p.supplier, amountCentimes: AMOUNT,
      wordsLang: 'fr', place: 'Casablanca', issueDate: today, allocations: [{ documentId: billId, amountCentimes: AMOUNT }],
    })).id;
    leafNumber = (await data<{ leafNumber: string }>('issued.get', 'owner', { id: paperId })).leafNumber;
    const pdf = await printRoute('live', { profileId: profile2, papers: [{ paperId, number: leafNumber }] });
    expect(pdf.statusCode).toBe(200);
    const history = await printJson<{ jobId: string }[]>('history', { id: paperId });
    await printJson('answer', {
      jobId: history[history.length - 1]!.jobId,
      answer: 'ok',
      receivedHash: createHash('sha256').update(pdf.rawPayload).digest('hex'),
    });

    const seq = await lastSeq();
    await printJson('give', { clientEventId: randomUUID(), paperId, number: leafNumber, givenTo: 'Coursier' });
    paymentId = (await data<{ paymentId: string }>('issued.get', 'owner', { id: paperId })).paymentId;
    const lines = await assertLedgerBalanced(seq);
    expect(netByAccount(lines)).toEqual({ '4411': AMOUNT, '51419': -AMOUNT });
    expect(lines.every((l) => l.journal === bank2Journal)).toBe(true);

    // Before bank debit: Loi 69-21 still treats the uncashed cheque as unsettled (open).
    const lateBefore = await data<{ rows: { billId: string; settledOn: string | null; daysToPay: number; openCentimes: number }[] }>(
      'bills.late_list', 'finance', { asOf: today, from: null },
    );
    expect(lateBefore.rows.find((r) => r.billId === billId)).toMatchObject({
      settledOn: null, daysToPay: 75, openCentimes: AMOUNT,
    });
  });

  it('links the cheque to bank 2 statement debit line -> posts 51419 -> bank2 5141x, sets Loi 69-21 effective debit date, keeps PR #292 guard', async () => {
    const { id: statementId } = await data<{ id: string }>('bank_statements.grid', 'owner', {
      clientEventId: randomUUID(), accountId: bank2, start: today, end: today, opening: '500000', closing: String(500000 - AMOUNT),
      rows: [[today, `CHQ ${leafNumber} FOURNISSEUR`, String(-AMOUNT), String(500000 - AMOUNT)]],
    });
    const [line] = await data<{ id: string }[]>('bank_statements.lines', 'owner', { statementId });
    lineId = line!.id;

    const candidates = await data<{ lineId: string; referenceHit: boolean }[]>('issued.bank_line_candidates', 'owner', { id: paperId });
    expect(candidates).toMatchObject([{ lineId, referenceHit: true }]);

    const seq = await lastSeq();
    const { id: linkId } = await data<{ id: string }>('issued.link_bank_line', 'owner', {
      clientEventId: randomUUID(), paperId, lineId,
    });
    expect(linkId).toBeTruthy();

    const lines = await assertLedgerBalanced(seq);
    expect(netByAccount(lines)).toEqual({ '51419': AMOUNT, [bank2Code]: -AMOUNT });
    expect(lines.every((l) => l.journal === bank2Journal)).toBe(true);

    // Bank reconciliation shows 0 unreconciled statement lines on bank2 and bank1 untouched.
    const rec = await data<{ accounts: { bankAccountId: string; ledgerBalanceCentimes: string; unreconciledStatementLinesCount: number }[] }>(
      'ledger.bank_reconciliation', 'owner', { asOf: today },
    );
    expect(rec.accounts.find((a) => a.bankAccountId === bank2)).toMatchObject({
      ledgerBalanceCentimes: String(-AMOUNT), unreconciledStatementLinesCount: 0,
    });
    expect(rec.accounts.find((a) => a.bankAccountId === bank1)).toMatchObject({
      ledgerBalanceCentimes: '0',
    });

    // Loi 69-21: effective payment date = bank debit date (today, day 75), openCentimes = 0!
    const lateAfter = await data<{ rows: { billId: string; settledOn: string | null; daysToPay: number; openCentimes: number; band: string }[] }>(
      'bills.late_list', 'finance', { asOf: today, from: null },
    );
    expect(lateAfter.rows.find((r) => r.billId === billId)).toMatchObject({
      settledOn: today, daysToPay: 75, openCentimes: 0, band: 'over_first',
    });

    // PR #292 guard intact.
    expect(await op('supplier_payments.set_status', 'finance', {
      clientEventId: randomUUID(), paymentId, status: 'bounced', statusOn: today,
    })).toMatchObject({ status: 409, body: { code: 'issued_paper_managed' } });
  });

  it('safely unlinks (reverses 51419->5141x via _ledger_reverse_entry) and re-links cleanly via Rapprochement bancaire', async () => {
    const seqUnlink = await lastSeq();
    await data('issued.unlink_bank_line', 'owner', {
      clientEventId: randomUUID(), paperId, reason: 'Erreur de rapprochement',
    });
    const revLines = await assertLedgerBalanced(seqUnlink);
    expect(netByAccount(revLines)).toEqual({ [bank2Code]: AMOUNT, '51419': -AMOUNT });

    const lateUnlinked = await data<{ rows: { billId: string; settledOn: string | null; openCentimes: number }[] }>(
      'bills.late_list', 'finance', { asOf: today, from: null },
    );
    expect(lateUnlinked.rows.find((r) => r.billId === billId)).toMatchObject({ settledOn: null, openCentimes: AMOUNT });

    // Re-link from Rapprochement bancaire (bank_statements.confirm on proposed payment).
    const proposals = await data<{ kind: string; id: string; action: string; amount: string }[]>(
      'bank_statements.proposals', 'owner', { lineId },
    );
    expect(proposals).toContainEqual(expect.objectContaining({ kind: 'payment', id: paymentId, action: 'clear', amount: String(AMOUNT) }));

    const seqRelink = await lastSeq();
    await data('bank_statements.confirm', 'owner', {
      clientEventId: randomUUID(), lineId, items: [{ kind: 'payment', id: paymentId, amount: String(AMOUNT), action: 'clear' }],
    });
    const relinkLines = await assertLedgerBalanced(seqRelink);
    expect(netByAccount(relinkLines)).toEqual({ '51419': AMOUNT, [bank2Code]: -AMOUNT });
    expect(await data('issued.get', 'owner', { id: paperId })).toMatchObject({
      state: 'given', outcome: 'cashed', bankLineId: lineId, bankDebitDate: today,
    });
  });
});
