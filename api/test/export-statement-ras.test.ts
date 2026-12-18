// #95: the Relevé client export (xlsx + PDF share reportData) labels a RAS line with its certificate reference, or
// "Retenue à la source (certificat à recevoir)" when none, in French and Arabic. Other lines are unchanged.
import { expect, it } from 'vitest';
import { statementRow } from '../src/export/reports.js';
import { choice } from '../src/export/lists/labels.js';

const base = {
  date: '2026-11-20', documentId: '00000000-0000-4000-8000-000000000001', method: null, instrumentNumber: null,
  paymentStatus: null, dueDate: null, debitCentimes: 0, creditCentimes: 1_500_000, balanceCentimes: 0,
} as const;

it('labels a RAS line with its certificate, or as still to receive, in French and Arabic', () => {
  expect(statementRow({ ...base, kind: 'ras', number: 'RAS-2026-01' }, 'fr').label).toBe('Retenue à la source (certificat RAS-2026-01)');
  expect(statementRow({ ...base, kind: 'ras', number: null }, 'fr').label).toBe('Retenue à la source (certificat à recevoir)');
  expect(statementRow({ ...base, kind: 'ras', number: 'RAS-2026-01' }, 'ar').label).toBe('الحجز في المنبع (الشهادة RAS-2026-01)');
  expect(statementRow({ ...base, kind: 'ras', number: null }, 'ar').label).toBe('الحجز في المنبع (الشهادة في انتظار التوصل بها)');
  expect(statementRow({ ...base, kind: 'ras_reversed', number: null }, 'fr').label).toBe('Retenue à la source annulée (certificat à recevoir)');
  expect(statementRow({ ...base, kind: 'ras_reversed', number: 'C-9' }, 'ar').label).toBe('إلغاء الحجز في المنبع (الشهادة C-9)');
});

it('leaves the other lines as they are and names both new kinds in the statement labels', () => {
  const payment = { ...base, kind: 'payment' as const, number: '2026-0001' };
  expect(statementRow(payment, 'fr')).toBe(payment);
  const kind = choice('kind', 'Pièce', 'الوثيقة', 'statement');
  expect([kind.get({ kind: 'ras' }, 'fr'), kind.get({ kind: 'ras' }, 'ar')]).toEqual(['Retenue à la source', 'الحجز في المنبع']);
  expect([kind.get({ kind: 'ras_reversed' }, 'fr'), kind.get({ kind: 'ras_reversed' }, 'ar')]).toEqual(['Retenue à la source annulée', 'إلغاء الحجز في المنبع']);
});

it("1571: a deposit invoice line reads Facture d'acompte (FR / AR); an ordinary invoice stays Facture", () => {
  const deposit = { ...base, kind: 'invoice' as const, number: 'FA-2026-0001', isDeposit: true, debitCentimes: 360_000, creditCentimes: 0 };
  expect(statementRow(deposit, 'fr').label).toBe("Facture d'acompte");
  expect(statementRow(deposit, 'ar').label).toBe('فاتورة دفعة مسبقة');
  const invoice = { ...base, kind: 'invoice' as const, number: 'FA-2026-0002' };
  expect(statementRow(invoice, 'fr')).toBe(invoice);
});

