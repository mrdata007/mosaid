// Wave 1 Group E API end-to-end tests:
// - BUG-007: POST /v1/op/timesheets.log with employeeId: null succeeds for an unlinked Owner (no 404).
// - BUG-020: POST /v1/op/payments.record with method: 'cash', cashRegisterId: null works for Finance & Ventes.
// - BUG-046: quotes.create preserves listPriceCentimes + discountBp and quote PDF prints Rem. % + gross price.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let dir: string;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
async function op<T = unknown>(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: T; code?: string } };
}

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  const pieces: string[] = [];
  for (const m of s.matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) {
      const bytes = Buffer.from(h[1]!, 'hex');
      for (const b of bytes) piece += WIN.get(b) ?? String.fromCharCode(b);
    }
    pieces.push(piece);
  }
  return pieces.join('\n');
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Wave1E API');
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-wave1e-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('Wave 1 Group E API flows', () => {
  it('BUG-007: Owner without an employees row logs task timesheet via POST /v1/op/timesheets.log -> 200', async () => {
    const owner = tok(L, 'owner');
    const proj = await op<{ id: string }>('projects.create', owner, { clientEventId: randomUUID(), name: 'Annexe Test' });
    expect(proj.status).toBe(200);
    const task = await op<{ id: string }>('tasks.create', owner, {
      clientEventId: randomUUID(),
      projectId: proj.body.data!.id,
      title: 'Découpe alu',
    });
    expect(task.status).toBe(200);

    const logged = await op<{ id: string }>('timesheets.log', owner, {
      clientEventId: randomUUID(),
      employeeId: null,
      projectId: proj.body.data!.id,
      taskId: task.body.data!.id,
      workDate: '2026-03-03',
      minutes: 210,
      note: 'Découpe profilés aluminium lot 1',
    });
    expect(logged.status).toBe(200);
    expect(logged.body.data?.id).toMatch(/^[0-9a-f-]{36}$/);

    const list = await op<{ rows: { id: string; minutes: number }[]; totals: { minutes: number } }>('timesheets.list', owner, {
      taskId: task.body.data!.id,
    });
    expect(list.status).toBe(200);
    expect(list.body.data?.rows).toEqual([expect.objectContaining({ id: logged.body.data!.id, minutes: 210, costPending: true })]);
    expect(list.body.data?.totals.minutes).toBe(210);
  });

  it('HR receives a conflict when reactivating the original employee after the first Moi entry', async () => {
    const owner = tok(L, 'owner'), member = tok(L, 'production');
    const created = await op<{ id: string }>('workers.save', owner, {
      displayName: 'Fiche RH', facePhotoPath: 'placeholder:face',
    });
    expect(created.status).toBe(200);
    const id = created.body.data!.id;
    expect((await op('employees.save', owner, { id, userId: L.co.userIds.production })).status).toBe(200);
    expect((await op('workers.save', owner, { id, active: false })).status).toBe(200);
    const project = await op<{ id: string }>('projects.create', owner, { clientEventId: randomUUID(), name: 'Réactivation RH' });
    expect(project.status).toBe(200);
    const log = () => op('timesheets.log', member, {
      clientEventId: randomUUID(), employeeId: null, projectId: project.body.data!.id,
      workDate: '2026-03-03', minutes: 30, note: 'Moi',
    });
    expect((await log()).status).toBe(200);
    expect(await op('workers.save', owner, { id, active: true }))
      .toMatchObject({ status: 409, body: { code: 'employee_already_active' } });
    expect((await log()).status).toBe(200);
  });

  it('BUG-020: customer cash payment works with 0 registers for Finance and Ventes and updates dashboard cashCentimes', async () => {
    const fin = tok(L, 'finance');
    const ventes = tok(L, 'ventes');

    const stale = await op('payments.record', tok(L, 'finance', false), {
      clientEventId: randomUUID(), customerId: L.p.customer, method: 'cash', amountCentimes: 100, paidOn: '2026-03-05',
    });
    expect(stale.body.code).toBe('pin_required');
    expect(await t.db.query('SELECT id FROM cash_registers WHERE company_id=$1', [L.co.companyId])).toEqual([]);
    const p1 = await op<{ id: string }>('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'cash',
      amountCentimes: 120_000,
      paidOn: '2026-03-05',
      cashRegisterId: null,
      allocations: [],
    });
    expect(p1.status).toBe(200);

    const p2 = await op<{ id: string }>('payments.record', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'cash',
      amountCentimes: 30_000,
      paidOn: '2026-03-05',
      cashRegisterId: null,
      allocations: [],
    });
    expect(p2.status).toBe(200);

    const dash = await op<{ cash: { cashCentimes: number } | null }>('accounting.dashboard', fin, {});
    expect(dash.status).toBe(200);
    expect(dash.body.data?.cash?.cashCentimes).toBe(150_000);
  });

  it('BUG-046: quote keeps typed Rem.% and gross listPriceCentimes on quotes.get and prints Rem. % on PDF', async () => {
    const owner = tok(L, 'owner');
    const created = await op<{ id: string }>('quotes.create', owner, {
      customerId: L.p.customer,
      lines: [
        { description: 'Profilé aluminium', qty: 2, unitPriceCentimes: 40500, listPriceCentimes: 45000, discountBp: 1000, vatRateBp: 2000 },
        { description: 'Vitrage', qty: 3, unitPriceCentimes: 30400, listPriceCentimes: 32000, discountBp: 500, vatRateBp: 2000 },
      ],
    });
    expect(created.status).toBe(200);
    const quoteId = created.body.data!.id;

    const fetched = await op<{ lines: { unitPriceCentimes: number; listPriceCentimes: number | null; discountBp: number | null }[] }>('quotes.get', owner, { quoteId });
    expect(fetched.status).toBe(200);
    expect(fetched.body.data?.lines.map((l) => [l.unitPriceCentimes, l.listPriceCentimes, l.discountBp])).toEqual([
      [40500, 45000, 1000],
      [30400, 32000, 500],
    ]);

    const pdfRes = await app.inject({ method: 'POST', url: `/v1/documents/quote/${quoteId}/pdf`, headers: bearer(owner) });
    expect(pdfRes.statusCode).toBe(200);
    const { fileId } = pdfRes.json() as { fileId: string };
    const getRes = await app.inject({ method: 'GET', url: `/v1/files/${fileId}`, headers: bearer(owner) });
    expect(getRes.statusCode).toBe(200);
    const text = pdfText(getRes.rawPayload);
    expect(text).toContain('Rem. %');
    expect(text).toContain('450,00');
    expect(text).toContain('10 %');
    expect(text).toContain('320,00');
    expect(text).toContain('5 %');
  });
});

it.each([false, true])('stores both typed discounts and prints their list prices in the quote VAT basis (TTC = %s)', async (inclusive) => {
  const customer = L.p.customer;
  const write = async <T,>(sql: string, args: unknown[] = []) =>
    (await t.asUser(L.as('owner'), q => q<{v:T}>(sql, args)))[0]!.v;
  await write('SELECT app.set_company_prices_include_vat($1) AS v', [inclusive]);
  const item = await write<string>('SELECT app.save_item($1::jsonb) AS v', [{
    name: 'Profil ' + (inclusive ? 'TTC' : 'HT'), base_unit_id: L.cat.piece, sale_price_centimes: 10000, sale_vat_rate_bp: 2000,
  }]);
  const list = await write<string>('SELECT app.save_price_list($1::jsonb) AS v', [{
    name: inclusive ? 'Tarif TTC' : 'Tarif HT', is_default: true,
  }]);
  await write('SELECT app.save_price_list_rule($1::jsonb) AS v', [{price_list_id:list, item_id:item, fixed_price_centimes:10000}]);
  const owner = tok(L, 'owner');
  const created = await op<{id:string}>('quotes.create', owner, {customerId: customer, lines: [
    {itemId:item, qty:1, unitPriceCentimes:10000, listPriceCentimes:12500, discountBp:2000, priceSource:'manual', vatRateBp:2000},
    {itemId:item, qty:1, unitPriceCentimes:12000, listPriceCentimes:15000, discountBp:2000, priceSource:'manual', vatRateBp:2000},
    {itemId:item, qty:1, unitPriceCentimes:10000, listPriceCentimes:10000, priceSource:'catalog', vatRateBp:2000},
  ]});
  expect(created.status).toBe(200);
  const quoteId = created.body.data!.id;
  const fetched = await op<{pricesIncludeVat:boolean;lines:unknown[]}>('quotes.get',owner,{quoteId});
  expect(fetched.body.data).toMatchObject({pricesIncludeVat:inclusive,lines:[
    {unitPriceCentimes:10000,listPriceCentimes:12500,discountBp:2000,priceRuleId:null,priceSource:'manual',
      htCentimes:inclusive?8333:10000,vatCentimes:inclusive?1667:2000,ttcCentimes:inclusive?10000:12000},
    {unitPriceCentimes:12000,listPriceCentimes:15000,discountBp:2000,priceRuleId:null,priceSource:'manual',
      // W3-A4: VAT once per rate on new quotes; in TTC mode the per-rate total (round(32000 x 20/120) = 5333) is
      // 1 centime below the line roundings (1667 + 2000 + 1667), taken from the biggest line (primary DESC)
      htCentimes:inclusive?10001:12000,vatCentimes:inclusive?1999:2400,ttcCentimes:inclusive?12000:14400},
    {unitPriceCentimes:10000,listPriceCentimes:10000,discountBp:null,priceRuleId:null,priceSource:'catalog'},
  ]});
  const confirmed = await op<{ orderId: string }>('quotes.confirm', owner, { quoteId });
  expect(confirmed.status).toBe(200);
  const order = await op<{ lines: unknown[] }>('orders.get', owner, { orderId: confirmed.body.data!.orderId });
  expect(order.body.data?.lines).toMatchObject([
    { priceSource: 'manual', listPriceCentimes: 12500, discountBp: 2000, priceRuleId: null },
    { priceSource: 'manual', listPriceCentimes: 15000, discountBp: 2000, priceRuleId: null },
    { priceSource: 'catalog' },
  ]);
  const pdf = await app.inject({method:'POST',url:'/v1/documents/quote/'+quoteId+'/pdf',headers:bearer(owner)});
  expect(pdf.statusCode).toBe(200);
  const file = await app.inject({method:'GET',url:'/v1/files/'+pdf.json().fileId,headers:bearer(owner)});
  const printed = pdfText(file.rawPayload);
  expect(printed).toContain('Rem. %');
  expect(printed).toContain('125,00');
  expect(printed).toContain('150,00');
  expect(printed.match(/20 %/g)?.length).toBeGreaterThanOrEqual(2);
});

it.each([false, true])('reprices a saved quote in its original VAT mode (TTC = %s) after the company switches', async (inclusive) => {
  const owner = tok(L, 'owner');
  const customerId = L.p.customer;
  const call = async <T,>(name: string, payload: object) => {
    const res = await op<T>(name, owner, payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data!;
  };
  const setVat = (mode: boolean) => t.asUser(L.as('owner'), q => q('SELECT app.set_company_prices_include_vat($1)', [mode]));
  await setVat(false);
  const { id: itemId } = await call<{ id: string }>('items.save', {
    name: 'Catalogue ' + (inclusive ? 'TTC' : 'HT'), baseUnitId: L.cat.piece, salePriceCentimes: 10000, saleVatRateBp: 2000,
  });
  const { id: priceListId } = await call<{ id: string }>('price_lists.save', { name: 'Grossiste ' + inclusive, isDefault: true });
  const { id: rule } = await call<{ id: string }>('price_list_rules.save', { priceListId, itemId, minQty: 10, discountBp: 1000 });
  await setVat(inclusive);
  const { id: quoteId } = await call<{ id: string }>('quotes.create', { customerId, lines: [{ itemId, qty: 1, vatRateBp: 2000 }] });
  await setVat(!inclusive);
  const saved = await call<{ pricesIncludeVat: boolean }>('quotes.get', { quoteId });
  expect(saved).toMatchObject({ pricesIncludeVat: inclusive, htCentimes: 10000, ttcCentimes: 12000,
    lines: [{ unitPriceCentimes: inclusive ? 12000 : 10000, priceSource: 'catalog' }] });
  const request = { customerId, lines: [{ itemId, qty: 10 }] };
  const current = await call('prices.for_line', request);
  expect(current).toMatchObject({ lines: [{ priceCentimes: inclusive ? 9000 : 10800, priceRuleId: rule }] });
  const answer = await call<{ lines: { priceCentimes: number; listPriceCentimes: number; priceRuleId: string; discountBp: number }[] }>(
    'prices.for_line', { ...request, pricesIncludeVat: saved.pricesIncludeVat });
  const p = answer.lines[0]!;
  expect(p).toMatchObject({ priceCentimes: inclusive ? 10800 : 9000, priceRuleId: rule, discountBp: 1000 });
  await call('quotes.update', { quoteId, lines: [{ itemId, qty: 10, vatRateBp: 2000, unitPriceCentimes: p.priceCentimes,
    listPriceCentimes: p.listPriceCentimes, priceRuleId: p.priceRuleId, discountBp: p.discountBp, priceSource: 'rule' }] });
  const totals = { htCentimes: 90000, vatCentimes: 18000, ttcCentimes: 108000 };
  const line = { ...totals, priceSource: 'rule', priceRuleId: rule, discountBp: 1000, unitPriceCentimes: p.priceCentimes };
  expect(await call('quotes.get', { quoteId })).toMatchObject({ ...totals, pricesIncludeVat: inclusive, lines: [line] });
  if (inclusive) await call('quotes.send', { quoteId });
  const { orderId } = await call<{ orderId: string }>(inclusive ? 'quotes.accept' : 'quotes.confirm', { quoteId });
  expect(await call('orders.get', { orderId })).toMatchObject({ ...totals, lines: [line] });
});

describe('saved quote price sources', () => {
  type QuoteLine = { quoteLineId: string; priceSource: string; priceRuleId: string | null; unitPriceCentimes: number };
  const call = async <T,>(name: string, payload: object) => {
    const res = await op<T>(name, tok(L, 'owner'), payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data!;
  };

  // The 100 DH rule changes after the quote is saved. Its separate ten-unit rule still gives 90 DH HT.
  async function revisedQuote(name: string, withCatalog = true) {
    const mode = (incl: boolean) => t.asUser(L.as('owner'), q => q('SELECT app.set_company_prices_include_vat($1)', [incl]));
    await mode(false);
    const customerId = L.p.customer;
    const { id: itemId } = await call<{ id: string }>('items.save', {
      name, baseUnitId: L.cat.piece, salePriceCentimes: 10000, saleVatRateBp: 2000,
    });
    const { id: priceListId } = await call<{ id: string }>('price_lists.save', { name, isDefault: true });
    const { id: firstRule } = await call<{ id: string }>('price_list_rules.save', { priceListId, itemId, minQty: 1, fixedPriceCentimes: 10000 });
    const { id: tenRule } = await call<{ id: string }>('price_list_rules.save', { priceListId, itemId, minQty: 10, discountBp: 1000 });

    const item = { itemId, qty: 1, vatRateBp: 2000 };
    const accepted = { ...item, unitPriceCentimes: 10000, priceSource: 'rule', priceRuleId: firstRule };
    const { id: quoteId } = await call<{ id: string }>('quotes.create', { customerId, lines: withCatalog ? [accepted, item] : [accepted] });
    const read = () => call<{ lines: QuoteLine[]; validUntil: string | null }>('quotes.get', { quoteId });
    const { lines } = await read();
    expect(lines.map(l => l.priceSource)).toEqual(withCatalog ? ['rule', 'catalog'] : ['rule']);
    expect(lines[0]!.priceRuleId).toBe(firstRule);
    await call('price_list_rules.save', { id: firstRule, fixedPriceCentimes: 10500 });
    await mode(true);
    return { quoteId, customerId, item, firstRule, tenRule, lines, read };
  }

  it('saving only the expiry preserves both automatic sources and all quoted amounts', async () => {
    const q = await revisedQuote('Expiration');
    await call('quotes.update', { quoteId: q.quoteId, validUntil: '2027-06-01' });
    expect(await q.read()).toMatchObject({ validUntil: '2027-06-01', lines: q.lines });
  });

  it('posting a customer note in chatter leaves catalog and rule lines untouched', async () => {
    const q = await revisedQuote('Note client');
    for (const ref of [{ recordType: 'customer', recordId: q.customerId }, { recordType: 'quote', recordId: q.quoteId }]) {
      const body = 'Livraison le matin';
      await call('notes.post', { ...ref, body, clientEventId: randomUUID() });
      expect(await call('chatter.thread', { ...ref, q: body })).toMatchObject({ items: [expect.objectContaining({ kind: 'note', body })] });
      expect((await q.read()).lines).toEqual(q.lines);
    }
  });

  it('editing payment terms on the customer card leaves catalog and rule lines untouched', async () => {
    const q = await revisedQuote('Conditions de paiement');
    await call('customers.update', { customerId: q.customerId, fields: { paymentTermsDays: 60 } });
    expect(await call('customers.get', { customerId: q.customerId })).toMatchObject({ paymentTermsDays: 60 });
    expect((await q.read()).lines).toEqual(q.lines);
  });

  it('after the rule revision, VAT switch and expiry save, reopening at ten units gives 900 HT and 1080 TTC', async () => {
    const q = await revisedQuote('Tarif révisé', false);
    // Older clients send all lines on a date edit, including the price and the formerly valid rule.
    await call('quotes.update', { quoteId: q.quoteId, validUntil: '2027-06-01', lines: [
      { ...q.item, unitPriceCentimes: 10000, priceRuleId: q.firstRule, priceSource: 'rule' },
    ] });
    const reopened = await q.read();
    expect(reopened).toMatchObject({ validUntil: '2027-06-01', lines: q.lines });
    await call('quotes.update', { quoteId: q.quoteId, validUntil: reopened.validUntil, lines: [
      { ...q.item, quoteLineId: reopened.lines[0]!.quoteLineId, qty: 10 },
    ] });
    expect(await q.read()).toMatchObject({ pricesIncludeVat: false, htCentimes: 90000, vatCentimes: 18000, ttcCentimes: 108000,
      lines: [{ unitPriceCentimes: 9000, priceSource: 'rule', priceRuleId: q.tenRule, discountBp: 1000 }] });
  });

  it('a proposal recomputed for a catalog line changes the amount and rule while retaining its stored source', async () => {
    const q = await revisedQuote('Recalcul du catalogue');
    const quoteLineId = q.lines[1]!.quoteLineId;
    await call('quotes.update', { quoteId: q.quoteId, lines: [{ ...q.item, quoteLineId, qty: 10 }] });
    expect((await q.read()).lines).toMatchObject([{ quoteLineId, priceSource: 'catalog', priceRuleId: q.tenRule, htCentimes: 90000 }]);

    const unknown = await op('quotes.update', tok(L, 'owner'), { quoteId: q.quoteId, lines: [{ ...q.item, quoteLineId: q.lines[0]!.quoteLineId }] });
    expect(unknown).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect((await q.read()).lines).toMatchObject([{ quoteLineId, priceSource: 'catalog', htCentimes: 90000 }]);
  });

  it('a changed unit price is manual even when the edit echoes the saved rule id', async () => {
    const q = await revisedQuote('Prix saisi', false);
    const { quoteLineId, priceRuleId } = q.lines[0]!;
    // The typed price also happens to match the revised rule.
    const typed = { unitPriceCentimes: 10500, priceSource: 'manual', priceRuleId: null };
    await call('quotes.update', { quoteId: q.quoteId, lines: [
      { ...q.item, quoteLineId, unitPriceCentimes: typed.unitPriceCentimes, priceRuleId },
    ] });
    expect((await q.read()).lines).toMatchObject([{ quoteLineId, ...typed }]);

    await call('quotes.update', { quoteId: q.quoteId, lines: [{ ...q.item, quoteLineId, qty: 10 }] });
    const { orderId } = await call<{ orderId: string }>('quotes.confirm', { quoteId: q.quoteId });
    expect(await call('orders.get', { orderId })).toMatchObject({ lines: [{ ...typed, htCentimes: 105000 }] });
  });

  it('a legacy edit keeps duplicate item lines in position when their prices coincide', async () => {
    const q = await revisedQuote('Prix par position', false);
    const ruleLineId = q.lines[0]!.quoteLineId;
    await call('quotes.update', { quoteId: q.quoteId, lines: [
      { ...q.item, quoteLineId: null, description: 'Prix négocié', unitPriceCentimes: 12000 },
      { ...q.item, quoteLineId: ruleLineId, description: 'Tarif' },
    ] });
    const manual = (await q.read()).lines[0]!;
    expect(manual).toMatchObject({ unitPriceCentimes: 12000, priceSource: 'manual' });

    const line = { ...q.item, description: 'Tarif', unitPriceCentimes: 10000 };
    await call('quotes.update', { quoteId: q.quoteId, lines: [line, line] });
    const manualPrice = { position: 1, unitPriceCentimes: 10000, priceSource: 'manual', priceRuleId: null };
    const rulePrice = { position: 2, unitPriceCentimes: 10000, priceSource: 'rule', priceRuleId: q.firstRule };
    expect((await q.read()).lines).toMatchObject([
      { ...manualPrice, quoteLineId: manual.quoteLineId }, { ...rulePrice, quoteLineId: ruleLineId },
    ]);
    const { orderId } = await call<{ orderId: string }>('quotes.confirm', { quoteId: q.quoteId });
    expect(await call('orders.get', { orderId })).toMatchObject({ lines: [manualPrice, rulePrice] });
  });

  it('reordering two lines of the same item and typing a discount on one preserves the other line', async () => {
    const q = await revisedQuote('Remise sur une autre ligne');
    const [rule, catalog] = q.lines as [QuoteLine, QuoteLine];
    await call('quotes.update', { quoteId: q.quoteId, lines: [
      { ...q.item, quoteLineId: catalog.quoteLineId, unitPriceCentimes: 12000, listPriceCentimes: 15000, discountBp: 2000 },
      { ...q.item, quoteLineId: rule.quoteLineId, unitPriceCentimes: 10000, description: 'Même tarif' },
    ] });
    expect((await q.read()).lines).toMatchObject([
      { quoteLineId: catalog.quoteLineId, priceSource: 'manual', priceRuleId: null, listPriceCentimes: 15000, discountBp: 2000 },
      { quoteLineId: rule.quoteLineId, priceSource: 'rule', priceRuleId: q.firstRule, description: 'Même tarif' },
    ]);
    // A server-side recompute without an explicit source retains each origin.
    await call('quotes.update', { quoteId: q.quoteId, lines: [
      { ...q.item, quoteLineId: catalog.quoteLineId, qty: 10 }, { ...q.item, quoteLineId: rule.quoteLineId, qty: 10 },
    ] });
    expect((await q.read()).lines).toMatchObject([
      { priceSource: 'manual', htCentimes: 120000 }, { priceSource: 'rule', htCentimes: 90000 },
    ]);
  });
});
