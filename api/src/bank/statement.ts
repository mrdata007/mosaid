import {
  IMPORT_MAX_ROWS, isFormulaNoValue, normHeader, parseDate, parseMoney, type ImportCell,
} from '@erp/contract';
import { ImportFileError, parseUpload } from '../imports/parse.js';

const fields = [
  { key: 'date', aliases: ['Date', 'Date opération', 'Date comptable'] },
  { key: 'label', aliases: ['Libellé', 'Description', 'Désignation', 'Libellé opération'] },
  { key: 'debit', aliases: ['Débit'] },
  { key: 'credit', aliases: ['Crédit'] },
  { key: 'amount', aliases: ['Montant', 'Montant MAD'] },
  { key: 'currency', aliases: ['Devise', 'Code devise', 'Currency'] },
  { key: 'balance', aliases: ['Solde', 'Solde après opération', 'Solde progressif'] },
];

export interface StatementLine {
  date: string;
  label: string;
  amount: bigint;
  balance: bigint | null;
}

function invalid(): never {
  throw new ImportFileError('unsupported_type');
}

function money(value: ImportCell): bigint {
  if (typeof value === 'string') {
    if (/^\(\s*[+-]/.test(value)) invalid();
    if (/^\+\d/.test(value)) value = value.slice(1);
  }
  const parsed = parseMoney(value);
  if (!parsed.ok) invalid();
  return BigInt(parsed.centimes);
}

export async function readStatement(bytes: Buffer): Promise<StatementLine[]> {
  const { headers, rows } = await parseUpload(bytes, { maxRows: IMPORT_MAX_ROWS, headerFields: fields });
  const columns = new Map<string, number>();
  headers.forEach((header, index) => {
    const field = fields.find(f => f.aliases.some(alias => normHeader(alias) === normHeader(header)));
    if (!field) return;
    if (columns.has(field.key)) invalid();
    columns.set(field.key, index);
  });
  const split = columns.has('debit') && columns.has('credit');
  if (!columns.has('date') || !columns.has('label') ||
      (columns.has('amount') ? columns.has('debit') || columns.has('credit') : !split)) invalid();

  const lines: StatementLine[] = [];
  for (const row of rows) {
    if (row.every(cell => cell === null)) continue;
    const cell = (key: string) => row[columns.get(key) ?? -1] ?? null;
    if (columns.has('currency') && !['MAD', 'DH', 'DHS'].includes(String(cell('currency')).toUpperCase())) invalid();
    const date = parseDate(cell('date'));
    const label = cell('label');
    if (!date.ok || typeof label !== 'string' || isFormulaNoValue(label)) invalid();
    let amount: bigint;
    if (split) {
      const debit = money(cell('debit') ?? 0);
      const credit = money(cell('credit') ?? 0);
      if (debit < 0n || credit < 0n || (debit > 0n && credit > 0n)) invalid();
      amount = credit - debit;
    } else {
      amount = money(cell('amount'));
    }
    if (!amount) invalid();
    const balance = cell('balance');
    lines.push({ date: date.date, label, amount, balance: balance === null ? null : money(balance) });
  }
  return lines;
}

interface Period {
  start: string;
  end: string;
  opening: bigint;
  closing: bigint;
}

type Discrepancy =
  | { issue: 'opening' | 'closing'; gap: bigint }
  | { issue: 'date'; line: number }
  | { issue: 'running'; line: number; gap: bigint };

/** Preview only. The database must repeat the checks against the locked account before matching. */
export function checkStatement(period: Period, lines: StatementLine[], previousClosing: bigint | null): Discrepancy[] {
  const issues: Discrepancy[] = [];
  let balance = period.opening;
  if (previousClosing !== null && balance !== previousClosing) {
    issues.push({ issue: 'opening', gap: balance - previousClosing });
  }
  lines.forEach((line, index) => {
    balance += line.amount;
    if (line.date < period.start || line.date > period.end) issues.push({ issue: 'date', line: index + 1 });
    if (line.balance !== null && line.balance !== balance) {
      issues.push({ issue: 'running', line: index + 1, gap: line.balance - balance });
    }
  });
  if (balance !== period.closing) issues.push({ issue: 'closing', gap: period.closing - balance });
  return issues;
}
