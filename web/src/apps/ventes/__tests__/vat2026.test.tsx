// VAT 2026: 7 % / 14 % hidden on documents dated from 2026 (kept for 2025 and for a credit note of a
// pre-2026 invoice), a banner on a sales draft that still carries them, a warning only on a supplier bill.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { i18n } from '../../../i18n';
import ar from '../../../i18n/ar/ventes.json';
import fr from '../../../i18n/fr/ventes.json';
import {
  hasRetiredRate,
  isRetiredRate,
  SalesVatRetiredNotice,
  SupplierBillRetiredNotice,
  supplierBillRetiredRate,
  todayMorocco,
  vatOptionsFor,
} from '../vat2026';
import { withLineRate } from '../devis.form';

const ALL = ['0', '700', '1000', '1400', '2000'].map((value) => ({ value, label: `TVA ${Number(value) / 100} %` }));
const values = (o: { value: string }[]) => o.map((x) => x.value);

describe('isRetiredRate', () => {
  it('700 and 1400 from 2026-01-01; 0, 1000, 2000 never; 2025 keeps them', () => {
    expect(isRetiredRate(700, '2026-01-01')).toBe(true);
    expect(isRetiredRate('1400', '2026-11-26')).toBe(true);
    expect(isRetiredRate(1400, '2025-12-31')).toBe(false);
    expect(isRetiredRate(1000, '2026-06-01')).toBe(false);
    expect(isRetiredRate(2000, '2027-01-01')).toBe(false);
    expect(isRetiredRate(0, '2026-06-01')).toBe(false);
    expect(isRetiredRate(null, '2026-06-01')).toBe(false);
  });

  it('W2-A allow list: any rate but 0 / 10 / 20 % from 2026 (13 %, 5,5 %), kept before 2026', () => {
    expect(isRetiredRate(1300, '2026-03-01')).toBe(true);
    expect(isRetiredRate('550', '2026-03-01')).toBe(true);
    expect(isRetiredRate(1300, '2025-12-31')).toBe(false);
    expect(values(vatOptionsFor([...ALL, { value: '1300', label: 'TVA 13 %' }], '2026-02-01'))).toEqual(['0', '1000', '2000']);
    expect(hasRetiredRate({ date: '2026-02-01', draft: true, lines: [{ vatRateBp: 1300 }] })).toBe(true);
  });

  it('no date = today', () => {
    expect(isRetiredRate(700, null, '2026-02-01')).toBe(true);
    expect(isRetiredRate(700, null, '2025-02-01')).toBe(false);
  });

  it('today is read in Morocco as YYYY-MM-DD', () => {
    expect(todayMorocco(new Date('2026-03-04T12:00:00Z'))).toBe('2026-03-04');
  });
});

describe('vatOptionsFor (the rate pickers)', () => {
  it('a 2026 document: only 0 %, 10 %, 20 %', () => {
    expect(values(vatOptionsFor(ALL, '2026-01-01'))).toEqual(['0', '1000', '2000']);
    expect(values(vatOptionsFor(ALL, null, { today: '2026-11-26' }))).toEqual(['0', '1000', '2000']);
  });

  it('a 2025 document keeps every rate', () => {
    expect(values(vatOptionsFor(ALL, '2025-12-31'))).toEqual(['0', '700', '1000', '1400', '2000']);
  });

  it('a credit note of a pre-2026 invoice keeps 7 % / 14 %, even dated 2026', () => {
    expect(values(vatOptionsFor(ALL, '2026-02-01', { creditOfDate: '2025-10-01' }))).toEqual(['0', '700', '1000', '1400', '2000']);
    expect(values(vatOptionsFor(ALL, '2026-02-01', { creditOfDate: '2026-01-15' }))).toEqual(['0', '1000', '2000']);
  });

  it("a saved line keeps its own rate so it still reads (the banner asks to change it)", () => {
    expect(values(vatOptionsFor(ALL, '2026-02-01', { keep: '1400' }))).toEqual(['0', '1000', '1400', '2000']);
  });
});

describe('the sales banner', () => {
  const doc = { date: '2026-02-01', draft: true, lines: [{ vatRateBp: 2000 }, { vatRateBp: 1400 }] };

  it('a 2026 draft with a 14 % line: banner', () => {
    expect(hasRetiredRate(doc)).toBe(true);
    render(<SalesVatRetiredNotice doc={doc} />);
    expect(screen.getByRole('status').textContent).toBe(i18n.t('vat2026.salesBanner', { ns: 'ventes' }));
    expect(screen.getByRole('status').textContent).toContain('choisissez 10 % ou 20 %');
  });

  it('nothing on a posted document, a 2025 draft, a credit note, an opening item, or 10 % / 20 % only', () => {
    expect(hasRetiredRate({ ...doc, draft: false })).toBe(false);
    expect(hasRetiredRate({ ...doc, date: '2025-12-31' })).toBe(false);
    expect(hasRetiredRate({ ...doc, kind: 'credit_note' })).toBe(false);
    expect(hasRetiredRate({ ...doc, kind: 'opening' })).toBe(false);
    expect(hasRetiredRate({ ...doc, lines: [{ vatRateBp: 1000 }, { vatRateBp: 0 }] })).toBe(false);
    const { container } = render(<SalesVatRetiredNotice doc={{ ...doc, draft: false }} />);
    expect(container.textContent).toBe('');
  });

  it('a draft without a date is dated today (2026 or later)', () => {
    expect(hasRetiredRate({ ...doc, date: null }, '2026-11-26')).toBe(true);
  });

  it('the texts exist in Arabic too', () => {
    for (const key of ['salesBanner', 'supplierWarning'] as const) {
      expect(ar.vat2026[key]).toMatch(/2026/);
      expect(ar.vat2026[key]).not.toBe(fr.vat2026[key]);
    }
    expect(ar.factureForm.errors.vat_rate_retired).toMatch(/2026/);
  });
});

describe('the supplier bill warning (never a refusal)', () => {
  it('a 2026 bill with a 7 % line: the warning', () => {
    const rec = { invoiceDate: '2026-03-01', lines: [{ vatRateBp: 700 }] };
    expect(supplierBillRetiredRate(rec)).toBe(true);
    render(<SupplierBillRetiredNotice rec={rec} />);
    expect(screen.getByRole('status').textContent).toBe("Ce taux n'est plus en vigueur en 2026 : vérifiez la facture du fournisseur.");
  });

  it('a 2025 bill, a bill without a date, or 20 % only: nothing', () => {
    expect(supplierBillRetiredRate({ invoiceDate: '2025-12-01', lines: [{ vatRateBp: 1400 }] })).toBe(false);
    expect(supplierBillRetiredRate({ invoiceDate: null, lines: [{ vatRateBp: 1400 }] })).toBe(false);
    expect(supplierBillRetiredRate({ invoiceDate: '2026-03-01', lines: [{ vatRateBp: 2000 }, { vatRateBp: null }] })).toBe(false);
  });
});

describe('withLineRate (T5: a 10 % line showed no TVA chip)', () => {
  it("adds the line's own rate when the company's list lacks it, never twice, nothing for an empty line", () => {
    const listed = ALL.filter((o) => o.value !== '1000');
    expect(withLineRate(listed, '1000').at(-1)).toEqual({ value: '1000', label: 'TVA 10 %' });
    expect(values(withLineRate(ALL, '1000'))).toEqual(values(ALL));
    expect(withLineRate([], '2000')).toEqual([{ value: '2000', label: 'TVA 20 %' }]);
    expect(withLineRate(listed, null)).toBe(listed);
    expect(withLineRate(listed, '')).toBe(listed);
    expect(withLineRate(listed, 'x')).toBe(listed);
  });
});
