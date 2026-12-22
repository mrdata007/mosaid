// Reads a bank statement file (CSV or Excel) into signed lines, for the person to check before they are saved; nothing is saved here.
// This is money: a line is read for certain, or left out because it is not an operation (and the person is told), or the file is
// refused with the line and the column. What reads two ways is never guessed: a sign, a date, a total.
import {
  BANK_STATEMENT_MAX_ROWS, decodeText, IMPORT_MAX_ROWS, isFormulaNoValue, normalizeDigits, parseCsv, parseDate, parseMoney,
  type ImportCell, type StatementFileIssue, type StatementSkippedLine, type StatementUnreadPart,
} from '@erp/contract';
import { columnLetter, ImportFileError, parseUpload } from '../imports/parse.js';
import { XLSX_LIMITS } from '../imports/xlsx-safe.js';
import { balanceWords, direction, fieldOf, isDirham, type Field } from './statement-words.js';

export interface StatementLine {
  date: string;
  label: string;
  amount: bigint;
  balance: bigint | null;
}

/** The file opened, but it cannot be read for certain: every fault with its place. The values are the file's own: mask them before they leave. */
export class StatementRefusal extends Error {
  constructor(public issues: StatementFileIssue[]) {
    super('statement_refused');
    this.name = 'StatementRefusal';
  }
}

type Row = readonly ImportCell[];
interface Operation extends StatementLine {
  line: number;
  /** Where its amount stands and, when the file says it (« Débit », « Crédit », « Sens »), which way the money goes. */
  side: 'debit' | 'credit' | 'amount';
  way: 'out' | 'in' | null;
  written: { date: ImportCell; amount: ImportCell };
}
/** The balance printed on a line: after an operation, or alone (null). */
interface Printed {
  line: number;
  operation: Operation | null;
  balance: bigint | null;
}

// ---- cells ----------------------------------------------------------------------------------------------------------------

const textOf = (cell: ImportCell) => (typeof cell === 'number' || (typeof cell === 'string' && !isFormulaNoValue(cell)) ? String(cell) : '');
/** Nothing in the cell, or the dash that says so. */
const isBlank = (cell: ImportCell) => cell === null || /^[-–—]$/.test(String(cell));

/** Centimes, or null when the cell is not an amount. A sign inside brackets says two things at once. */
function cents(cell: ImportCell): bigint | null {
  if (typeof cell === 'string' && /^\(\s*[+-]/.test(cell)) return null;
  const parsed = parseMoney(typeof cell === 'string' ? cell.replace(/^\+\s*(?=\d)/, '') : cell);
  return parsed.ok ? BigInt(parsed.centimes) : null;
}

/** The day written first, then the month: 21/12/2026, 21-12-26 (this century). An Excel date comes as 2026-12-21. Never the month first. */
function dayOf(cell: ImportCell): string | null {
  const parsed = parseDate(normalizeDigits(textOf(cell)).replace(/^(\d{1,2}[/.-]\d{1,2}[/.-])(\d\d)(?!\d)/, (_, dayMonth: string, year: string) => dayMonth + '20' + year));
  return parsed.ok ? parsed.date : null;
}
const NUMBERS_OF_DATE = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})(?!\d)/;

// ---- the headings ---------------------------------------------------------------------------------------------------------

/** Lines looked at for the headings: the bank writes its name, the account and the period above them. */
const HEADING_ROWS = 50;

function columnsOf(row: Row): { field: Field; index: number }[] {
  const named = row.flatMap((cell, index) => {
    const found = fieldOf(textOf(cell));
    return found ? [{ ...found, index }] : [];
  });
  return named.filter(c => !c.instead || !named.some(other => other.field === c.field && !other.instead));
}
type Columns = ReturnType<typeof columnsOf>;
const has = (columns: Columns, ...fields: Field[]) => fields.every(field => columns.some(c => c.field === field));
const hasAmounts = (columns: Columns) => has(columns, 'amount') || has(columns, 'debit', 'credit');
const isHeading = (columns: Columns) => has(columns, 'date', 'label') && hasAmounts(columns);

/** The separator is the one that makes a line of headings: a title above them (« BANQUE EXEMPLE ») holds none and must not decide. */
function withSeparator(bytes: Buffer): Buffer {
  const text = decodeText(bytes)?.text.replace(/^\uFEFF/, '');
  if (!text || /^sep=/i.test(text)) return bytes;
  const top = text.split(/\r\n?|\n/, HEADING_ROWS).join('\n');
  for (const mark of [';', '\t', ',']) {
    let rows: string[][];
    try {
      rows = parseCsv(`sep=${mark}\n${top}`, { maxFields: XLSX_LIMITS.maxColumnIndex });
    } catch {
      continue; // a quote opened in these lines and closed after them, or more columns than parseUpload takes
    }
    if (rows.some(row => isHeading(columnsOf(row)))) {
      const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
      return Buffer.concat([Buffer.from(`sep=${mark}\n`), bom ? bytes.subarray(3) : bytes]);
    }
  }
  return bytes;
}

/** The line of headings and where each column stands, or why there is none that can be trusted. `hidden`: the columns hidden in Excel.
 *  `elsewhere`: the sheet read, named when the statement may be on another one. */
function findHeading(table: readonly Row[], firstLine: number, hidden: ReadonlySet<number>, elsewhere: StatementFileIssue[]): { top: number; at: Map<Field, number> } {
  const read = table.slice(0, HEADING_ROWS).map(columnsOf);
  const top = read.findIndex(isHeading);
  if (top < 0) {
    const kinds = (columns: Columns) => new Set(columns.map(c => c.field)).size;
    const best = read.reduce((a, columns, i) => (kinds(columns) > kinds(read[a]!) ? i : a), 0);
    const columns = read[best]!;
    if (kinds(columns) < 2) throw new StatementRefusal([{ kind: 'headings', line: null, column: null, value: '' }, ...elsewhere]);
    const value = table[best]!.map(textOf).filter(Boolean).join(' · ');
    const missing = [
      ...(has(columns, 'date') ? [] : ['dateColumn' as const]),
      ...(has(columns, 'label') ? [] : ['labelColumn' as const]),
      ...(hasAmounts(columns) ? [] : ['amountColumn' as const]),
    ];
    throw new StatementRefusal([...missing.map(kind => ({ kind, line: firstLine + best, column: null, value })), ...elsewhere]);
  }
  // Left out, a hidden « Devise » or « Sens » would change what the file says; read, it would say what the person cannot see.
  const unseen = read[top]!.filter(c => hidden.has(c.index));
  if (unseen.length) {
    throw new StatementRefusal(unseen.map(c => ({ kind: 'hiddenColumn', line: firstLine + top, column: textOf(table[top]![c.index]!), value: '' })));
  }
  const at = new Map<Field, number>();
  const twice: [number, number][] = [];
  for (const { field, index } of read[top]!) {
    if (at.has(field)) twice.push([at.get(field)!, index]);
    else at.set(field, index);
  }
  const split = at.get('debit') ?? at.get('credit');
  if (at.has('amount') && split !== undefined) twice.push([at.get('amount')!, split]);
  if (twice.length) {
    throw new StatementRefusal(twice.map(([a, b]) => ({ kind: 'twoColumns', line: firstLine + top, column: textOf(table[top]![a]!), value: textOf(table[top]![b]!) })));
  }
  return { top, at };
}

// ---- what the file as a whole says ----------------------------------------------------------------------------------------

const size = (n: bigint) => (n < 0n ? -n : n);

/** From one printed balance to the next: `moved` must be the amount of the line `of` (0 for a balance alone). */
interface Step {
  of: Printed;
  moved: bigint;
}
const amountOf = (printed: Printed) => printed.operation?.amount ?? 0n;
const agrees = (step: Step) => step.moved === amountOf(step.of);

/**
 * What each line moved, by the balances printed: with the oldest line first, and with the newest first. A reading whose sizes do not fit is
 * left out. With none (one balance per day, a line missing) they prove nothing, and the database compares them again on import.
 */
function readingsOf(printed: readonly Printed[]): Step[][] {
  const pairs = printed.slice(1).map((below, i) => ({ above: printed[i]!, below })).filter(p => p.above.balance !== null && p.below.balance !== null);
  const step = (of: Printed, from: Printed): Step => ({ of, moved: of.balance! - from.balance! });
  return [pairs.map(p => step(p.below, p.above)), pairs.map(p => step(p.above, p.below))]
    .filter(steps => steps.every(s => size(s.moved) === size(amountOf(s.of))));
}

/** Dates whose day and month (or, on two figures, day and year) may be swapped: which doubt, and the first line that raises it. */
function doubtfulDate(operations: readonly Operation[]): { kind: 'dateOrder' | 'mixedDates'; operation: Operation } | null {
  const written = operations.map(operation => ({ operation, n: NUMBERS_OF_DATE.exec(normalizeDigits(textOf(operation.written.date)))! }));
  const yearLeads = (w: (typeof written)[number]) => w.n[1]!.length === 4;
  const first = written[0]!;
  // An Excel that reads the month first turns 03/12/2026 into a date (12 March) and leaves 21/12/2026 as text.
  const other = written.find(w => yearLeads(w) !== yearLeads(first));
  if (other) return { kind: 'mixedDates', operation: other.operation };
  if (yearLeads(first)) return null;
  // The day is the figure that changes most from line to line.
  const figures = (i: number) => new Set(written.map(w => Number(w.n[i])));
  const [days, months, years] = [figures(1), figures(2), figures(3)];
  const monthFirst = months.size > days.size && [...days].every(day => day <= 12);
  const yearFirst = years.size > days.size && [...years].every(year => year <= 31);
  return monthFirst || yearFirst ? { kind: 'dateOrder', operation: first.operation } : null;
}

// ---- the file -------------------------------------------------------------------------------------------------------------

export interface StatementFile {
  lines: StatementLine[];
  /** The lines that are not operations, in the order of the file. */
  skipped: StatementSkippedLine[];
  /** What else the workbook holds: its other sheets, the hidden columns that do not count. */
  unread?: StatementUnreadPart[];
}

/** The operations of a statement file. Throws ImportFileError (not a file we open) or StatementRefusal. */
export async function readStatement(bytes: Buffer): Promise<StatementLine[]> {
  return (await readStatementFile(bytes)).lines;
}

/** readStatement, with the lines it left out. */
export async function readStatementFile(bytes: Buffer): Promise<StatementFile> {
  const sheet = await parseUpload(withSeparator(bytes), { maxRows: IMPORT_MAX_ROWS, keepHidden: true });
  const others = sheet.sheets.filter(s => !s.hidden && !s.empty && s.name !== sheet.sheetName);
  const elsewhere: StatementFileIssue[] = others.length ? [{ kind: 'sheet', line: null, column: null, value: sheet.sheetName ?? '' }] : [];
  const hidden = new Set(sheet.hiddenAt);
  const whole: Row[] = [sheet.headers.map(h => h || null), ...sheet.rows];
  const { top, at } = findHeading(whole, sheet.headerRow, hidden, elsewhere);
  const heading = (field: Field) => textOf(whole[top]![at.get(field)!]!);
  const below = whole.slice(top + 1);
  const unread: StatementUnreadPart[] = [
    ...others.map(s => ({ kind: 'sheet' as const, name: s.name })),
    ...[...hidden].filter(index => below.some(row => (row[index] ?? null) !== null))
      .map(index => ({ kind: 'hiddenColumn' as const, name: textOf(whole[top]![index] ?? null) || columnLetter(index) })),
  ];
  const table = hidden.size ? whole.map(row => row.map((cell, index) => (hidden.has(index) ? null : cell))) : whole;

  const operations: Operation[] = [];
  const printed: Printed[] = [];
  const skipped: StatementSkippedLine[] = [];
  const toProve: number[] = [];
  const issues: StatementFileIssue[] = [];
  const stop = () => {
    if (issues.length) throw new StatementRefusal(issues);
  };

  table.slice(top + 1).forEach((row, i) => {
    if (row.every(cell => cell === null)) return;
    const line = sheet.headerRow + top + 1 + i;
    const cell = (field: Field): ImportCell => row[at.get(field) ?? -1] ?? null;
    const refuse = (kind: StatementFileIssue['kind'], field?: Field) => {
      const value = field ? cell(field) : null;
      issues.push({
        kind: !field ? kind : value === null ? 'missing' : isFormulaNoValue(value) ? 'formula' : kind,
        line, column: field ? heading(field) : null, value: textOf(value),
      });
    };

    const date = dayOf(cell('date'));
    const label = textOf(cell('label'));
    // What the line says: its label, with what stands in the date column when that is not a date; else whatever it holds.
    const said = [date ? '' : textOf(cell('date')), label].filter(Boolean).join(' ') || row.map(textOf).filter(Boolean).join(' ');
    const sides = (['debit', 'credit', 'amount'] as const).filter(field => !isBlank(cell(field)));
    const filled = sides.filter(field => cents(cell(field)) !== 0n);
    const skip = (kind: StatementSkippedLine['kind']) => {
      skipped.push({ line, kind, text: said });
      const balance = cents(cell('balance'));
      if (balance !== null && filled.length < 2) printed.push({ line, operation: null, balance }); // a total of both sides may carry its net there
    };

    if ([...at.values()].every(index => row[index] === table[top]![index])) return skip('text'); // the headings again, on each printed page
    const carried = balanceWords(said);
    if (carried === 'sure' || (carried && !(date && filled.length === 1))) return skip('balance');
    if (carried) return refuse('total', 'label');
    const [side] = filled;
    if (!side) {
      if (sides.length) return skip('zero'); // 0,00 is written: nothing moved
      const alone = !isBlank(cell('balance'));
      if (label && !date && NUMBERS_OF_DATE.test(normalizeDigits(textOf(cell('date'))))) return refuse('date', 'date');
      if (label && date && !alone) return refuse('noAmount');
      // « ARRETE DE COMPTE »: a balance if it is the one of the line before (checked below), else an operation that lost its amount
      if (label && date) toProve.push(line);
      return skip(alone ? 'balance' : 'text');
    }

    const faults = issues.length;
    if (!date) refuse('date', 'date');
    if (!label) refuse('missing', 'label');
    if (label.length > 2000) refuse('tooLong', 'label');
    if (at.has('currency') && !isDirham(textOf(cell('currency')))) refuse('currency', 'currency');
    const amount = cents(cell(side));
    for (const field of filled) if (cents(cell(field)) === null) refuse('amount', field);
    if (filled.length > 1) refuse('bothSides');
    let way: Operation['way'] = side === 'debit' ? 'out' : side === 'credit' ? 'in' : null;
    if (at.has('direction')) {
      const says = direction(textOf(cell('direction')));
      if (!says || (way && says !== way)) refuse('direction', 'direction');
      way = says;
    }
    const balance = isBlank(cell('balance')) ? null : cents(cell('balance'));
    if (balance === null && !isBlank(cell('balance'))) refuse('amount', 'balance');
    if (issues.length > faults || !date || amount === null) return;
    const operation: Operation = { line, date, label, amount, balance, side, way, written: { date: cell('date'), amount: cell(side) } };
    operations.push(operation);
    printed.push({ line, operation, balance });
  });
  stop();
  const amountLost = (line: number) => issues.push({ kind: 'noAmount', line, column: null, value: '' });
  if (!operations.length) {
    toProve.forEach(amountLost);
    stop();
    throw new StatementRefusal([{ kind: 'empty', line: null, column: null, value: '' }, ...elsewhere]);
  }
  if (operations.length > BANK_STATEMENT_MAX_ROWS) throw new ImportFileError('too_many_rows');

  const doubt = (kind: StatementFileIssue['kind'], operation: Operation, field: Field, value: ImportCell) =>
    issues.push({ kind, line: operation.line, column: heading(field), value: textOf(value) });
  const swapped = doubtfulDate(operations);
  if (swapped) doubt(swapped.kind, swapped.operation, 'date', swapped.operation.written.date);

  // A bank may write every debit with a minus: it is still money out. On some of them only, it may be a debit given back. When the file has
  // one debit, nothing tells which: the balances must say it (below).
  const debits = operations.filter(o => o.way === 'out');
  const minusIsOut = debits.every(o => o.amount < 0n);
  const onlyDebit = minusIsOut && debits.length === 1 ? debits[0]! : null;
  for (const o of operations) {
    if (!o.way) continue;
    if (o.amount < 0n && !(o.way === 'out' && minusIsOut)) doubt('sign', o, o.side, o.written.amount);
    o.amount = o.way === 'out' ? -size(o.amount) : size(o.amount);
  }
  stop();

  const readings = readingsOf(printed);
  const steps = readings.find(r => r.every(agrees)) ?? readings[0] ?? [];
  const compared = new Set(steps.map(s => s.of.line));
  toProve.filter(line => !compared.has(line)).forEach(amountLost);
  // Proved: the balances give the line its sign, whichever end of the file is the oldest.
  const agreed = readings.map(r => new Set(r.filter(agrees).map(s => s.of.line)));
  const proved = (o: Operation) => agreed.length > 0 && agreed.every(lines => lines.has(o.line));
  // One amount column and no « Sens »: the minus of the money out must be seen, or a plus on all the money in, or the balances must say it.
  const plus = (o: Operation) => textOf(o.written.amount).startsWith('+');
  const lone = operations.filter(o => !o.way);
  const bare = lone.find(o => o.amount > 0n && !plus(o));
  const minusSeen = lone.some(o => o.amount < 0n) && !lone.some(plus);
  if (bare && !minusSeen && !lone.every(proved)) doubt('unsigned', bare, 'amount', bare.written.amount);
  else for (const s of steps) if (s.of.operation && !agrees(s)) doubt('balances', s.of.operation, s.of.operation.side, s.of.operation.written.amount);
  if (onlyDebit && !proved(onlyDebit) && !issues.some(i => i.line === onlyDebit.line)) doubt('sign', onlyDebit, onlyDebit.side, onlyDebit.written.amount);
  stop();

  return { lines: operations.map(({ date, label, amount, balance }) => ({ date, label, amount, balance })), skipped, ...(unread.length ? { unread } : {}) };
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
