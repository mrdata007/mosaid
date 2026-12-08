// Bank text marks on the bordereau de remise: matching by name / RIB code, unknown bank = plain text.
import { describe, expect, it } from 'vitest';
import { findBankMark, ribBankCode } from '../src/pdf/bank-marks.js';
import { renderRemittanceSlip, type RemittanceSlipDoc } from '../src/pdf/remittance-slip.js';
import { pdfPages, pdfTextLayer } from './pdf-text.js';

function slip(bankName: string | null, bankAccount: string | null): RemittanceSlipDoc {
  return {
    company: { name: 'Atelier Atlas SARL', lines: ['24 Bd Zerktouni, Casablanca'] },
    status: 'done',
    displayNumber: 'REM-2026-0001',
    bankName,
    bankAccount,
    depositedOn: '2026-11-18',
    totalCentimes: 150_000,
    totalWordsFr: 'mille cinq cents dirhams',
    note: null,
    creationDate: new Date('2026-11-18T09:30:00Z'),
    lines: [
      {
        method: 'cheque',
        instrumentNumber: '1000001',
        bankName: 'Banque Populaire',
        drawerName: null,
        customerName: 'Client Test',
        dueDate: '2026-11-30',
        paidOn: '2026-11-18',
        amountCentimes: 150_000,
      },
    ],
  };
}

describe('bank marks', () => {
  it('matches by bank name', () => {
    expect(findBankMark('Attijariwafa bank')?.key).toBe('attijariwafa');
    expect(findBankMark('BMCE Bank of Africa')?.key).toBe('bmce');
    expect(findBankMark('Banque Populaire de Casablanca')?.key).toBe('bp');
    expect(findBankMark('Crédit Agricole du Maroc')?.key).toBe('cam');
    expect(findBankMark('CIH Bank')?.key).toBe('cih');
    expect(findBankMark('Société Générale Maroc')?.key).toBe('sgma');
  });

  it('matches by the 3-digit RIB bank code, with or without spaces', () => {
    expect(ribBankCode('007 780 00012345678901 89')).toBe('007');
    expect(ribBankCode('007780000123456789018 9'.replace(' ', ''))).toBe('007');
    expect(findBankMark(null, '007 780 00012345678901 89')?.key).toBe('attijariwafa');
    expect(findBankMark(null, '230 780 00012345678901 89')?.key).toBe('cih');
    expect(findBankMark(null, '145 780 00012345678901 89')?.key).toBe('bp');
    expect(findBankMark(null, '225 780 00012345678901 89')?.key).toBe('cam');
  });

  it('name wins over the RIB code, and unknown banks give no mark', () => {
    expect(findBankMark('CIH Bank', '007 780 00012345678901 89')?.key).toBe('cih');
    expect(findBankMark('Banque Imaginaire', '999 780 00012345678901 89')).toBeNull();
    expect(findBankMark(null, null)).toBeNull();
    expect(ribBankCode('masqué ****8901')).toBeNull();
  });

  it('draws the mark on the slip; unknown bank still renders with its name as text', async () => {
    const known = await renderRemittanceSlip(slip('Attijariwafa bank', '007 780 00012345678901 89'));
    expect(pdfPages(known)).toBe(1);
    expect(pdfTextLayer(known)).toContain('ATTIJARIWAFA BANK');
    expect(pdfTextLayer(known)).toContain('Banque destinataire : Attijariwafa bank');

    const unknown = await renderRemittanceSlip(slip('Banque Imaginaire', null));
    expect(pdfPages(unknown)).toBe(1);
    expect(pdfTextLayer(unknown)).toContain('Banque Imaginaire');
    expect(pdfTextLayer(unknown)).not.toContain('ATTIJARIWAFA');

    const none = await renderRemittanceSlip(slip(null, null));
    expect(pdfPages(none)).toBe(1);

    const again = await renderRemittanceSlip(slip('Attijariwafa bank', '007 780 00012345678901 89'));
    expect(again.equals(known)).toBe(true);
  });
});
