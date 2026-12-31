// A receipt approved in Capture becomes a real expense (1595): photo -> approve -> category -> confirm -> it counts, over HTTP,
// with the books off and with the books on. The proposal alone counts nowhere; the confirmed expense is in the cash box and the
// accountant file, and with the books on in the ledger and the profit statement (CPC).
// Its VAT follows one rule everywhere (1599, app._ledger_expense_rule): recoverable only from a supplier with an ICE and an IF, in a
// category whose VAT is recoverable. A receipt has no supplier, so its VAT is on no summary and stays in the charge.
// Hand-computed: till 1 000,00; receipt 240,00 of which VAT 40,00 -> till 760,00; Dr 61251 240,00 / Cr 5161 240,00; result -240,00.
// With such a supplier: 40,00 on a base of 200,00 in both VAT summaries; Dr 61251 200,00, Dr 34552 40,00 / Cr 5141 240,00.
// Test values only; the reader is the fake one (no AI call).
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSheet } from 'read-excel-file/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { giveFixtureSupplierTaxId } from '../../db/test/fixtures/ledger-expense.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { parseMasterKey, type MasterKey } from '../src/files/crypto.js';
import { diskStore } from '../src/files/store.js';
import { FakeCaptureReader } from '../src/inbox/capture-reader.js';
import { runInboxOnce } from '../src/inbox/worker.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let Off: InvoicingCo;
let On: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;
let master: MasterKey;
let pinFresh = true;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: pinFresh ? new Date() : null } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: { data?: unknown; code?: string } }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

beforeAll(async () => {
  t = await createTestDb();
  Off = await seedInvoicing(t, 'Atelier REC-OFF');
  On = await seedInvoicing(t, 'Atelier REC-ON');
  await t.asUser(On.as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`)); // recoverable VAT is then kept out of the charge
  await ledgerOn(t, On.co.companyId);
  await t.asAdmin((q) =>
    q(`UPDATE public.companies SET capture_on = true, plan_state = 'active', plan_tier = 'pro' WHERE id = ANY($1::uuid[])`, [[Off.co.companyId, On.co.companyId]]),
  );
  dir = mkdtempSync(join(tmpdir(), 'mosaid-receipt-'));
  master = parseMasterKey(randomBytes(32).toString('base64'), 'receipt')!;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ logLevel: 'error', filesDir: dir, filesMasterKey: master }), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);
afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** The owner's receipt: photo, reading, approval. Answers the proposed expense's id. */
async function approvedReceipt(c: InvoicingCo, fields: object = { total_centimes: 24000, vat_centimes: 4000, expense_date: '2026-10-05' }): Promise<string> {
  const owner = tok(c, 'owner');
  const fileId = randomUUID();
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`RECEIPT-${fileId}\n`)]);
  const up = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${fileId}&kind=inbox`,
    headers: { ...bearer(owner), 'content-type': 'application/octet-stream' },
    payload: jpeg,
  });
  expect(up.statusCode, up.body).toBe(200);
  const { id } = await data<{ id: string }>('capture.upload', owner, { clientEventId: randomUUID(), fileIds: [fileId], mode: 'receipt' });
  await t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return q(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [id]);
  });
  const read = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: null, captureReader: new FakeCaptureReader(), batch: 10 });
  expect(read[id]).toBe('needs_check');
  const expense = (await data<{ id: string }>('capture.approve', owner, { clientEventId: randomUUID(), id, target: 'expense', fields })).id;
  // the review page links to it by this id
  expect((await data<{ linkedExpenseId: string | null }>('capture.get', owner, { id })).linkedExpenseId).toBe(expense);
  return expense;
}

/** A till holding 1 000,00. */
async function till(c: InvoicingCo): Promise<string> {
  const owner = tok(c, 'owner');
  const { id } = await data<{ id: string }>('cash.create_register', owner, { clientEventId: randomUUID(), name: 'Caisse' });
  await data('cash.move', owner, { clientEventId: randomUUID(), registerId: id, kind: 'opening', amountCentimes: 100_000, occurredOn: '2026-09-01' });
  return id;
}
const inTill = async (c: InvoicingCo, id: string) =>
  (await data<{ id: string; balanceCentimes: number }[]>('cash.registers', tok(c, 'owner'))).find((r) => r.id === id)!.balanceCentimes;
/** The two VAT summaries, where nothing but expenses is booked here: by document date (source, rate, base, VAT), by the day money moved. */
async function expenseVat(c: InvoicingCo, period: object = { year: 2026, month: 10 }) {
  const v = await data<{
    lines: { side: string; source: string; vatRateBp: number | null; baseHtCentimes: number; vatCentimes: number }[];
    settled: { side: string; vatCentimes: number }[];
  }>('vat.summary', tok(c, 'owner'), period);
  expect(new Set([...v.lines, ...v.settled].map((l) => l.side)).has('collected')).toBe(false);
  return { lines: v.lines.map((l) => [l.source, l.vatRateBp, l.baseHtCentimes, l.vatCentimes]), settled: v.settled.map((s) => s.vatCentimes) };
}
const NO_VAT = { lines: [], settled: [] };
/** The entry of a confirmed expense, one text per line. */
const booked = async (id: string) =>
  (
    await t.asAdmin((q) =>
      q<{ txt: string }>(
        `SELECT CASE WHEN l.debit_centimes > 0 THEN 'Dr ' ELSE 'Cr ' END || a.code || ' ' || greatest(l.debit_centimes, l.credit_centimes) AS txt
           FROM ledger_entries e JOIN ledger_lines l ON l.entry_id = e.id JOIN ledger_accounts a ON a.id = l.account_id
          WHERE e.source_type = 'expense' AND e.source_event = 'confirm' AND e.source_id = $1 ORDER BY l.line_no`,
        [id],
      ),
    )
  ).map((l) => l.txt);
/** The "Dépenses" sheet of the accountant file: Total TTC, TVA sur le reçu and TVA récupérable of each row. */
async function accountantRows(c: InvoicingCo): Promise<unknown[][]> {
  const res = await app.inject({ method: 'POST', url: '/v1/export/accountant', headers: bearer(tok(c, 'owner')), payload: { from: '2026-10-01', to: '2026-10-31', lang: 'fr' } });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  const [head, ...rows] = (await readSheet(res.rawPayload, 'Dépenses')) as unknown[][];
  const at = (name: string) => head!.map(String).indexOf(name);
  return rows.filter((r) => r[at('Date')] != null).map((r) => [r[at('Total TTC')], r[at('TVA sur le reçu')], r[at('TVA récupérable')]]);
}
const confirmFields = (registerId: string, categoryId: string | null) => ({
  totalCentimes: 24000, vatCentimes: 4000, expenseDate: '2026-10-05', paidFrom: 'cash', cashRegisterId: registerId, bankAccountId: null, categoryId,
});

describe('books off', () => {
  it('receipt -> approve -> confirm: the proposal counts nowhere, the confirmed expense is in the till and the accountant file; without a supplier its VAT is on no summary', async () => {
    const owner = tok(Off, 'owner');
    const box = await till(Off);
    const id = await approvedReceipt(Off);

    // approved in Capture only: a proposal, counted nowhere
    expect((await data<{ id: string }[]>('expenses.list', owner, { status: 'proposed' })).map((e) => e.id)).toEqual([id]);
    expect([await inTill(Off, box), await expenseVat(Off), await accountantRows(Off)]).toEqual([100_000, NO_VAT, []]);

    // books off: a category may be left out or made by its name
    expect(await data('expenses.categories', owner)).toEqual({ accounting: false, categories: [] });
    const { id: category } = await data<{ id: string }>('expenses.create_category', owner, { name: 'Péage' });
    expect(await data('expenses.confirm', owner, { clientEventId: randomUUID(), expenseId: id, fields: confirmFields(box, category) })).toEqual({ id });

    expect(await data('expenses.get', owner, { id })).toMatchObject({ status: 'confirmed', number: 1, year: 2026, totalCentimes: 24000, vatCentimes: 4000, categoryName: 'Péage', paidFrom: 'cash' });
    expect([await inTill(Off, box), await expenseVat(Off), await accountantRows(Off)]).toEqual([76_000, NO_VAT, [[240, 40, 0]]]);
    const entries = await t.asAdmin((q) => q('SELECT 1 FROM ledger_entries WHERE company_id = $1', [Off.co.companyId]));
    expect(entries).toEqual([]);
  });

  it('confirms without a category, from the bank; rejected and cancelled ones count nowhere', async () => {
    const owner = tok(Off, 'owner');
    const bank = await approvedReceipt(Off, { total_centimes: 10000, vat_centimes: 0, expense_date: '2026-11-03' });
    await data('expenses.confirm', owner, { clientEventId: randomUUID(), expenseId: bank, fields: { totalCentimes: 10000, vatCentimes: 0, expenseDate: '2026-11-03', paidFrom: 'bank', cashRegisterId: null, bankAccountId: null, categoryId: null } });
    expect(await data('expenses.get', owner, { id: bank })).toMatchObject({ status: 'confirmed', categoryId: null, paidFrom: 'bank' });
    const refused = await approvedReceipt(Off);
    expect(await data('expenses.reject', owner, { expenseId: refused })).toEqual({ ok: true });
    expect(await data('expenses.cancel', owner, { clientEventId: randomUUID(), expenseId: bank, reason: 'Doublon' })).toEqual({ id: bank });
    expect((await data<{ id: string }[]>('expenses.list', owner, { status: 'confirmed' })).map((e) => e.id)).not.toContain(bank);
    expect(await accountantRows(Off)).toEqual([[240, 40, 0]]);
  });
});

describe('books on', () => {
  it('a category without an account is refused and nothing moves; linked by the owner, the receipt is confirmed and reaches the books and the profit', async () => {
    const owner = tok(On, 'owner');
    const box = await till(On);
    const id = await approvedReceipt(On);
    const { id: category } = await data<{ id: string }>('expenses.create_category', owner, { name: 'Déplacements' });
    expect(await data('expenses.categories', owner)).toEqual({ accounting: true, categories: [{ id: category, name: 'Déplacements', hasAccount: false }] });

    const fields = confirmFields(box, category);
    for (const categoryId of [null, category]) {
      expect(await op('expenses.confirm', owner, { clientEventId: randomUUID(), expenseId: id, fields: { ...fields, categoryId } }))
        .toEqual({ status: 409, body: { code: 'expense_category_account_required' } });
    }
    expect([await inTill(On, box), await expenseVat(On), await accountantRows(On)]).toEqual([100_000, NO_VAT, []]);

    const accounts = await data<{ id: string; code: string; isGroup: boolean; active: boolean }[]>('ledger.accounts', owner);
    const travel = accounts.find((a) => a.code === '61251')!;
    expect([travel.isGroup, travel.active]).toEqual([false, true]);
    const rule = { key: 'expense_default', scopeType: 'expense_category', scopeId: category, accountId: travel.id };
    pinFresh = false;
    expect(await op('ledger.rule_save', owner, rule)).toEqual({ status: 401, body: { code: 'pin_required' } });
    pinFresh = true;
    await data('ledger.rule_save', owner, rule);
    expect(await data('expenses.categories', tok(On, 'admin'))).toEqual({ accounting: true, categories: [{ id: category, name: 'Déplacements', hasAccount: true }] });

    expect(await data('expenses.confirm', owner, { clientEventId: randomUUID(), expenseId: id, fields })).toEqual({ id });
    expect([await inTill(On, box), await expenseVat(On), await accountantRows(On)]).toEqual([76_000, NO_VAT, [[240, 40, 0]]]);
    expect(await booked(id)).toEqual(['Dr 61251 24000', 'Cr 5161 24000']);
    const cpc = await data<{ label: string; amountCentimes: string }[]>('ledger.cpc', owner, { from: '2026-10-01', to: '2026-10-31' });
    expect(cpc.some((l) => Math.abs(Number(l.amountCentimes)) === 24000)).toBe(true);
    await expectLedgerClean(t, { userId: On.co.userIds.owner, companyId: On.co.companyId });
  });

  it('above 2 000 DH the confirmation asks the PIN: without it nothing moves, with it the expense is confirmed', async () => {
    const owner = tok(On, 'owner');
    const id = await approvedReceipt(On, { total_centimes: 250_000, vat_centimes: 0, expense_date: '2026-10-06' });
    const category = (await data<{ categories: { id: string }[] }>('expenses.categories', owner)).categories[0]!.id;
    const body = { clientEventId: randomUUID(), expenseId: id, fields: { paidFrom: 'bank', categoryId: category } };
    pinFresh = false;
    const refused = await op('expenses.confirm', owner, body);
    pinFresh = true;
    expect(refused).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await data('expenses.get', owner, { id })).toMatchObject({ status: 'proposed', number: null });
    expect(await data('expenses.confirm', owner, body)).toEqual({ id });
  });
});

describe('the VAT of an expense: recoverable or not, the summaries say what the books say (1599)', () => {
  /** A receipt read as 240,00 with 30,00 of VAT at 10 %, whose VAT was corrected to 40,00 in the dialog: the rate read with it is replaced. */
  async function corrected(categoryId: string, supplierId: string | null, vatRateBp: number | null): Promise<string> {
    const owner = tok(On, 'owner');
    const id = await approvedReceipt(On, { total_centimes: 24000, vat_centimes: 3000, vat_rate_bp: 1000, expense_date: '2026-10-07' });
    const fields = { totalCentimes: 24000, vatCentimes: 4000, vatRateBp, expenseDate: '2026-10-07', paidFrom: 'bank', cashRegisterId: null, bankAccountId: null, categoryId, supplierId };
    await data('expenses.confirm', owner, { clientEventId: randomUUID(), expenseId: id, fields });
    expect(await data('expenses.get', owner, { id })).toMatchObject({ status: 'confirmed', vatCentimes: 4000, vatRateBp });
    return id;
  }
  const category = async (name: string, code: string, vatDeductible: boolean): Promise<string> => {
    const owner = tok(On, 'owner');
    const { id } = await data<{ id: string }>('expenses.create_category', owner, { name });
    const account = (await data<{ id: string; code: string }[]>('ledger.accounts', owner)).find((a) => a.code === code)!.id;
    await data('ledger.rule_save', owner, { key: 'expense_default', scopeType: 'expense_category', scopeId: id, accountId: account, vatDeductible });
    return id;
  };

  it('a category answered « Non » keeps the VAT in the charge even with a full supplier; its name typed again gives the same category, still linked', async () => {
    const owner = tok(On, 'owner');
    await giveFixtureSupplierTaxId(t, On.p.supplier);
    const meals = await category('Repas', '61251', false);
    const id = await corrected(meals, On.p.supplier, 2000);
    expect(await expenseVat(On)).toEqual(NO_VAT);
    expect(await booked(id)).toEqual(['Dr 61251 24000', 'Cr 5141 24000']);
    // what the dialog asks before it links a category: the typed name was already linked, so its account and VAT answer stay
    expect(await data('expenses.create_category', owner, { name: '  repas ' })).toEqual({ id: meals });
    const { categories } = await data<{ categories: object[] }>('expenses.categories', owner);
    expect(categories).toContainEqual({ id: meals, name: 'Repas', hasAccount: true });
  });

  it('« Oui » and a supplier with an ICE and an IF: 40,00 on 200,00 in both summaries, in the books and in the declaration; cancelled, it is given back', async () => {
    const owner = tok(On, 'owner');
    const supplies = await category('Fournitures', '61251', true);
    const without = await corrected(supplies, null, null); // the rate may be unknown
    expect(await expenseVat(On)).toEqual(NO_VAT);
    expect(await booked(without)).toEqual(['Dr 61251 24000', 'Cr 5141 24000']);

    const id = await corrected(supplies, On.p.supplier, 2000);
    const october = { lines: [['expense', 2000, 20000, 4000]], settled: [4000] };
    expect(await expenseVat(On)).toEqual(october);
    // the accountant file: 160,00 of VAT on October's receipts, 40,00 to claim, as in the summaries (1600)
    const rows = await accountantRows(On);
    expect([rows.length, ...[1, 2].map((i) => rows.reduce((n, r) => n + Number(r[i]), 0))]).toEqual([5, 160, 40]);
    expect(await booked(id)).toEqual(['Dr 61251 20000', 'Dr 34552 4000', 'Cr 5141 24000']);
    const declared = await data<{ side: string; line: string; vatRateBp: number; vatCentimes: string | number }[]>('ledger.vat_return', owner, { year: 2026, period: 10 });
    expect(declared.filter((l) => l.side === 'deductible' || (l.side === 'total' && l.line === 'deductible')).map((l) => [l.side, l.vatRateBp, Number(l.vatCentimes)]))
      .toEqual([['deductible', 2000, 4000], ['total', 0, 4000]]);

    await data('expenses.cancel', owner, { clientEventId: randomUUID(), expenseId: id, reason: 'Doublon' });
    expect(await expenseVat(On)).toEqual(october); // October does not change after the fact
    const [{ day }] = (await t.asAdmin((q) => q<{ day: string }>(`SELECT app.today()::text AS day`))) as [{ day: string }];
    expect(await expenseVat(On, { from: '2026-10-01', to: day })).toEqual({
      lines: [['expense', 2000, 20000, 4000], ['expense_cancelled', 2000, -20000, -4000]],
      settled: [0],
    });
    await expectLedgerClean(t, { userId: On.co.userIds.owner, companyId: On.co.companyId });
  });
});

describe('expenses.categories / expenses.create_category', () => {
  it('who may confirm also reaches the page (Mosaid Finance): owner, admin and finance; office, worker and driver do not', async () => {
    for (const role of ['owner', 'admin', 'finance'] as const) {
      expect(await data('money.director_access', tok(Off, role)), role).toMatchObject({ enabled: true });
      expect((await data<string[]>('me.permissions', tok(Off, role))).filter((c) => c.startsWith('expenses.')).sort(), role).toEqual(expect.arrayContaining(['expenses.confirm', 'expenses.view']));
    }
    // books on, a category without an account: owner and finance link it in the dialog, an admin is told to ask the owner
    for (const [role, links] of [['owner', true], ['finance', true], ['admin', false]] as const) {
      const codes = await data<string[]>('me.permissions', tok(On, role));
      expect(codes.includes('ledger.view') && codes.includes('ledger.setup'), role).toBe(links);
    }
    for (const role of ['office', 'worker', 'driver'] as const) {
      expect((await data<string[]>('me.permissions', tok(Off, role))).filter((c) => c === 'expenses.confirm' || c === 'expenses.view'), role).toEqual([]);
    }
  });

  it('the third receipt of a shop proposes what the two before had (1638); refused without the right, unknown elsewhere', async () => {
    const C = await seedInvoicing(t, 'Atelier REC-HABIT');
    await t.asAdmin((q) => q(`UPDATE public.companies SET capture_on = true, plan_state = 'active', plan_tier = 'pro' WHERE id = $1`, [C.co.companyId]));
    const owner = tok(C, 'owner');
    const box = await till(C);
    const { id: category } = await data<{ id: string }>('expenses.create_category', owner, { name: 'Carburant' });
    for (const _ of [1, 2]) {
      const expenseId = await approvedReceipt(C);
      expect(await data('expenses.habit', owner, { expenseId })).toBeNull();
      await data('expenses.confirm', owner, { clientEventId: randomUUID(), expenseId, fields: confirmFields(box, category) });
    }
    const expenseId = await approvedReceipt(C);
    expect(await data('expenses.habit', owner, { expenseId })).toEqual({
      shop: expect.any(String), category: { id: category, times: 2 }, paid: { from: 'cash', cashRegisterId: box, bankAccountId: null, times: 2 },
    });
    expect((await data<{ status: string }>('expenses.get', owner, { id: expenseId })).status).toBe('proposed');
    expect((await op('expenses.habit', tok(C, 'office'), { expenseId })).body.code).toBe('forbidden_role');
    expect((await op('expenses.habit', tok(Off, 'owner'), { expenseId })).status).toBe(404);
  });

  it('the same name again answers the same category; roles without the right are refused; a bad name is refused; another company sees nothing', async () => {
    const admin = tok(Off, 'admin');
    const a = await data<{ id: string }>('expenses.create_category', admin, { name: ' Fournitures  de bureau' });
    expect(await data('expenses.create_category', admin, { name: 'fournitures de bureau' })).toEqual(a);
    for (const role of ['office', 'worker', 'driver'] as const) {
      expect((await op('expenses.create_category', tok(Off, role), { name: 'X' })).body.code, role).toBe('forbidden_role');
      expect((await op('expenses.categories', tok(Off, role))).body.code, role).toBe('forbidden_role');
    }
    for (const name of ['', '   ', 'x'.repeat(81)]) expect((await op('expenses.create_category', admin, { name })).status, name.length.toString()).toBe(400);
    expect((await data<{ categories: { id: string }[] }>('expenses.categories', tok(On, 'admin'))).categories.map((c) => c.id)).not.toContain(a.id);
  });
});
