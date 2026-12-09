import { expect, it } from 'vitest';
import { DEFAULT_PRINT_OPTIONS, PrintOptionsSchema, PrintPaperSchema } from '../src/instrument-print.js';
import { ISSUED_INSTRUMENT_OPS, issuedDuplicateCandidates, issuedGet, issuedSave } from '../src/ops/issued-instruments.js';

const id = '10000000-0000-4000-8000-000000000001';
const draft = { clientEventId: id, bookId: id, payeeName: 'Essai', amountCentimes: 100, place: 'Rabat', issueDate: '2026-09-10' };
const parse = (extra: object) => issuedSave.input.safeParse({ ...draft, ...extra });

it('takes cause, remarks, invoice date, payment delay and due date, all optional', () => {
  expect(parse({}).success).toBe(true);
  const full = parse({ cause: 'Facture 14', remarks: 'Remise en main propre', invoiceDate: '2026-08-11', paymentDelayDays: 30, dueDate: '2026-09-10' });
  expect(full.success).toBe(true);
  expect(full.data).toMatchObject({ remarks: 'Remise en main propre', invoiceDate: '2026-08-11', paymentDelayDays: 30 });
  for (const bad of [{ remarks: ' ' }, { remarks: 'x'.repeat(501) }, { invoiceDate: '11/08/2026' }, { paymentDelayDays: -1 },
    { paymentDelayDays: 3651 }, { paymentDelayDays: 1.5 }, { cause: 'x'.repeat(251) }]) {
    expect(parse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});

it('takes the LCN drawee and the « Duplicata de » leaf as optional ids', () => {
  expect(parse({ drawerName: 'Tireur', draweeName: 'Tiré', draweeAddress: 'Rue 1', draweeBranch: 'Agence', duplicateOfLeafId: id }).success).toBe(true);
  expect(parse({ duplicateOfLeafId: 'not-an-id' }).success).toBe(false);
  expect(parse({ draweeName: 'x'.repeat(201) }).success).toBe(false);
  expect(parse({ draweeBranch: 'x'.repeat(201) }).success).toBe(false);
});

it('takes only the four print options, each optional, and none by default', () => {
  expect(DEFAULT_PRINT_OPTIONS).toEqual({ crossed: false, payableAtSight: false, acceptanceDate: null, bonPourAval: false });
  expect(parse({}).data).not.toHaveProperty('printOptions');
  for (const printOptions of [{}, { crossed: true }, { payableAtSight: true }, { acceptanceDate: '2026-12-05' }, { bonPourAval: true },
    { crossed: true, payableAtSight: true }, { acceptanceDate: null, bonPourAval: true }]) {
    expect(parse({ printOptions }).success, JSON.stringify(printOptions)).toBe(true);
  }
  for (const printOptions of [{ barre: true }, { crossed: 'yes' }, { acceptanceDate: '05/12/2026' }, { nonEndossable: true }]) {
    expect(parse({ printOptions }).success, JSON.stringify(printOptions)).toBe(false);
  }
});

it('keeps the print paper options optional, strict and complete', () => {
  const paper = { kind: 'lcn', lang: 'fr', amountCentimes: 100, words: 'cent', payee: 'X', place: 'Rabat', issueDate: '2026-09-10',
    dueDate: '2026-10-10', drawerName: null, drawerAddress: null, cause: null };
  expect(PrintPaperSchema.safeParse(paper).success).toBe(true);
  expect(PrintPaperSchema.safeParse({ ...paper, options: DEFAULT_PRINT_OPTIONS }).success).toBe(true);
  expect(PrintPaperSchema.safeParse({ ...paper, options: { crossed: true } }).success).toBe(false);
  expect(PrintPaperSchema.safeParse({ ...paper, options: { ...DEFAULT_PRINT_OPTIONS, extra: true } }).success).toBe(false);
  expect(PrintOptionsSchema.safeParse({ ...DEFAULT_PRINT_OPTIONS, acceptanceDate: '2026-13-40' }).success).toBe(false);
});

it('describes the stored fields in issued.get and registers the candidate list', () => {
  const stored = issuedGet.output.shape;
  for (const key of ['remarks', 'invoiceDate', 'paymentDelayDays', 'duplicateOfLeafId', 'duplicateOfLeafNumber', 'drawee', 'printOptions']) {
    expect(stored, key).toHaveProperty(key);
  }
  expect(ISSUED_INSTRUMENT_OPS).toContain(issuedDuplicateCandidates);
  const row = { leafId: id, bookId: id, number: '0000401', state: 'spoiled', payeeName: null, amountCentimes: null };
  expect(issuedDuplicateCandidates.output.safeParse([row, { ...row, state: 'lost' }, { ...row, state: 'cancelled', payeeName: 'X', amountCentimes: 100 }]).success).toBe(true);
  expect(issuedDuplicateCandidates.output.safeParse([{ ...row, state: 'free' }]).success).toBe(false);
  expect(issuedDuplicateCandidates.input.safeParse({ bookId: id }).success).toBe(true);
  expect(issuedDuplicateCandidates.input.safeParse({ bookId: id, kind: 'cheque' }).success).toBe(false);
});
