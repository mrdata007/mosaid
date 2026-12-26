// Marchés > Dossiers (1627): one folder per client contract or project. Every figure is worked out by hand from a few rows:
// costs (confirmed ones only), invoices part paid / late / cancelled by a credit note, the result on the company's cost
// basis, products from Fabrication, deliveries and hand notes; a contract that decides its folder; filing existing records;
// the rights of each role; archive; the company wall. Invented data only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OpDef, OpOutput } from '@erp/contract';
import { MARCHE_FOLDERS_OPS, marcheFoldersExpenses, marcheFoldersGet, marcheFoldersInvoices, marcheFoldersList, marcheFoldersProducts } from '@erp/contract';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedContractsCo, type ContractsCo } from '../../db/test/fixtures/contracts.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

type Folder = OpOutput<typeof marcheFoldersGet>;
type List = OpOutput<typeof marcheFoldersList>;
type Expenses = OpOutput<typeof marcheFoldersExpenses>;
type Products = OpOutput<typeof marcheFoldersProducts>;
type Invoices = OpOutput<typeof marcheFoldersInvoices>;

let t: TestDb;
let A: ContractsCo;
let B: ContractsCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role, c: ContractsCo = A) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T = { id: string }>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  // what the page receives fits the contract, key by key
  const def = (MARCHE_FOLDERS_OPS as readonly OpDef[]).find((d) => d.name === name);
  if (def) expect(def.output.parse(r.body.data)).toEqual(r.body.data);
  return r.body.data as T;
}
const code = async (name: string, token: string, payload: object) => (await op(name, token, payload)).body.code;
const sql = async <T>(text: string, params: unknown[] = []) => (await t.asAdmin((q) => q<{ v: T }>(text, params)))[0]?.v as T;
const day = (n: number) => sql<string>(`SELECT to_char(app.today() + $1::int, 'YYYY-MM-DD') AS v`, [n]);

let today = '';
let folder = '';
let otherCustomer = '';
const create = (fields: object, who: Role = 'ventes') => data('marche_folders.save', tok(who), { clientEventId: randomUUID(), fields });
const edit = (id: string, fields: object, who: Role = 'ventes') => ({ clientEventId: randomUUID(), folderId: id, fields });
const get = (id = folder, who: Role = 'owner') => data<Folder>('marche_folders.get', tok(who), { folderId: id });
const list = async (input: object = {}, who: Role = 'owner') => data<List>('marche_folders.list', tok(who), input);
const codes = async (input: object) => (await list({ sort: 'code', dir: 'asc', ...input })).rows.map((r) => r.code);

/** An invoice of `ht` centimes at 20 %; posted when asked. */
async function invoice(ht: number, o: { projectId?: string; customerId?: string; post?: boolean; date?: string; due?: string } = {}) {
  const { id } = await data('invoices.create', tok('owner'), {
    clientEventId: randomUUID(),
    customerId: o.customerId ?? A.p.customer,
    lines: [{ description: 'Travaux', qty: 1, unitPriceCentimes: ht, vatRateBp: 2000 }],
    invoiceDate: o.date ?? today,
    dueDate: o.due ?? null,
    ...(o.projectId ? { projectId: o.projectId } : {}),
  });
  if (o.post !== false) {
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', tok('owner'), { invoiceId: id });
    await data('checks.decide', tok('checker'), { checkId, approve: true });
    await data('invoices.post', tok('owner'), { invoiceId: id });
  }
  return id;
}
const pay = (invoiceId: string, centimes: number) =>
  data('payments.record', tok('owner'), {
    clientEventId: randomUUID(), customerId: A.p.customer, method: 'transfer', amountCentimes: centimes, paidOn: today,
    allocations: [{ documentId: invoiceId, amountCentimes: centimes }],
  });
const expense = (fields: object, id = folder) => ({
  clientEventId: randomUUID(), folderId: id, expenseDate: today, kind: 'transport', description: 'Camion', totalCentimes: 12_000, vatCentimes: 2_000, vatRateBp: 2000, ...fields,
});
const confirm = (id: string) => data('expenses.confirm', tok('owner'), { clientEventId: randomUUID(), expenseId: id, fields: { paidFrom: 'bank' } });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedContractsCo(t, 'BTP A');
  B = await seedContractsCo(t, 'BTP B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  await t.asUser(A.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  today = await day(0);
  otherCustomer = await sql<string>(`INSERT INTO customers (company_id, name, photo_path, created_by) VALUES ($1, 'Autre client', 'test/c.jpg', $2) RETURNING id::text AS v`, [A.co.companyId, A.co.userIds.owner]);
}, 120_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('a folder without a contract', () => {
  it('is created, edited, started; a reference is used once; a replay makes one folder', async () => {
    const body = {
      clientEventId: randomUUID(),
      fields: { code: 'D-001', title: 'Mobilier du lycée', customerId: A.p.customer, startOn: await day(-10), endOn: await day(20), valueCentimes: 12_000_000, vatRateBp: 2000, notes: 'Livrer par étage' },
    };
    folder = (await data('marche_folders.save', tok('ventes'), body)).id;
    expect((await data('marche_folders.save', tok('ventes'), body)).id).toBe(folder);
    const f = await get();
    expect(f).toMatchObject({
      code: 'D-001', title: 'Mobilier du lycée', notes: 'Livrer par étage', customerId: A.p.customer, status: 'draft', archived: false, late: false,
      startOn: await day(-10), endOn: await day(20), valueCentimes: 12_000_000, valueVatCentimes: 2_000_000, contractId: null, contractCount: 0,
    });
    expect(f.can).toEqual({
      edit: true, start: true, complete: false, cancel: true, reopen: false, archive: true, addExpense: true, confirmExpense: true, addProduct: true, invoice: true, pay: true,
      linkInvoice: true, linkCost: true, linkRun: true,
    });
    expect(f.figures).toMatchObject({ billedCentimes: 0, receivedCentimes: 0, owedCentimes: 0, costCentimes: 0, resultCentimes: 0, resultBp: null, payment: 'none', itemsMade: '0' });

    expect(await code('marche_folders.save', tok('ventes'), { clientEventId: randomUUID(), fields: { ...body.fields, title: 'Double' } })).toBe('duplicate_document');
    expect(await code('marche_folders.save', tok('ventes'), { clientEventId: randomUUID(), fields: { code: 'X', title: 'X' } })).toBe('invalid_event');
    expect(await code('marche_folders.save', tok('ventes'), edit(folder, { endOn: await day(-30) }))).toBe('invalid_date');
    // the failed attempts left nothing behind
    expect((await list()).total).toBe(1);

    await data('marche_folders.save', tok('ventes'), edit(folder, { title: 'Mobilier lycée Ibn Sina' }));
    expect(await get()).toMatchObject({ title: 'Mobilier lycée Ibn Sina', code: 'D-001', valueCentimes: 12_000_000, notes: 'Livrer par étage' });
    await data('marche_folders.save', tok('ventes'), edit(folder, { notes: '' }));
    expect((await get()).notes).toBe('');

    await data('marche_folders.set_status', tok('ventes'), { folderId: folder, status: 'in_progress' });
    expect(await get()).toMatchObject({ status: 'in_progress', can: { start: false, complete: true, cancel: true } });
    // the value can still be corrected, never removed; the project's Bilan says the same one
    await data('marche_folders.save', tok('ventes'), edit(folder, { valueCentimes: 24_000_000 }));
    expect(await code('marche_folders.save', tok('ventes'), edit(folder, { valueCentimes: null }))).toBe('invalid_amount');
    expect(await data('projects.sheet', tok('owner'), { projectId: folder })).toMatchObject({ actual: { salePriceCentimes: 24_000_000, saleVatCentimes: 4_000_000 } });
  });

  it('cannot start without a value; can be created already in progress', async () => {
    const { id } = await create({ code: 'D-002', title: 'Sans montant', customerId: otherCustomer });
    expect(await code('marche_folders.set_status', tok('ventes'), { folderId: id, status: 'in_progress' })).toBe('invalid_amount');
    expect(await code('marche_folders.save', tok('ventes'), { clientEventId: randomUUID(), fields: { code: 'D-003', title: 'X', customerId: otherCustomer, start: true } })).toBe('invalid_amount');
    const started = await create({ code: 'D-003', title: 'Commencé', customerId: otherCustomer, valueCentimes: 60_000, endOn: await day(-1), start: true });
    expect(await get(started.id)).toMatchObject({ status: 'in_progress', late: true });
  });

  it('expenses: refused when wrong, to confirm first, then counted without the VAT, by kind', async () => {
    const owner = tok('owner');
    expect(await code('marche_folders.add_expense', owner, expense({ expenseDate: await day(1) }))).toBe('invalid_date');
    expect(await code('marche_folders.add_expense', owner, expense({ vatCentimes: 12_001 }))).toBe('invalid_amount');
    expect(await code('marche_folders.add_expense', owner, expense({ supplierId: randomUUID() }))).toBe('not_found');
    const body = expense({ supplierId: A.p.supplier });
    const truck = (await data('marche_folders.add_expense', owner, body)).id;
    expect((await data('marche_folders.add_expense', owner, body)).id).toBe(truck);
    const wood = (await data('marche_folders.add_expense', owner, expense({ kind: 'materials', description: 'Bois', totalCentimes: 60_000, vatCentimes: 10_000 }))).id;
    const hands = (await data('marche_folders.add_expense', owner, expense({ kind: 'labour', description: 'Pose', totalCentimes: 30_000, vatCentimes: 0, vatRateBp: null }))).id;
    let e = await data<Expenses>('marche_folders.expenses', owner, { folderId: folder });
    expect(e).toMatchObject({ totalCentimes: 0, stockCentimes: 0, hoursCentimes: 0, basis: 'ht' });
    expect(e.rows).toHaveLength(3);
    expect(e.rows.find((r) => r.id === truck)).toMatchObject({ source: 'expense', on: today, kind: 'transport', label: 'Camion', supplierName: expect.any(String), centimes: 12_000, counted: false, receipt: null });
    expect((await get()).figures.costCentimes).toBe(0);
    for (const id of [truck, wood, hands]) await confirm(id);
    e = await data<Expenses>('marche_folders.expenses', owner, { folderId: folder });
    // 10 000 + 50 000 + 30 000: without VAT
    expect(e.totalCentimes).toBe(90_000);
    expect(e.rows.every((r) => r.counted)).toBe(true);
    expect(e.stockCentimes + e.hoursCentimes + e.rows.reduce((n, r) => n + (r.centimes ?? 0), 0)).toBe(e.totalCentimes);
    const f = await get();
    expect(f.figures.costCentimes).toBe(90_000);
    expect(Object.fromEntries(f.costKinds!.filter((k) => k.centimes).map((k) => [k.kind, k.centimes]))).toEqual({ materials: 50_000, labour: 30_000, transport: 10_000 });
    // the project's own sheet still adds up (its six kinds)
    const sheet = await data<{ actual: { otherCentimes: number; otherByKind: Record<string, number> } }>('projects.sheet', owner, { projectId: folder });
    expect(sheet.actual.otherCentimes).toBe(90_000);
    expect(sheet.actual.otherByKind).toMatchObject({ transport: 10_000, other: 80_000 });
    await data('projects.cost_lines', owner, { projectId: folder });
  });

  it('files an existing expense and takes it out again; never one of another project', async () => {
    const owner = tok('owner');
    const loose = await sql<string>(
      `INSERT INTO expenses (company_id, photo_path, total_centimes, vat_centimes, expense_date, status, proposed_by, client_event_id)
       VALUES ($1, 'placeholder:web', 7_000, 0, $2, 'proposed', $3, gen_random_uuid()) RETURNING id::text AS v`, [A.co.companyId, today, A.co.userIds.owner]);
    await confirm(loose);
    const found = await data<{ id: string; kind: string }[]>('marche_folders.candidates', owner, { folderId: folder, kind: 'cost' });
    expect(found.map((x) => x.id)).toEqual([loose]);
    await data('marche_folders.file', owner, { folderId: folder, kind: 'expense', id: loose, on: true });
    expect((await get()).figures.costCentimes).toBe(97_000);
    const other = (await list({ search: 'D-003' })).rows[0]!.id;
    expect(await code('marche_folders.file', owner, { folderId: other, kind: 'expense', id: loose, on: true })).toBe('document_linked');
    await data('marche_folders.file', owner, { folderId: folder, kind: 'expense', id: loose, on: false });
    expect((await get()).figures.costCentimes).toBe(90_000);
  });

  it('invoices: a draft does not count, a part payment leaves the balance, late ones show, the result compares without VAT', async () => {
    const owner = tok('owner');
    const late = await invoice(200_000, { projectId: folder, date: await day(-20), due: await day(-5) });
    const first = await invoice(100_000, { projectId: folder });
    await invoice(50_000, { projectId: folder, post: false });
    await pay(first, 60_000);
    let f = await get();
    expect(f.figures).toMatchObject({
      invoiceCount: 2, draftCount: 1, draftCentimes: 60_000, billedCentimes: 360_000, receivedCentimes: 60_000, owedCentimes: 300_000, overdueCentimes: 240_000, overdueCount: 1,
      payment: 'overdue', receivedBasisCentimes: 50_000, resultCentimes: -40_000, resultBp: -8000,
    });
    const v = await data<Invoices>('marche_folders.invoices', owner, { folderId: folder });
    expect(v.invoices.map((i) => i.state).sort()).toEqual(['draft', 'overdue', 'partial']);
    expect(v.invoices.find((i) => i.id === first)).toMatchObject({ htCentimes: 100_000, vatCentimes: 20_000, ttcCentimes: 120_000, receivedCentimes: 60_000, owedCentimes: 60_000, canUnlink: false });
    expect(v.payments).toEqual([expect.objectContaining({ on: today, method: 'transfer', centimes: 60_000, invoiceId: first })]);

    // paid in full: 120 000 + 240 000 in, 300 000 without VAT, less 90 000 spent
    await pay(first, 60_000);
    await pay(late, 240_000);
    f = await get();
    expect(f.figures).toMatchObject({ owedCentimes: 0, overdueCentimes: 0, payment: 'paid', receivedCentimes: 360_000, receivedBasisCentimes: 300_000, resultCentimes: 210_000, resultBp: 7000 });

    // a posted invoice typed elsewhere is filed afterwards, then taken out; one of another client is refused
    const loose = await invoice(10_000);
    const stranger = await invoice(10_000, { customerId: otherCustomer, post: false });
    const found = await data<{ id: string }[]>('marche_folders.candidates', owner, { folderId: folder, kind: 'invoice' });
    expect(found.map((x) => x.id)).toEqual([loose]);
    await data('marche_folders.file', owner, { folderId: folder, kind: 'invoice', id: loose, on: true });
    expect((await get()).figures).toMatchObject({ billedCentimes: 372_000, owedCentimes: 12_000, payment: 'partial' });
    expect(await code('marche_folders.file', owner, { folderId: folder, kind: 'invoice', id: stranger, on: true })).toBe('partner_mismatch');
    expect(await code('invoices.create', owner, { clientEventId: randomUUID(), customerId: otherCustomer, projectId: folder, lines: [{ description: 'x', qty: 1, unitPriceCentimes: 1, vatRateBp: 2000 }] })).toBe('partner_mismatch');
    expect(await code('marche_folders.file', owner, { folderId: folder, kind: 'invoice', id: first, on: false })).toBe('invalid_transition');
    // the client cannot change under its invoices
    expect(await code('marche_folders.save', owner, edit(folder, { customerId: otherCustomer }))).toBe('document_linked');

    // a full credit note cancels what it billed
    const line = await sql<string>(`SELECT id::text AS v FROM invoice_lines WHERE invoice_id = $1`, [loose]);
    const credit = (await data('credit_notes.create', owner, { clientEventId: randomUUID(), invoiceId: loose, lines: [{ invoiceLineId: line, qty: 1 }] })).id;
    await data('credit_notes.post', owner, { clientEventId: randomUUID(), creditNoteId: credit });
    expect((await get()).figures).toMatchObject({ billedCentimes: 360_000, owedCentimes: 0, payment: 'paid' });
    expect((await data<Invoices>('marche_folders.invoices', owner, { folderId: folder })).invoices.find((i) => i.id === loose)).toMatchObject({ state: 'credited', creditedCentimes: 12_000 });
    await data('marche_folders.file', owner, { folderId: folder, kind: 'invoice', id: loose, on: false });
    expect((await data<Invoices>('marche_folders.invoices', owner, { folderId: folder })).invoices.some((i) => i.id === loose)).toBe(false);
  });

  it('products: Fabrication orders and hand notes together; a note adds no cost', async () => {
    const owner = tok('owner');
    const run = (await data('runs.create', owner, { clientEventId: randomUUID(), productId: A.prod.product, quantity: 5 })).id;
    expect((await data<{ id: string }[]>('marche_folders.candidates', owner, { folderId: folder, kind: 'run' })).map((x) => x.id)).toEqual([run]);
    await data('marche_folders.file', owner, { folderId: folder, kind: 'run', id: run, on: true });
    const note = { itemId: null, label: 'Table élève', sku: 'T-01', qty: 12, unit: 'u', madeOn: today, unitCostCentimes: 40_000, status: 'finished', notes: 'Lot 1' };
    const { id } = await data('marche_folders.product_save', owner, { clientEventId: randomUUID(), folderId: folder, fields: note });
    let p = await data<Products>('marche_folders.products', owner, { folderId: folder });
    expect(p.find((x) => x.id === run)).toMatchObject({ source: 'run', label: 'P', qty: '5', status: 'in_production' });
    expect(p.find((x) => x.id === id)).toMatchObject({ source: 'note', label: 'Table élève', sku: 'T-01', qty: '12', unitCostCentimes: 40_000, notes: 'Lot 1' });
    expect((await get()).figures).toMatchObject({ itemsMade: '12', itemsUnderWay: '5', costCentimes: 90_000 });
    // someone who may not see costs changes the line: the unit cost stays, and is not shown to them
    await data('marche_folders.product_save', tok('ventes'), { clientEventId: randomUUID(), folderId: folder, productId: id, fields: { ...note, unitCostCentimes: 1, qty: 10.5, status: 'delivered' } });
    expect((await data<Products>('marche_folders.products', tok('ventes'), { folderId: folder })).find((x) => x.id === id)).toMatchObject({ unitCostCentimes: null, status: 'delivered' });
    p = await data<Products>('marche_folders.products', owner, { folderId: folder });
    expect(p.find((x) => x.id === id)).toMatchObject({ unitCostCentimes: 40_000, qty: '10.5' });
    expect(await code('marche_folders.product_save', owner, { clientEventId: randomUUID(), folderId: folder, fields: { ...note, madeOn: await day(2) } })).toBe('invalid_date');
    await data('marche_folders.product_remove', owner, { folderId: folder, productId: id });
    expect(await data<Products>('marche_folders.products', owner, { folderId: folder })).toHaveLength(1);
    await data('runs.cancel', owner, { runId: run, reason: 'Essai' });
    expect(await data<Products>('marche_folders.products', owner, { folderId: folder })).toHaveLength(0);
  });

  it('the list: figures, filters, sort, totals, clients', async () => {
    expect(await codes({})).toEqual(['D-001', 'D-002', 'D-003']);
    expect(await codes({ status: ['draft'] })).toEqual(['D-002']);
    expect(await codes({ payment: 'paid' })).toEqual(['D-001']);
    expect(await codes({ payment: 'none' })).toEqual(['D-002', 'D-003']);
    expect(await codes({ payment: 'unpaid' })).toEqual([]);
    expect(await codes({ customerId: otherCustomer })).toEqual(['D-002', 'D-003']);
    expect(await codes({ search: 'ibn sina' })).toEqual(['D-001']);
    expect(await codes({ search: '%' })).toEqual([]);
    expect(await codes({ from: await day(10) })).toEqual(['D-001', 'D-002']);
    expect(await codes({ to: await day(-5) })).toEqual(['D-001']);
    expect(await codes({ sort: 'value', dir: 'desc' })).toEqual(['D-001', 'D-003', 'D-002']);
    expect(await codes({ limit: 1, offset: 1 })).toEqual(['D-002']);
    const all = await list();
    expect(all).toMatchObject({ total: 3, canCreate: true, totals: { valueCentimes: 24_060_000, withoutValue: 1, billedCentimes: 360_000, receivedCentimes: 360_000, owedCentimes: 0, overdueCentimes: 0 } });
    expect(all.rows.find((r) => r.code === 'D-001')!.figures).toEqual((await get()).figures);
    expect(await data<{ id: string }[]>('marche_folders.clients', tok('owner'))).toHaveLength(2);
  });

  it('completed: closed to writing, reopened; cancelled needs the right; archived leaves the list and comes back', async () => {
    const owner = tok('owner');
    expect(await code('marche_folders.set_status', tok('ventes'), { folderId: folder, status: 'completed' })).toBe('forbidden_role');
    await data('marche_folders.set_status', owner, { folderId: folder, status: 'completed' });
    expect((await get()).can).toMatchObject({ edit: false, addExpense: false, addProduct: false, invoice: false, reopen: true, complete: false, cancel: false });
    expect(await code('marche_folders.add_expense', owner, expense({}))).toBe('project_closed');
    expect(await code('marche_folders.save', owner, edit(folder, { title: 'X' }))).toBe('project_closed');
    await data('marche_folders.set_status', owner, { folderId: folder, status: 'in_progress' });
    await data('marche_folders.archive', tok('ventes'), { folderId: folder, archived: true });
    expect(await codes({})).toEqual(['D-002', 'D-003']);
    expect(await codes({ archived: true })).toEqual(['D-001']);
    expect(await code('marche_folders.save', owner, edit(folder, { title: 'X' }))).toBe('project_closed');
    expect(await code('marche_folders.product_save', owner, { clientEventId: randomUUID(), folderId: folder, fields: { label: 'x', qty: 1, madeOn: today, status: 'finished' } })).toBe('project_closed');
    expect((await get()).figures.billedCentimes).toBe(360_000);
    await data('marche_folders.archive', tok('ventes'), { folderId: folder, archived: false });
    expect(await get()).toMatchObject({ status: 'in_progress', archived: false, title: 'Mobilier lycée Ibn Sina' });
    const gone = (await list({ search: 'D-003' })).rows[0]!.id;
    await data('marche_folders.set_status', owner, { folderId: gone, status: 'cancelled', reason: 'Client parti' });
    expect((await get(gone)).status).toBe('cancelled');
  });

  // Projets > Supprimer: the recycle bin takes an empty draft only
  const file = async (id: string, action: 'remove' | 'restore') => {
    const { filingVersion } = await data<{ filingVersion: number }>('projects.get', tok('owner'), { projectId: id });
    return code('projects.set_filing', tok('owner'), { clientEventId: randomUUID(), projectId: id, version: filingVersion, action });
  };

  it('a draft that holds a product or a filed invoice is not removed', async () => {
    const owner = tok('owner');
    const { id } = await create({ code: 'R-001', title: 'Brouillon', customerId: A.p.customer });
    const product = await data('marche_folders.product_save', owner, { clientEventId: randomUUID(), folderId: id, fields: { label: 'Banc', qty: 1, madeOn: today, status: 'finished' } });
    expect(await file(id, 'remove')).toBe('document_linked');
    await data('marche_folders.product_remove', owner, { folderId: id, productId: product.id });
    const inv = await invoice(10_000);
    await data('marche_folders.file', owner, { folderId: id, kind: 'invoice', id: inv, on: true });
    expect(await file(id, 'remove')).toBe('document_linked');
    await data('marche_folders.file', owner, { folderId: id, kind: 'invoice', id: inv, on: false });
    expect(await file(id, 'remove')).toBeUndefined();
    expect(await code('marche_folders.get', owner, { folderId: id })).toBe('not_found');
  });

  it('a removed draft frees its reference; restored, it takes it back, or the next free one', async () => {
    const draft = (title: string) => create({ code: 'R-002', title, customerId: otherCustomer });
    const { id } = await draft('Premier');
    expect(await file(id, 'remove')).toBeUndefined();
    expect(await file(id, 'restore')).toBeUndefined();
    expect((await get(id)).code).toBe('R-002');
    expect(await file(id, 'remove')).toBeUndefined();
    const second = await draft('Deuxième');
    expect(await file(id, 'restore')).toBeUndefined();
    expect(await get(id)).toMatchObject({ code: 'R-002 (2)', title: 'Premier', status: 'draft' });
    expect((await get(second.id)).code).toBe('R-002');
    // still one folder for each reference
    expect(await code('marche_folders.save', tok('ventes'), edit(id, { code: 'R-002' }))).toBe('duplicate_document');
  });
});

describe('the folder of a contract', () => {
  it('exists by itself; the contract gives the reference, client, dates, value and state', async () => {
    const contract = (
      await data('contracts.create', tok('ventes'), {
        clientEventId: randomUUID(), number: 'M-77', object: 'Mur de soutènement', nature: 'travaux', clientKind: 'public', customerId: A.p.customer, approvalNotifiedOn: '2026-01-05', executionDays: 90,
        lines: [{ kind: 'prix', priceNo: '1', designation: 'Béton', unit: 'm3', quantity: 10, unitPriceCentimes: 100_000, vatRateBp: 2000 }],
      })
    ).id;
    const row = (await list({ search: 'M-77' })).rows[0]!;
    expect(row).toMatchObject({ code: 'M-77', title: 'Mur de soutènement', customerId: A.p.customer, status: 'in_progress', valueCentimes: 1_200_000, contractId: contract, startOn: '2026-01-05' });
    expect((await get(row.id)).can).toMatchObject({ edit: true, start: false, complete: false, cancel: false, reopen: false });
    expect(await code('marche_folders.save', tok('ventes'), edit(row.id, { valueCentimes: 1 }))).toBe('document_linked');
    expect(await code('marche_folders.set_status', tok('owner'), { folderId: row.id, status: 'cancelled', reason: 'x' })).toBe('invalid_transition');
    await data('marche_folders.save', tok('ventes'), edit(row.id, { title: 'Mur nord', notes: 'Accès par la piste' }));
    expect(await get(row.id)).toMatchObject({ code: 'M-77', title: 'Mur nord', notes: 'Accès par la piste', valueCentimes: 1_200_000 });
    // its number is a reference like the others
    expect(await code('marche_folders.save', tok('ventes'), { clientEventId: randomUUID(), fields: { code: 'M-77', title: 'X', customerId: A.p.customer } })).toBe('duplicate_document');
    // billing and spending in it work like in any folder
    await invoice(1_000, { projectId: row.id });
    await confirm((await data('marche_folders.add_expense', tok('owner'), expense({}, row.id))).id);
    expect((await get(row.id)).figures).toMatchObject({ billedCentimes: 1_200, owedCentimes: 1_200, costCentimes: 10_000, payment: 'unpaid' });
    await data('contracts.set_status', tok('ventes'), { contractId: contract, status: 'resilie', note: 'Résiliation' });
    expect((await get(row.id)).status).toBe('cancelled');
  });
});

describe('who sees what', () => {
  it('a figure without its right is absent; another company finds nothing', async () => {
    const v = await get(folder, 'ventes');
    expect(v.figures).toMatchObject({ billedCentimes: 360_000, costCentimes: null, resultCentimes: null, resultBp: null, receivedBasisCentimes: null });
    expect(v.costKinds).toBeNull();
    expect(await code('marche_folders.expenses', tok('ventes'), { folderId: folder })).toBe('forbidden_role');
    // the checker sees the invoices, not the payments
    const c = await get(folder, 'checker');
    expect(c.figures).toMatchObject({ billedCentimes: 360_000, receivedCentimes: null, owedCentimes: null, payment: null });
    expect(c.can).toMatchObject({ edit: false, addExpense: false, invoice: false, archive: false });
    const inv = await data<Invoices>('marche_folders.invoices', tok('checker'), { folderId: folder });
    expect(inv.payments).toBeNull();
    expect(inv.invoices.every((i) => i.receivedCentimes === null && ['draft', 'sent'].includes(i.state))).toBe(true);
    expect((await list({}, 'checker')).totals).toMatchObject({ receivedCentimes: null, owedCentimes: null });
    expect(await code('marche_folders.list', tok('checker'), { payment: 'overdue' })).toBe('forbidden_role');
    expect(await code('marche_folders.save', tok('checker'), edit(folder, { title: 'X' }))).toBe('forbidden_role');
    expect(await code('marche_folders.list', tok('driver'), {})).toBe('forbidden_role');

    const b = tok('owner', B);
    expect((await data<List>('marche_folders.list', b, {})).total).toBe(0);
    for (const name of ['get', 'expenses', 'products', 'invoices']) expect(await code(`marche_folders.${name}`, b, { folderId: folder })).toBe('not_found');
    expect(await code('marche_folders.archive', b, { folderId: folder, archived: true })).toBe('not_found');
    expect(await code('marche_folders.file', b, { folderId: folder, kind: 'invoice', id: randomUUID(), on: true })).toBe('not_found');
  });
});
