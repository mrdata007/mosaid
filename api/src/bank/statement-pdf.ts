// Reads a bank statement in PDF into signed lines. One layout is known: Attijariwafa bank's (2026). A PDF has no table, only texts and their
// places, and the headings of the columns are part of the printed form, not text. So the two columns of amounts are those of « TOTAL
// MOUVEMENTS », debit then credit, and an operation is a debit or a credit by the one its amount ends under. Nothing is taken unless every
// total of the statement is found again: its debits, its credits, and its final balance from the first one.
import { BANK_STATEMENT_MAX_ROWS, parseDate, type StatementFileIssue } from '@erp/contract';
import { ImportFileError, parsePdf, type PdfText } from '../imports/parse.js';
import { StatementRefusal, type StatementFile } from './statement.js';

const BANK = /attijariwafa bank/i;
/** The currency of the account, a line of its own in the header. */
const CURRENCY = /^DIRHAMS?\b/;
const AMOUNT = String.raw`(\d{1,3}(?: \d{3})*,\d{2})`;
const BALANCE = new RegExp(String.raw`^SOLDE (DEPART|FINAL) AU (\d{2} \d{2} \d{4}) ${AMOUNT}(?: (CREDITEUR|DEBITEUR))?$`);
const TOTALS = new RegExp(String.raw`^TOTAL MOUVEMENTS(?: ${AMOUNT}){0,2}$`);
const ONE_AMOUNT = new RegExp(`^${AMOUNT}$`);
/** The bank's code, day and month (no year), label, value date (against the label when that one fills its column), amount. */
const OPERATION = new RegExp(String.raw`^\d{4}[0-9A-Z]{2} (\d{2} \d{2}) (.+?) ?\d{2} \d{2} \d{4} ${AMOUNT}$`);
/** What an operation has and nothing else on the page: its code and day, or an amount at the end of the line. */
const LIKE_OPERATION = /^\d{4}[0-9A-Z]{2} \d{2} \d{2} |\d,\d{2}$/;

interface Line {
  page: number;
  y: number;
  texts: PdfText[];
  said: string;
}

/** The texts at one height of a page are one line, read from left to right; a gap between two of them is a space. */
function linesOf(texts: readonly PdfText[]): Line[] {
  const lines: Line[] = [];
  for (const text of [...texts].sort((a, b) => a.page - b.page || b.y - a.y)) {
    const last = lines.at(-1);
    if (last && last.page === text.page && last.y - text.y <= 2) last.texts.push(text);
    else lines.push({ page: text.page, y: text.y, texts: [text], said: '' });
  }
  for (const line of lines) {
    line.texts.sort((a, b) => a.left - b.left);
    line.said = line.texts.map((t, i) => (i > 0 && t.left - line.texts[i - 1]!.right > 1 ? ' ' : '') + t.text).join('').replace(/\s+/g, ' ').trim();
  }
  return lines;
}

const cents = (amount: string) => BigInt(amount.replace(/[ ,]/g, ''));
const total = (column: PdfText | undefined) => (column ? cents(column.text) : 0n);
const under = (end: number, column: PdfText | undefined) => !!column && Math.abs(end - column.right) <= 2;
const dayOf = (text: string) => {
  const parsed = parseDate(text.replaceAll(' ', '/'));
  return parsed.ok ? parsed.date : null;
};
const refusal = (kind: StatementFileIssue['kind']) => new StatementRefusal([{ kind, line: null, column: null, value: '' }]);

/** The operations of a statement in PDF. Throws ImportFileError (not a PDF we open) or StatementRefusal. */
export async function readStatementPdf(bytes: Buffer): Promise<StatementFile> {
  const texts = await parsePdf(bytes).catch((err: unknown) => {
    throw err instanceof ImportFileError && err.cause === 'PasswordException' ? refusal('pdfPassword') : err;
  });
  if (!texts.length) throw refusal('pdfScan');
  // no line of a statement is that long; a file made to be slow has some
  const lines = linesOf(texts).filter(line => line.said.length <= 500);

  const balances = lines.flatMap((line, index) => {
    const [, which, date, amount, side] = BALANCE.exec(line.said) ?? [];
    return which && (side || !cents(amount!)) ? [{ which, index, date: dayOf(date!), cents: side === 'DEBITEUR' ? -cents(amount!) : cents(amount!) }] : [];
  });
  const totals = lines.flatMap((line, index) => (TOTALS.test(line.said) ? [{ index, amounts: line.texts.filter(t => ONE_AMOUNT.test(t.text.trim())) }] : []));
  if (!lines.some(line => BANK.test(line.said)) || balances.length + totals.length === 0) throw refusal('pdfBank');
  const [opening, closing] = balances;
  const [sums] = totals;
  if (balances.length !== 2 || totals.length !== 1 || opening!.which !== 'DEPART' || closing!.which !== 'FINAL'
    || !(opening!.index < sums!.index && sums!.index < closing!.index)) throw refusal('pdfOne');
  if (!lines.some(line => CURRENCY.test(line.said))) throw refusal('pdfCurrency');
  // A total alone (nothing came in, or nothing went out) is the debits if they lead to the final balance, else the credits, if they do.
  const [first, second] = sums!.amounts;
  const [debit, credit] = second || opening!.cents - total(first) === closing!.cents ? [first, second] : [undefined, first];

  /** The year is not printed: it is the one that puts the day between the two balances, when there is only one. */
  const bookedOn = (day: string) => {
    if (!opening!.date || !closing!.date) return null;
    const year = Number(opening!.date.slice(0, 4));
    const days = [year, year + 1, year + 2].map(y => dayOf(`${day} ${y}`)).filter(d => d !== null && d >= opening!.date! && d <= closing!.date!);
    return days.length === 1 ? days[0]! : null;
  };

  const operations: StatementFile['lines'] = [];
  const skipped: StatementFile['skipped'] = [];
  const unread: StatementFileIssue[] = [];
  let debits = 0n;
  let credits = 0n;
  for (const line of lines.slice(opening!.index + 1, sums!.index)) {
    const [, day, label, amount] = OPERATION.exec(line.said) ?? [];
    const date = day ? bookedOn(day) : null;
    const end = line.texts.at(-1)!.right;
    const out = under(end, debit);
    if (!date || out === under(end, credit)) {
      if (LIKE_OPERATION.test(line.said)) unread.push({ kind: 'pdfLine', line: line.page, column: null, value: line.texts.map(t => t.text.trim()).join(' | ') });
      continue;
    }
    const moved = cents(amount!);
    if (out) debits += moved;
    else credits += moved;
    if (moved) operations.push({ date, label: label!, amount: out ? -moved : moved, balance: null });
    else skipped.push({ line: operations.length + skipped.length + 1, kind: 'zero', text: label! });
  }
  // A line left aside is no operation when everything adds up without it (« REPORT », the bank's address).
  if (debits !== total(debit) || credits !== total(credit) || opening!.cents - debits + credits !== closing!.cents) {
    throw unread.length ? new StatementRefusal(unread) : refusal('pdfTotals');
  }
  if (!operations.length) throw refusal('empty');
  if (operations.length > BANK_STATEMENT_MAX_ROWS) throw new ImportFileError('too_many_rows');
  return { lines: operations, skipped };
}
