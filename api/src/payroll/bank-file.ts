import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { readRib, type PayTransferFileRequest, type z } from '@erp/contract';
import { ApiError } from '../errors.js';
import { decryptStream, unwrapKey, type MasterKey } from '../files/crypto.js';

export type TransferRequest = z.output<typeof PayTransferFileRequest>;

export interface RawTransferData {
  company_id: string;
  company_name: string;
  simt_emitter_code?: string | null;
  execution_date: string;
  run: { id: string; year: number; month: number; number: string | null };
  bank_account: {
    id: string;
    label: string;
    bank_name: string;
    rib_last4: string | null;
    rib_key_id: string | null;
    rib_enc_b64: string | null;
    wrapped_key: string | null;
  };
  beneficiaries: {
    employee_id: string;
    display_name: string;
    payslip_number: string;
    net_to_pay_centimes: number;
    rib_last4: string | null;
    rib_key_id: string | null;
    rib_enc_b64: string | null;
    wrapped_key: string | null;
  }[];
}

export interface ValidatedBeneficiary {
  employeeId: string;
  displayName: string;
  payslipNumber: string;
  netToPayCentimes: number;
  rib: string;
}

export interface ValidatedTransferData {
  companyName: string;
  simtEmitterCode?: string | null;
  emitterRib: string;
  emitterBankAccountId: string;
  executionDate: string;
  run: { id: string; year: number; month: number; number: string | null };
  beneficiaries: ValidatedBeneficiary[];
  totalCentimes: number;
}

export interface GeneratedTransferFile {
  content: Buffer;
  fileName: string;
  mimeType: string;
  sha256: string;
  totalCentimes: number;
  beneficiaryCount: number;
}

/** Normalizes text to uppercase ASCII safe for SIMT fixed-width bank records. */
export function asciiSimt(text: string, maxLen: number): string {
  const folded = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 /.,'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return folded.slice(0, maxLen).padEnd(maxLen, ' ');
}

function padZero(n: number | bigint, width: number): string {
  return String(n).padStart(width, '0').slice(-width);
}

function yyyymmdd(isoDate: string): string {
  return isoDate.replace(/-/g, '').slice(0, 8);
}

function formatDate(isoDate: string, fmt: 'DD/MM/YYYY' | 'YYYY-MM-DD' | 'YYYYMMDD'): string {
  const clean = isoDate.slice(0, 10);
  if (fmt === 'YYYY-MM-DD') return clean;
  if (fmt === 'YYYYMMDD') return clean.replace(/-/g, '');
  const [y, m, d] = clean.split('-');
  return `${d}/${m}/${y}`;
}

function formatAmount(centimes: number, fmt: 'decimal_dot' | 'decimal_comma' | 'centimes'): string {
  if (fmt === 'centimes') return String(centimes);
  const whole = Math.floor(centimes / 100);
  const dec = String(centimes % 100).padStart(2, '0');
  return fmt === 'decimal_comma' ? `${whole},${dec}` : `${whole}.${dec}`;
}

function csvCell(v: string, sep: string): string {
  // Guard formula triggers for spreadsheet consumers without breaking pure numeric RIBs or decimal amounts.
  const safe = /^[=+\-@\t\r]/.test(v) && !/^-?[0-9]+([.,][0-9]+)?$/.test(v) ? `'${v}` : v;
  if (safe.includes(sep) || safe.includes('"') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export async function unsealRib(
  masterKey: MasterKey,
  companyId: string,
  scope: 'employee' | 'bank' | 'supplier',
  targetId: string,
  keyId: string,
  wrappedKey: string,
  encB64: string,
): Promise<string> {
  const dataKey = unwrapKey(masterKey, companyId, keyId, wrappedKey);
  try {
    const prefix = scope === 'employee' ? 'mosaid-employee-rib-v1' : scope === 'supplier' ? 'mosaid-supplier-rib-v1' : 'mosaid-bank-rib-v1';
    const context = [prefix, companyId, targetId].join(':');
    const enc = Buffer.from(encB64, 'base64');
    const parts: Buffer[] = [];
    for await (const part of decryptStream(Readable.from([enc]), dataKey, context)) {
      parts.push(part);
    }
    return Buffer.concat(parts).toString('utf8').trim();
  } finally {
    dataKey.fill(0);
  }
}

/** Unseals and validates emitter and every virement beneficiary's 24-digit mod-97 RIB. Refuses naming the person if bad/missing. */
export async function validateAndUnsealTransferData(
  raw: RawTransferData,
  masterKey: MasterKey | null | undefined,
  overrideExecutionDate?: string,
): Promise<ValidatedTransferData> {
  if (!masterKey) throw new ApiError(500, 'internal');

  const bank = raw.bank_account;
  if (!bank.rib_enc_b64 || !bank.rib_key_id || !bank.wrapped_key) {
    throw new ApiError(409, 'rib_missing', bank.label);
  }
  let emitterPlain: string;
  try {
    emitterPlain = await unsealRib(
      masterKey, raw.company_id, 'bank', bank.id, bank.rib_key_id, bank.wrapped_key, bank.rib_enc_b64,
    );
  } catch {
    throw new ApiError(409, 'rib_unreadable', bank.label);
  }
  const emitter = readRib(emitterPlain);
  if (emitter.error) throw new ApiError(409, emitter.error, bank.label);
  const emitterRib = emitter.digits;

  if (raw.beneficiaries.length === 0) {
    throw new ApiError(409, 'run_empty');
  }

  const beneficiaries: ValidatedBeneficiary[] = [];
  let totalCentimes = 0;

  for (const b of raw.beneficiaries) {
    if (!b.rib_enc_b64 || !b.rib_key_id || !b.wrapped_key) {
      throw new ApiError(409, 'rib_missing', b.display_name);
    }
    let plain: string;
    try {
      plain = await unsealRib(
        masterKey, raw.company_id, 'employee', b.employee_id, b.rib_key_id, b.wrapped_key, b.rib_enc_b64,
      );
    } catch {
      throw new ApiError(409, 'rib_unreadable', b.display_name);
    }
    const account = readRib(plain);
    if (account.error) throw new ApiError(409, account.error, b.display_name);
    const valid = account.digits;
    beneficiaries.push({
      employeeId: b.employee_id,
      displayName: b.display_name,
      payslipNumber: b.payslip_number,
      netToPayCentimes: b.net_to_pay_centimes,
      rib: valid,
    });
    totalCentimes += b.net_to_pay_centimes;
  }

  return {
    companyName: raw.company_name,
    simtEmitterCode: raw.simt_emitter_code ?? null,
    emitterRib,
    emitterBankAccountId: bank.id,
    executionDate: (overrideExecutionDate ?? raw.execution_date).slice(0, 10),
    run: raw.run,
    beneficiaries,
    totalCentimes,
  };
}

/**
 * Generates Moroccan SIMT fixed-width virement file with operation type '34' (virements de salaires).
 * 500-byte CRLF records:
 *   - '10' Remittance header (type 34 at pos 39-40, currency MAD, 2 decimals, emitter RIB, company, date, ref)
 *   - '04' Credit transfer detail per beneficiary (type 34, seq, emitter RIB, beneficiary RIB, 15-digit centimes, name, ref, motif)
 *   - '11' Remittance trailer (type 34, 8-digit count, 18-digit total centimes)
 */
export function buildSimt34File(data: ValidatedTransferData, now: Date): GeneratedTransferFile {
  const execYmd = yyyymmdd(data.executionDate);
  const createdYmd = now.toISOString().slice(0, 10).replace(/-/g, '');
  const createdHms = now.toISOString().slice(11, 19).replace(/:/g, '');
  const runTag = data.run.number ?? `${data.run.year}-${String(data.run.month).padStart(2, '0')}`;
  const motif = `SALAIRE ${String(data.run.month).padStart(2, '0')}/${data.run.year}`;

  const bankCode = data.emitterRib.slice(0, 3);
  const locCode = data.emitterRib.slice(3, 6);
  const subscriberCode = (data.simtEmitterCode ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(subscriberCode)) {
    throw new ApiError(409, 'simt_emitter_code_missing');
  }

  const lines: string[] = [];

  // Record 10: Header (500 ASCII chars)
  const header =
    '10' +
    bankCode +
    locCode +
    subscriberCode +
    createdYmd +
    createdHms +
    '000001' +
    'MAD' +
    '2' +
    '34' +
    data.emitterRib +
    asciiSimt(data.companyName, 40) +
    execYmd +
    asciiSimt(runTag, 20) +
    ' '.repeat(368);
  lines.push(header);

  // Record 04: Individual transfer line (500 ASCII chars)
  data.beneficiaries.forEach((b, idx) => {
    const foldedName = asciiSimt(b.displayName, 40);
    if (!/[A-Z0-9]/.test(foldedName)) {
      throw new ApiError(409, 'simt_name_empty', b.displayName);
    }
    const line =
      '04' +
      '34' +
      padZero(idx + 1, 6) +
      data.emitterRib +
      b.rib +
      padZero(b.netToPayCentimes, 15) +
      foldedName +
      asciiSimt(b.payslipNumber, 20) +
      asciiSimt(motif, 50) +
      execYmd +
      ' '.repeat(309);
    lines.push(line);
  });

  // Record 11: Trailer (500 ASCII chars)
  const trailer =
    '11' +
    '34' +
    padZero(data.beneficiaries.length, 8) +
    padZero(data.totalCentimes, 18) +
    ' '.repeat(470);
  lines.push(trailer);

  const content = Buffer.from(lines.join('\r\n') + '\r\n', 'ascii');
  const sha256 = createHash('sha256').update(content).digest('hex');
  return {
    content,
    fileName: `virement-${runTag.toLowerCase()}-simt34.txt`,
    mimeType: 'text/plain; charset=ascii',
    sha256,
    totalCentimes: data.totalCentimes,
    beneficiaryCount: data.beneficiaries.length,
  };
}

/** Generates a configurable bank transfer CSV (columns, separator, date format, amount format). */
export function buildSalaryCsvFile(
  data: ValidatedTransferData,
  cfg?: TransferRequest['csv'],
): GeneratedTransferFile {
  const sep = cfg?.separator ?? ';';
  const dateFormat = cfg?.dateFormat ?? 'DD/MM/YYYY';
  const amountFormat = cfg?.amountFormat ?? 'decimal_dot';
  const includeHeader = cfg?.includeHeader ?? true;
  const columns = cfg?.columns ?? ['employee_name', 'rib', 'amount', 'reference', 'motif', 'execution_date'];

  const runTag = data.run.number ?? `${data.run.year}-${String(data.run.month).padStart(2, '0')}`;
  const motif = `SALAIRE ${String(data.run.month).padStart(2, '0')}/${data.run.year}`;
  const formattedExecDate = formatDate(data.executionDate, dateFormat);

  const headers: Record<(typeof columns)[number], string> = {
    employee_name: 'Beneficiaire',
    rib: 'RIB',
    amount: 'Montant',
    reference: 'Reference',
    motif: 'Motif',
    payslip_number: 'Bulletin',
    execution_date: 'Date execution',
    emitter_rib: 'RIB emetteur',
  };

  const rows: string[] = [];
  if (includeHeader) {
    rows.push(columns.map((c) => csvCell(headers[c], sep)).join(sep));
  }
  for (const b of data.beneficiaries) {
    const map: Record<(typeof columns)[number], string> = {
      employee_name: b.displayName,
      rib: b.rib,
      amount: formatAmount(b.netToPayCentimes, amountFormat),
      reference: b.payslipNumber,
      motif,
      payslip_number: b.payslipNumber,
      execution_date: formattedExecDate,
      emitter_rib: data.emitterRib,
    };
    rows.push(columns.map((c) => csvCell(map[c], sep)).join(sep));
  }

  const content = Buffer.from(rows.join('\r\n') + '\r\n', 'utf8');
  const sha256 = createHash('sha256').update(content).digest('hex');
  return {
    content,
    fileName: `virement-${runTag.toLowerCase()}.csv`,
    mimeType: 'text/csv; charset=utf-8',
    sha256,
    totalCentimes: data.totalCentimes,
    beneficiaryCount: data.beneficiaries.length,
  };
}
