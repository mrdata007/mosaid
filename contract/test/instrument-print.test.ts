import { expect, it } from 'vitest';
import { DEFAULT_PRINT_PROFILE, PrinterSave, PrintProfileSchema, SpecimenConfirmation, SpecimenRequest } from '../src/instrument-print.js';

const id = '10000000-0000-4000-8000-000000000001';

it('accepts only half-millimetre printer and field corrections within twenty millimetres', () => {
  const settings = { ...DEFAULT_PRINT_PROFILE, dx: -200, dy: 200, nudges: { payee: [-5, 15] } };
  expect(PrinterSave.parse({ bookId: id, printer: 'Essai', settings }).settings).toEqual(settings);
  for (const value of [1, -2, 0.5, 205, -205]) {
    expect(PrintProfileSchema.safeParse({ ...settings, dx: value }).success).toBe(false);
    expect(PrintProfileSchema.safeParse({ ...settings, nudges: { payee: [0, value] } }).success).toBe(false);
  }
  expect(DEFAULT_PRINT_PROFILE.nonEndossable).toBe(false);
  expect(PrintProfileSchema.safeParse({ ...settings, nudges: { signature: [5, 5] } }).success).toBe(false);
});

it('accepts only sample job requests and derives the bank and layout from the saved book', () => {
  const sample = { profileId: id, mode: 'position', lang: 'ar' };
  expect(SpecimenRequest.parse(sample)).toEqual(sample);
  expect(SpecimenConfirmation.parse({}).checkedAgainstRealLeaf).toBe(false);
  expect(SpecimenConfirmation.parse({ checkedAgainstRealLeaf: true }).checkedAgainstRealLeaf).toBe(true);
  expect(SpecimenConfirmation.safeParse({ checkedAgainstRealLeaf: 'yes' }).success).toBe(false);
  for (const extra of [{ mode: 'live' }, { words: 'libre' }, { issuedInstrumentId: id }, { leafId: id }, { arabicWordsConfirmed: true }]) {
    expect(SpecimenRequest.safeParse({ ...sample, ...extra }).success).toBe(false);
  }
  for (const extra of [{ bankCode: '007' }, { layoutId: id }, { calibrated: true }]) {
    expect(PrinterSave.safeParse({ bookId: id, printer: 'Essai', settings: DEFAULT_PRINT_PROFILE, ...extra }).success).toBe(false);
  }
});
