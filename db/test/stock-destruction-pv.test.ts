import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let company: InvoicingCo;
const admin = <T extends object>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const owner = <T extends object>(sql: string, params: unknown[] = []) => t.asUser(company.as('owner'), (q) => q<T>(sql, params));
const scrap = `SELECT app.scrap_stock_once($1, $2, $3, NULL, $4::numeric, $5, $6, $7, $8::date, $9::uuid)::text AS id`;

beforeAll(async () => {
  t = await createTestDb();
  company = await seedInvoicing(t, 'Atelier destruction');
  await ledgerOn(t, company.co.companyId);
  await admin("UPDATE public.ledger_settings SET stock_posting = 'per_move' WHERE company_id = $1", [company.co.companyId]);
});
afterAll(async () => {
  await t.db.close();
});

it('requires all evidence and books one valued withdrawal, rolling back unsuccessful attempts', async () => {
  const item = company.cat.wood;
  const site = company.cat.warehouse;
  const event = randomUUID();
  const scan = randomUUID();
  const data: unknown[] = [event, item, site, 3, 'Rebut selon le PV', 'destruction', 'PV-420', '2026-01-04', scan];
  const costs = async () => (await admin<{ qty: string; value: string }>(
    'SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1', [item],
  ))[0];
  await owner(`SELECT app.register_file($1, 'stock_destruction', 'image/png', 30, repeat('a', 64))`, [scan]);
  await owner(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 2, 701, 'test', NULL)`, [item, site]);

  for (const index of [6, 7, 8]) {
    const incomplete = [...data];
    incomplete[index] = null;
    await expect(owner(scrap, incomplete)).rejects.toThrow(/invalid_event/);
  }
  await expect(owner(scrap, [...data.slice(0, 6), '\t\n', ...data.slice(7)])).rejects.toThrow(/invalid_event/);
  await expect(owner(scrap, [...data.slice(0, 7), 'infinity', scan])).rejects.toThrow(/invalid_event/);
  await expect(owner(scrap, data)).rejects.toThrow(/insufficient_stock/);
  expect(await costs()).toEqual({ qty: '2.000', value: '701' });
  expect(await admin('SELECT * FROM public.stock_destruction_evidence WHERE company_id = $1', [company.co.companyId])).toHaveLength(0);
  expect(await admin('SELECT result_id FROM public.client_events WHERE client_event_id = $1', [event])).toHaveLength(0);

  await owner(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 2, 1300, 'test', NULL)`, [item, site]);
  const result = await owner<{ id: string }>(scrap, data);
  const movement = result[0]!.id;
  expect(await owner(scrap, data)).toEqual(result);
  expect(await costs()).toEqual({ qty: '1.000', value: '500' });
  expect(await admin(
    `SELECT qty_base::text AS qty, value_centimes::text AS value, vat_centimes::text AS vat, movement_type AS type
       FROM public.stock_movements WHERE id = $1`, [movement],
  )).toEqual([{ qty: '-3.000', value: '-1501', vat: '0', type: 'adjustment' }]);
  expect(await admin(
    `SELECT a.code, l.debit_centimes::text AS debit, l.credit_centimes::text AS credit
       FROM public.ledger_entries e
       JOIN public.ledger_lines l ON l.entry_id = e.id
       JOIN public.ledger_accounts a ON a.id = l.account_id
      WHERE e.company_id = $1 AND e.source_type = 'stock_movement' AND e.source_id = $2
      ORDER BY a.code`, [company.co.companyId, movement],
  )).toEqual([{ code: '3111', debit: '0', credit: '1501' }, { code: '6114', debit: '1501', credit: '0' }]);
  await expect(owner('SELECT app.reverse_stock_movement_once($1, $2, $3)', [randomUUID(), movement, 'Erroné'])).rejects.toThrow(/invalid_movement/);
  await expect(owner(
    `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'adjustment', -1, NULL, 'stock_destruction', $3)`,
    [item, site, event],
  )).rejects.toThrow(/invalid_movement/);
  await expect(admin('UPDATE stock_destruction_evidence SET pv_number = $2 WHERE movement_id = $1', [movement, 'REPLACE'])).rejects.toThrow(/immutable_row/);
  await expect(admin('DELETE FROM public.files WHERE id = $1', [scan])).rejects.toThrow(/foreign key/);
  expect(await owner(
    `SELECT pv_number, pv_date::text, scan_file_id FROM public.stock_destruction_evidence WHERE movement_id = $1`, [movement],
  )).toEqual([{ pv_number: 'PV-420', pv_date: '2026-01-04', scan_file_id: scan }]);
  await expectLedgerClean(t, company.as('owner'));
});

it('replays legacy quarantine events with no PV and preserves total on-hand', async () => {
  const item = company.cat.screw;
  const site = company.cat.warehouse;
  const event = randomUUID();
  await owner(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 3, 300, 'test', NULL)`, [item, site]);
  const input = [event, item, site, 1, 'Endommagé'];
  const saved = await owner(`SELECT app.scrap_stock_once($1, $2, $3, NULL, $4::numeric, $5)::text AS id`, input);
  expect(await owner(scrap, [...input, 'quarantine', null, null, null])).toEqual(saved);
  expect(await admin(
    'SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1', [item],
  )).toEqual([{ qty: '3.000', value: '300' }]);
});
