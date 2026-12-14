// 1518: the RISMA invoice lines of a payment that carries the one-time setup fee. Pure (no database, no PDF bytes): the lines
// handed to the renderer must add up to the stored HT total, with the fee on its own line « Frais de mise en service ».
import { describe, expect, it } from 'vitest';
import { invoiceDoc, SETUP_FEE_LINE_FR, type InvoiceData } from '../src/admin/invoice-pdf.js';

const base: InvoiceData = {
  invoiceNumber: 'FAC-2026-0001',
  invoiceDate: '2026-12-14',
  receivedOn: '2026-12-14',
  reference: 'MOS-ab12-2612',
  planLabel: 'Atelier',
  period: 'quarterly',
  periodStart: '2027-01-13',
  periodEnd: '2027-04-12',
  listHtCentimes: 188700, // 897,00 + 990,00
  discountReason: null,
  setupHtCentimes: 99000,
  htCentimes: 188700,
  vatBp: 2000,
  vatCentimes: 37740,
  ttcCentimes: 226440,
  buyer: { company_name: 'Client SARL' },
  seller: { legal_name: 'RISMA Technologies' },
};

const sum = (d: ReturnType<typeof invoiceDoc>) => d.lines.reduce((a, l) => a + (l.htCentimes ?? 0), 0);

describe('invoice lines with the setup fee (1518)', () => {
  it('first quarter: subscription 897,00 + « Frais de mise en service » 990,00 = 1 887,00 HT, VAT 377,40, TTC 2 264,40', () => {
    const d = invoiceDoc(base);
    expect(d.lines.map((l) => [l.description.startsWith('Abonnement') ? 'sub' : l.description, l.htCentimes, l.vatRateBp])).toEqual([
      ['sub', 89700, 2000],
      [SETUP_FEE_LINE_FR, 99000, 2000],
    ]);
    expect(sum(d)).toBe(base.htCentimes);
    expect(d.totals).toEqual({ ht: 188700, vat: 37740, ttc: 226440 });
  });

  it('a discount on the subscription: list line, « Remise » line, then the fee in full; the lines add up to the total', () => {
    // Pro: list 2 397,00, agreed 1 200,00, fee 1 990,00 -> HT 3 190,00, VAT 638,00, TTC 3 828,00
    const d = invoiceDoc({ ...base, planLabel: 'Pro', listHtCentimes: 438700, discountReason: 'Lancement', setupHtCentimes: 199000, htCentimes: 319000, vatCentimes: 63800, ttcCentimes: 382800 });
    expect(d.lines.map((l) => l.htCentimes)).toEqual([239700, -119700, 199000]);
    expect(d.lines[1]!.description).toBe('Remise : Lancement');
    expect(sum(d)).toBe(319000);
  });

  it('renewal, yearly, or a payment stored before 1518 (no field): no fee line, one subscription line at the list price', () => {
    for (const inv of [
      { ...base, listHtCentimes: 89700, setupHtCentimes: 0, htCentimes: 89700, vatCentimes: 17940, ttcCentimes: 107640 },
      { ...base, period: 'yearly' as const, listHtCentimes: 299000, setupHtCentimes: 0, htCentimes: 299000, vatCentimes: 59800, ttcCentimes: 358800 },
      { ...base, listHtCentimes: 89700, setupHtCentimes: undefined, htCentimes: 89700, vatCentimes: 17940, ttcCentimes: 107640 },
    ]) {
      const d = invoiceDoc(inv);
      expect(d.lines).toHaveLength(1);
      expect(d.lines[0]!.htCentimes).toBe(inv.htCentimes);
      expect(d.lines.some((l) => l.description === SETUP_FEE_LINE_FR)).toBe(false);
    }
  });
});
