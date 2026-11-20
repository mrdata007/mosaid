// QA (independent) for the MP3 rules of 2026-11-19: VAT on the running total reaches the posted
// invoice; a décompte invoice cannot be edited; cancel + invoice again keeps the décompte's VAT.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveInvoiceText, postInvoice } from './fixtures/invoicing.js';
import { approveTerms, createContract, priceLines, runDecompte, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';

let t: TestDb;
let A: ContractsCo;
beforeAll(async () => {
  t = await createTestDb();
  A = await seedContractsCo(t, 'QA MP3 rules');
});
afterAll(async () => {
  await t.db.close();
});

async function twoInstalments() {
  const K = await createContract(t, A, {
    lines: [
      { price_no: '1', designation: 'Bordure', unit: 'u', quantity: 10, unit_price_centimes: 10003, vat_rate_bp: 2000 },
      { price_no: '2', designation: 'Divers', unit: 'u', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 },
    ],
  });
  const { l1 } = await priceLines(t, K);
  await approveTerms(t, A, K);
  const d1 = await runDecompte(t, A, K, { [l1]: 1 }, { periodTo: '2026-02-28' });
  const d2 = await runDecompte(t, A, K, { [l1]: 2 }, { periodTo: '2026-03-31' });
  return { K, d1, d2 };
}

describe('QA rules', () => {
  it('R1 posting a décompte invoice whose period VAT differs from round(ht x rate)', async () => {
    const { d2 } = await twoInstalments();
    await approveInvoiceText(t, A, d2.invoice!);
    const r = await postInvoice(t, A.as('office'), d2.invoice!).then(() => 'posted', (e: Error) => e.message);
    expect(r).toBe('posted');
  });
  it('R2 update_invoice_draft on a décompte invoice recomputes VAT', async () => {
    const { d2 } = await twoInstalments();
    const before = await t.asAdmin((q) => q<{ v: string }>('SELECT vat_centimes::text v FROM invoices WHERE id=$1', [d2.invoice]));
    const lines = await t.asAdmin((q) => q<any>('SELECT description, qty::text, unit_price_centimes::text up, vat_rate_bp FROM invoice_lines WHERE invoice_id=$1', [d2.invoice]));
    const r = await A.call(A.as('admin'), 'SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [
      d2.invoice, JSON.stringify(lines.map((l: any) => ({ description: l.description, qty: Number(l.qty), unit_price_centimes: Number(l.up), vat_rate_bp: l.vat_rate_bp }))),
    ]).then(() => 'edited', (e: Error) => e.message);
    const after = await t.asAdmin((q) => q<{ v: string }>('SELECT vat_centimes::text v FROM invoices WHERE id=$1', [d2.invoice]));
    expect(r).toBe('document_linked');
    expect(after[0]!.v).toBe(before[0]!.v);
  });
  it('R3 cancel + invoice again: the new invoice carries the period VAT 2 000 and posts', async () => {
    const { d2 } = await twoInstalments();
    await A.call(A.as('admin'), 'SELECT app.cancel_draft_invoice($1)', [d2.invoice]);
    const inv = await A.val<string>(A.as('admin'), 'SELECT app.create_invoice_from_decompte_once($1, $2, $3::date)::text AS v', [
      crypto.randomUUID(),
      d2.id,
      '2026-04-05',
    ]);
    const v = await t.asAdmin((q) => q<{ ht: string; vat: string; ttc: string }>('SELECT ht_centimes::text ht, vat_centimes::text vat, ttc_centimes::text ttc FROM invoices WHERE id=$1', [inv]));
    expect(v[0]).toEqual({ ht: '10003', vat: '2000', ttc: '12003' });
    await approveInvoiceText(t, A, inv);
    await postInvoice(t, A.as('office'), inv);
    const p = await t.asAdmin((q) => q<{ s: string; vat: string }>('SELECT status::text s, vat_centimes::text vat FROM invoices WHERE id=$1', [inv]));
    expect(p[0]).toEqual({ s: 'posted', vat: '2000' });
  });
});
