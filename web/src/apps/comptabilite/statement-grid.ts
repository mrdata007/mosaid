// Rapprocher › Saisir un relevé (BTP-005 / EPI-011, trade swarm 2026-11-26): reading the typed or previewed grid
// before bank_statements.grid. Every line is checked here and each fault is named with its line number, so the
// person never meets a bare "Une erreur est survenue". Accepted, as people type them:
//   date      2026-11-26, 26/11/2026, 26-11-2026 or 26.11.2026 (a real calendar day)
//   amount    200.00, +200.00, 200,00, -1 500,00, 1.500,00, 1,500.00, (200,00), 200 DH (signed: + in, - out; never 0)
//   balance   optional 4th column, same writing as the amount
//   separator ';' (spaces around it are fine), or tabs from an Excel paste
// Money stays integer centimes (contract parseMoney); nothing is rounded.
import { parseCsv, parseMoney } from '@erp/contract';

export type StatementRow = [date: string, label: string, amount: string, balance: string | null];
export type GridIssueKind = 'columns' | 'date' | 'label' | 'amount' | 'zero' | 'balance' | 'separator';
export interface GridIssue {
  /** Line of the text box (1 = first line). */
  line: number;
  kind: GridIssueKind;
  /** What was typed (trimmed), for the message. */
  value: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A statement date -> ISO AAAA-MM-JJ, or null when it is not a real day in one of the accepted writings. */
export function statementDate(text: string): string | null {
  const s = text.trim();
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (r) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d || y < 1900) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** A statement amount -> centimes (a leading + is allowed), or null when unreadable or ambiguous. */
export function statementAmount(text: string): number | null {
  const s = text.trim().replace(/^\+\s*/, '');
  if (s === '') return null;
  const parsed = parseMoney(s);
  return parsed.ok ? parsed.centimes : null;
}

/** First cell of a pasted header line: "Date", "Date opération", "Date de valeur", "Jour", "التاريخ". */
const HEADER_DATE = /^(date|jour|التاريخ|تاريخ)(\s|$)/i;

/** The text box -> rows for bank_statements.grid, or the faults line by line (never both). */
export function parseStatementGrid(text: string): { rows: StatementRow[]; issues: GridIssue[] } {
  // ';' is the documented separator: when one is typed, it wins over the comma of "200,00"
  const sepLine = /^\s*sep=/i.test(text);
  // PR #63 review: a comma-separated paste is refused (its "200,00" would split into two columns); ask for ';'
  if (!sepLine && !text.includes(';') && !text.includes('\t') && text.includes(',')) {
    const at = text.split(/\r?\n/).findIndex((l) => l.trim() !== '');
    return { rows: [], issues: [{ line: at < 0 ? 1 : at + 1, kind: 'separator', value: ',' }] };
  }
  const records = parseCsv(!sepLine && text.includes(';') ? 'sep=;\n' + text : text);
  const first = sepLine ? 2 : 1;
  const rows: StatementRow[] = [];
  const issues: GridIssue[] = [];
  let seenData = false;
  records.forEach((raw, i) => {
    const line = first + i;
    const cells = raw.map((c) => c.trim());
    while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
    if (cells.length === 0) return;
    // a header line ("Date ; Libellé ; Montant ; Solde") pasted with the rows is skipped; any other unreadable first
    // line is named like the others (PR #63 review: never dropped silently)
    if (!seenData && HEADER_DATE.test(cells[0] ?? '') && statementAmount(cells[2] ?? '') === null) return;
    seenData = true;
    if (cells.length < 3 || cells.length > 4) {
      issues.push({ line, kind: 'columns', value: String(cells.length) });
      return;
    }
    const [dateText, label, amountText, balanceText] = cells as [string, string, string, string | undefined];
    const date = statementDate(dateText);
    const amount = statementAmount(amountText);
    const balance = balanceText === undefined ? null : statementAmount(balanceText);
    const before = issues.length;
    if (date === null) issues.push({ line, kind: 'date', value: dateText });
    if (label === '' || label.length > 2000) issues.push({ line, kind: 'label', value: label });
    if (amount === null) issues.push({ line, kind: 'amount', value: amountText });
    else if (amount === 0) issues.push({ line, kind: 'zero', value: amountText });
    if (balanceText !== undefined && balance === null) issues.push({ line, kind: 'balance', value: balanceText });
    if (issues.length === before) rows.push([date!, label, String(amount), balance === null ? null : String(balance)]);
  });
  return issues.length ? { rows: [], issues } : { rows, issues };
}

export type HeaderIssue = 'start' | 'end' | 'period' | 'opening' | 'closing' | 'empty';

/** The fields above the grid: both dates (Du before Au) and both balances. */
export function statementHeaderIssues(h: { start: string; end: string; opening: string; closing: string }, rowCount: number): HeaderIssue[] {
  const out: HeaderIssue[] = [];
  const start = statementDate(h.start);
  const end = statementDate(h.end);
  if (start === null) out.push('start');
  if (end === null) out.push('end');
  if (start !== null && end !== null && start > end) out.push('period');
  if (statementAmount(h.opening) === null) out.push('opening');
  if (statementAmount(h.closing) === null) out.push('closing');
  if (rowCount === 0) out.push('empty');
  return out;
}
