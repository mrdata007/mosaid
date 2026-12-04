import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { writeXlsx } from '../../api/src/imports/xlsx-write';
import { json, op, post, webHeaders } from './browser';
import { savePrivate } from './hunt-company';

export const previous = { invoice: 41, credit_note: 8 } as const;
export async function importOpening(owner: Page, dir: string, customer: string, supplier: string, item: string, date: string) {
  async function load(target: string, rows: string[][], options: object = {}, excel = false) {
    const jobId = randomUUID();
    const filename = target + (excel ? '.xlsx' : '.csv');
    const bytes = excel ? writeXlsx([{ name: 'Clients', rows }]) : Buffer.from('\uFEFF' + rows.map(row => row.join(';')).join('\r\n') + '\r\n');
    savePrivate(dir, filename, bytes);
    const upload = await owner.request.post('/v1/imports', { params: { id: jobId, target, name: filename },
      headers: { ...webHeaders, 'content-type': 'application/octet-stream' }, data: bytes });
    const parsed = await json<{ missing: string[]; suggested: Record<string, number> }>(upload, 'Upload ' + filename);
    expect(parsed.missing).toEqual([]);
    const { mappingHash } = await op<{ mappingHash: string }>(owner, 'imports.set_mapping', { jobId, mapping: parsed.suggested, options });
    const path = '/v1/imports/' + jobId;
    expect(await post(owner, path + '/check', { fromRow: 0 }), filename).toMatchObject({ done: true, counts: { ok: 1 } });
    expect(await post(owner, path + '/run', { fromRow: 0, mappingHash }), filename).toMatchObject({ done: true, counts: { created: 1 } });
  }
  await load('customers', [['Nom', 'Ville', 'Adresse', 'ICE'], [customer, 'Rabat', '2 rue fictive', '000000000042017']], {}, true);
  await load('suppliers', [['Nom', 'Ville'], [supplier, 'Rabat']]);
  await load('items', [['Code', 'Désignation', 'Unité'], ['R4-01', item, 'piece']], { createMissingUnits: true });
  const header = ['N° de facture', 'Client', 'Date', 'Échéance', 'Reste à payer'];
  await load('customer_open_items', [header, [`INV/${date.slice(0, 4)}/00041`, customer, date, date, '125,50']],
    { cutoverDate: date, expectedTotalCentimes: 12550 });
  await load('supplier_open_items', [[...header.slice(0, 1), 'Fournisseur', ...header.slice(2)],
    ['FOU-R4-08', supplier, date, date, '73,25']], { cutoverDate: date, expectedTotalCentimes: 7325 });
  for (const [kind, total] of [['receivables', 12550], ['payables', 7325]] as const) {
    const balances = await op<{ totalOpenCentimes: number }[]>(owner, kind + '.aging');
    expect(balances.map(r => r.totalOpenCentimes)).toEqual([total]);
  }
  savePrivate(dir, 'series.csv', ['series;year;lastNumber', ...Object.entries(previous).map(([kind, last]) =>
    [kind, date.slice(0, 4), last].join(';'))].join('\r\n') + '\r\n');
  for (const [kind, last] of Object.entries(previous)) {
    expect(await op(owner, 'company.set_invoice_start_number', { year: Number(date.slice(0, 4)), kind, nextNumber: last + 1 }))
      .toMatchObject({ warning: null, displayNumber: expect.stringContaining(String(last + 1)) });
  }
  const clients = await op<{ rows: { id: string }[]; total: number }>(owner, 'customers.list', { search: { field: 'name', text: customer } });
  expect(clients.total).toBe(1);
  return clients.rows[0]!.id;
}
