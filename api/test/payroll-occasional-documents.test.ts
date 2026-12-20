// W4-4: the voucher and the yearly list as drawn (no database: the renderers only format what the ops give).
// Text is read back from the PDF (uncompressed streams, standard-font hex strings), as api/test/pdf.test.ts does.
import { describe, expect, it } from 'vitest';
import { voucherPdf, yearCsv, yearPdf, yearTotals } from '../src/payroll/occasional-documents.js';

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  const pieces: string[] = [];
  for (const m of s.matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) {
      for (const b of Buffer.from(h[1]!, 'hex')) piece += WIN.get(b) ?? String.fromCharCode(b);
    }
    pieces.push(piece);
  }
  return pieces.join('\n');
}

const company = { name: 'Atelier fictif SARL', ice: '000000000000001', taxId: '1234567', rc: '98765', address: '1 rue fictive', city: 'Casablanca' };
const payment = {
  id: '00000000-0000-4000-8000-000000000001', payeeId: '00000000-0000-4000-8000-000000000002', payeeName: 'Maçon fictif',
  paidOn: '2026-10-15', description: 'Réparation fictive d’un mur', method: 'virement' as const, grossCentimes: 250000, rateBp: 3000,
  withholdingCentimes: 75000, netCentimes: 175000, status: 'valide' as const, number: 'OCC-2026-0001',
  confirmedAt: '2026-10-15T10:00:00.000Z', cancelledAt: null,
  payee: { fullName: 'Maçon fictif', cin: 'ZX123456', address: '12 rue fictive, Fès', ribLast4: '1296' },
  company, rate: { code: 'payroll.occasional_withholding', validFrom: '2026-01-01', sourceUrl: 'https://x.test', sourceDate: '2026-01-05' },
  netWordsFr: 'mille sept cent cinquante dirhams', createdAt: '2026-10-15T09:00:00.000Z', cancelReason: null,
};
const when = new Date('2026-12-01T10:00:00Z');

describe('voucher', () => {
  it('French: the payer, the number, the person, the three amounts, the rate, the words, the law, two signatures', async () => {
    const text = pdfText(await voucherPdf(payment, 'fr', when));
    for (const s of ['Atelier fictif SARL', 'ICE 000000000000001', 'Reçu de paiement — rémunération occasionnelle', 'OCC-2026-0001', '15/10/2026',
      'Maçon fictif', 'ZX123456', '12 rue fictive, Fès', '**** 1296', 'Réparation fictive d’un mur', '2 500,00 DH',
      'Retenue à la source IR (30 %)', '750,00 DH', '1 750,00 DH', 'Virement bancaire', 'mille sept cent cinquante dirhams',
      'art. 58-II-C et 73-II-G-1°', 'Le bénéficiaire (lu et reçu)']) {
      expect(text, s).toContain(s);
    }
    expect(text).not.toContain('BROUILLON');
  });

  it('a payment from 2027 cites the article under loi de finances 2027', async () => {
    const text = pdfText(await voucherPdf({ ...payment, paidOn: '2027-01-15', rateBp: 2800, withholdingCentimes: 70_000, netCentimes: 180_000 }, 'fr', when));
    expect(text).toContain('art. 58-II-C et 73-II-F-13°');
    expect(text).not.toContain('73-II-G-1°');
  });

  it('a draft carries the draft mark and no number; a reversed one ANNULÉ and its reason', async () => {
    const draft = pdfText(await voucherPdf({ ...payment, status: 'brouillon', number: null, confirmedAt: null }, 'fr', when));
    expect(draft).toContain('BROUILLON — sans valeur');
    expect(draft).not.toContain('OCC-');
    const cancelled = pdfText(await voucherPdf({ ...payment, status: 'annule', cancelReason: 'Erreur fictive' }, 'fr', when));
    expect(cancelled).toContain('ANNULÉ');
    expect(cancelled).toContain('Erreur fictive');
  });

  it('Arabic: a PDF with the same figures (digits and CIN stay left to right), no French words', async () => {
    const buf = await voucherPdf(payment, 'ar', when);
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdfText(buf);
    for (const s of ['OCC-2026-0001', 'ZX123456', '2 500,00', '750,00', '1 750,00']) expect(text, s).toContain(s);
    expect(text).not.toContain('mille sept cent');
    expect(text).not.toContain('Montant brut');
  });
});

describe('yearly list', () => {
  const rows = [
    { payeeId: 'a', fullName: 'Maçon fictif', cin: 'ZX123456', address: '12 rue fictive, Fès', payments: 2, grossCentimes: 350000, withholdingCentimes: 105000, netCentimes: 245000 },
    { payeeId: 'b', fullName: '=cmd fictif', cin: 'AB1234', address: 'Rabat; centre', payments: 1, grossCentimes: 5, withholdingCentimes: 2, netCentimes: 3 },
  ];
  it('totals in integer centimes', () => {
    expect(yearTotals(rows)).toEqual({ payments: 3, grossCentimes: 350005, withholdingCentimes: 105002, netCentimes: 245003 });
    expect(yearTotals([])).toEqual({ payments: 0, grossCentimes: 0, withholdingCentimes: 0, netCentimes: 0 });
  });

  it('CSV: BOM, ";" separated, quoted when needed, formula-safe, a total row', async () => {
    const lines = (await yearCsv(rows, 'fr')).split('\r\n');
    expect(lines[0]).toBe('﻿Nom et prénom;CIN;Adresse;Paiements;Montant brut;Retenue à la source IR;Net payé');
    expect(lines[1]).toBe('Maçon fictif;ZX123456;12 rue fictive, Fès;2;3500,00;1050,00;2450,00');
    expect(lines[2]).not.toMatch(/^=/);
    expect(lines[2]).toContain('"Rabat; centre"');
    expect(lines[3]).toBe('Total;;;3;3500,05;1050,02;2450,03');
    expect((await yearCsv(rows, 'ar')).split('\r\n')[0]).toContain('الاسم الكامل');
  });

  it('PDF in French and Arabic, with the total and the working-document note', async () => {
    const fr = pdfText(await yearPdf(2026, company, rows, 'fr', when));
    for (const s of ['Paiements occasionnels — état annuel par bénéficiaire', 'Année 2026', 'Maçon fictif', '3 500,00', 'Total', '3 500,05',
      'pas une déclaration']) expect(fr, s).toContain(s);
    const ar = await yearPdf(2026, company, [], 'ar', when);
    expect(ar.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
