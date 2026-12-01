// CNSS e-BDS (1120): the month's préétabli from Damancom (import) and what the BDS file is built from (read). The file
// itself is written by the API (POST /v1/payroll/cnss/bds) with planBds (../cnss-ebds.ts) from payroll.cnss_month.
// Payroll ops (prefix "payroll."): the company switch, the AI wall and "never a model tool" apply.
// Rights (reused, no new code): import payroll.prepare; read payroll.view.
import { z } from 'zod';
import { CNSS_PREETABLI_MAX_LINES, CNSS_RECORD_LENGTH } from '../cnss-ebds.js';
import { defineOp } from '../op.js';
import { Id, IdAnswer } from './common.js';

const Year = z.number().int().min(2000).max(2100);
const Month = z.number().int().min(1).max(12);
/** One record: 260 characters, each a tab or a character from space to U+00FF (the file's bytes, read as latin1). */
const Record = z.string().length(CNSS_RECORD_LENGTH).regex(/^[\t -ÿ]*$/);

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

/** INTERNAL (not in ALL_OPS, never on /v1/op): stores the month's préétabli. Called only by the upload route
 *  POST /v1/payroll/cnss/preetabli (1 MiB body), which reads the file's bytes, cuts the lines with parsePreetabli and
 *  hashes the original bytes. The database checks the file again: structure, numbers, recap totals, the period
 *  (cnss_preetabli_other_month) and the company's affiliation number (cnss_company_number_missing,
 *  cnss_preetabli_other_affiliate). A newer upload of the month replaces the older one for the BDS (both are kept). */
export const payrollCnssPreetabliImport = defineOp({
  name: 'payroll.cnss_preetabli_import',
  input: z.strictObject({
    clientEventId: Id,
    year: Year,
    month: Month,
    fileName: z.string().trim().min(1).max(200),
    fileSha256: Sha256,
    lines: z.array(Record).min(3).max(CNSS_PREETABLI_MAX_LINES),
  }),
  output: IdAnswer,
});

/** INTERNAL: the BDS route records each file it hands out (pay_declarations, kind cnss_bds): the sha256 of the bytes,
 *  their size, the préétabli used, who and when (the database). payroll.view, like the download. */
export const payrollCnssBdsRecord = defineOp({
  name: 'payroll.cnss_bds_record',
  input: z.strictObject({
    year: Year,
    month: Month,
    preetabliId: Id,
    fileName: z.string().regex(/^DS_[0-9]{7}_[0-9]{6}\.txt$/),
    fileSha256: Sha256,
    bytes: z.number().int().min(1),
  }),
  output: IdAnswer,
});

export const CnssMonthPerson = z.strictObject({
  employeeId: Id,
  name: z.string(),
  cnssNumber: z.string().nullable(),
  leftOn: z.string().nullable(),
  payslips: z.number().int(),
  subject: z.boolean(),
  days: z.number().int(),
  realCentimes: z.number().int(),
  cappedCentimes: z.number().int(),
});

/** Everything the BDS of a month is built from: the company's number, the latest préétabli, the people (posted
 *  payslips of the month, and anyone on the préétabli), the runs and the database's own totals. */
export const payrollCnssMonth = defineOp({
  name: 'payroll.cnss_month',
  input: z.strictObject({ year: Year, month: Month }),
  output: z.strictObject({
    year: Year,
    month: Month,
    companyAffiliate: z.string().nullable(),
    preetabli: z.strictObject({
      id: Id,
      fileName: z.string(),
      uploadedAt: z.string(),
      transferId: z.string(),
      dueDate: z.string(),
      lines: z.array(z.string()),
    }).nullable(),
    people: z.array(CnssMonthPerson),
    postedRuns: z.number().int(),
    openRuns: z.number().int(),
    posted: z.strictObject({ payslips: z.number().int(), days: z.number().int(), realCentimes: z.number().int(), cappedCentimes: z.number().int() }),
    ceilingCentimes: z.number().int().nullable(),
  }),
});

/** The public op (ALL_OPS). */
export const CNSS_OPS = [payrollCnssMonth] as const;
/** The API's own ops (INTERNAL_REGISTRY): only the upload and download routes call them. */
export const CNSS_INTERNAL_OPS = [payrollCnssPreetabliImport, payrollCnssBdsRecord] as const;
