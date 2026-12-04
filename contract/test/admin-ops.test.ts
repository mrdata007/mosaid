// 0106, the contract side of the admin ops: legal details shapes, people rename / face, phone codes,
// the face file kind, workers.list site fields (optional for servers before 0106).
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  companyLegalGet,
  companySetLegalDetails,
  companySetPayrollEnabled,
  enrolmentsCancel,
  enrolmentsList,
  FileUploadQuery,
  LEGAL_FORMS,
  peopleRename,
  peopleSetFace,
  workersList,
} from '../src/index.js';

const ID = '7d1b2c3e-0000-4000-8000-000000000001';
const ok = (input: object) => companySetLegalDetails.input.safeParse(input).success;

it('registers the company payroll switch with a strict boolean, personal session and no PIN', () => {
  expect(ALL_OPS).toContain(companySetPayrollEnabled);
  expect(companySetPayrollEnabled.shop).toBe(false);
  expect(companySetPayrollEnabled.stepUp).toBe(false);
  expect(companySetPayrollEnabled.input.safeParse({ on: true }).success).toBe(true);
  expect(companySetPayrollEnabled.input.safeParse({ on: false }).success).toBe(true);
  expect(companySetPayrollEnabled.input.safeParse({ on: 'true' }).success).toBe(false);
  expect(companySetPayrollEnabled.input.safeParse({ on: true, companyId: ID }).success).toBe(false);
});

describe('admin ops contract (0106)', () => {
  it('in ALL_OPS; none for the shop phone; PIN asked for every write (set_legal_details, rename, set_face, enrolments.cancel)', () => {
    const ops = [companyLegalGet, companySetLegalDetails, peopleRename, peopleSetFace, enrolmentsList, enrolmentsCancel];
    for (const o of ops) {
      expect(ALL_OPS).toContain(o);
      expect(o.shop ?? false).toBe(false);
    }
    // PIN reduction 2026-12-04: renaming a person and withdrawing an unused code ask no PIN any more
    expect(ops.filter((o) => o.stepUp).map((o) => o.name)).toEqual(['company.set_legal_details', 'people.set_face']);
    expect(ops.filter((o) => ['people.rename', 'enrolments.cancel'].includes(o.name)).map((o) => [o.name, o.stepUp, o.pinGate])).toEqual([
      ['people.rename', false, undefined], ['enrolments.cancel', false, undefined],
    ]);
  });

  it('legal details: Moroccan shapes (spaces allowed in the numbers), null clears, unknown key refused', () => {
    expect(
      ok({
        legalForm: 'SARL AU',
        capitalCentimes: 10_000_000,
        ice: '001 234 567 000 089',
        taxId: '12345678',
        tradeRegister: '45678',
        tradeRegisterCity: 'Casablanca',
        cnssNumber: '1234567',
        professionalTax: '34567890',
        bankAccount: '181 780 21211 12345678901 23',
        phone: '+212 522-00-00-00',
        email: 'a@b.ma',
      }),
    ).toBe(true);
    expect(ok({ ice: null, legalForm: null, capitalCentimes: null })).toBe(true);
    expect(ok({})).toBe(true);
    for (const bad of [
      { ice: '12345678901234' },
      { ice: '1234567890123456' },
      { taxId: 'IF1234' },
      { tradeRegister: 'RC-1' },
      { cnssNumber: '123456' },
      { professionalTax: '1234' },
      { bankAccount: '1'.repeat(23) },
      { legalForm: 'LLC' },
      { capitalCentimes: -1 },
      { capitalCentimes: 0.5 },
      { email: 'x' },
      { phone: 'abc' },
      { address: 'x'.repeat(301) },
      { legalName: 'a\u0001b' },
      { other: 1 },
    ]) {
      expect([bad, ok(bad)]).toEqual([bad, false]);
    }
    expect(LEGAL_FORMS).toContain('SARL');
  });

  it('people: name 1..80, face a file: path; enrolments.cancel needs an id', () => {
    expect(peopleRename.input.safeParse({ userId: ID, displayName: ' Nadia ' }).success).toBe(true);
    expect(peopleRename.input.safeParse({ userId: ID, displayName: 'x'.repeat(81) }).success).toBe(false);
    expect(peopleSetFace.input.safeParse({ userId: ID, facePhotoPath: `file:${ID}` }).success).toBe(true);
    expect(peopleSetFace.input.safeParse({ userId: ID, facePhotoPath: 'x.jpg' }).success).toBe(false);
    expect(enrolmentsCancel.input.safeParse({ enrolmentId: 'x' }).success).toBe(false);
  });

  it('enrolments.list rows never carry a code field', () => {
    const shape = (enrolmentsList.output as unknown as { element: { shape: Record<string, unknown> } }).element.shape;
    expect(Object.keys(shape).some((k) => /code|hash|secret|token/i.test(k))).toBe(false);
  });

  it("file kind 'face'; workers.list site fields are optional", () => {
    expect(FileUploadQuery.safeParse({ id: ID, kind: 'face' }).success).toBe(true);
    const row = {
      id: ID,
      displayName: 'A',
      facePhotoPath: `file:${ID}`,
      active: true,
      workerKind: 'journalier',
      trade: 'Maçon',
      idNumber: null,
      cnssNumber: null,
      cnssState: 'a_immatriculer',
      hiredOn: null,
      leftOn: null,
      idDocumentId: null,
      identityStatus: 'none',
      payBasis: null,
      dayRateCentimes: null,
    };
    expect(workersList.output.safeParse([row]).success).toBe(true);
    expect(workersList.output.safeParse([{ ...row, siteId: ID, siteName: 'Villa', siteLastDay: '2026-11-18' }]).success).toBe(true);
    expect(workersList.output.safeParse([{ ...row, siteId: null, siteName: null, siteLastDay: null }]).success).toBe(true);
  });
});
