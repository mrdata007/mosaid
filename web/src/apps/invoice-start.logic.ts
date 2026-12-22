// The printed number of an invoice and the number inside it, in the company's own format (me.company.invoiceNumberFormat,
// 0035). Only to show what is being typed and to compare with the imported invoices: the number an invoice really gets,
// and the one said after a save, are the database's (app._company_display_number, app.set_invoice_start_number).
import { normalizeNumberText } from '../views/form/parse';

/** The highest number company.set_invoice_start_number takes (1162). */
export const LAST_NUMBER = 999_999_999;

/** "{kind_prefix}-{year}-{number:0000}", 2026, 451 -> "FA-2026-0451". Zeros are added in front, a number is never cut. */
export function printedNumber(format: string, year: number, n: number): string {
  return format
    .replace(/\{kind_prefix\}/g, 'FA')
    .replace(/\{year\}/g, String(year))
    .replace(/\{number(?::(0+))?\}/g, (_m, zeros?: string) => String(n).padStart(zeros?.length ?? 1, '0'));
}

/** The number inside a printed invoice number of that year ("FA-2026-0451" -> 451); null when it does not follow the format. */
export function numberIn(format: string, year: number, printed: string): number | null {
  const pattern = format
    .split(/(\{[^{}]*\})/)
    .map((part) => {
      if (part === '{kind_prefix}') return 'FA';
      if (part === '{year}') return String(year);
      return /^\{number(?::0+)?\}$/.test(part) ? '(\\d+)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  const n = Number(new RegExp(`^${pattern}$`).exec(printed)?.[1] ?? Number.NaN);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/** What is typed as the first number: a whole number from 1 to LAST_NUMBER, else null. Read when used, never rewritten in the field. */
export function parseFirstNumber(text: string): number | null {
  const s = normalizeNumberText(text);
  return /^\d{1,9}$/.test(s) && Number(s) >= 1 ? Number(s) : null;
}
