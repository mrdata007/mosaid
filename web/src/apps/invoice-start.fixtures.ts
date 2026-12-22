// The invoice series of an invented company (tests, no API): where it stands (company.invoice_numbering), the owner's
// first number (company.set_invoice_start_number, with 1162's refusals) and the number a draft gets (invoices.next_number).
import { companyInvoiceNumbering, companySetInvoiceStartNumber, invoicesNextNumber, type OpInput } from '@erp/contract';
import { fixture, type FixtureEntry } from '../api/transport';
import { printedNumber } from './invoice-start.logic';

const FORMAT = '{kind_prefix}-{year}-{number:0000}';

export interface StartNumberInit {
  /** The next invoice's number (1 unless said: nothing chosen yet). */
  next?: number;
  /** The highest imported invoice of the year. */
  highest?: { ref: string; number: number };
  /** An invoice already has its official number. */
  started?: boolean;
  /** false = a role without numbering.view: the next number is not said. */
  counter?: boolean;
}

export function startNumberServer(init: StartNumberInit = {}): { entries: FixtureEntry[]; state: { next: number; started: boolean } } {
  const state = { next: init.next ?? 1, started: init.started ?? false };
  return {
    state,
    entries: [
      fixture(companyInvoiceNumbering, (i) => ({
        year: i.year ?? 2026,
        started: state.started,
        nextNumber: init.counter === false ? null : state.next,
        highestImported: init.highest ?? null,
      })),
      {
        op: companySetInvoiceStartNumber,
        answer: (raw) => {
          const i = raw as OpInput<typeof companySetInvoiceStartNumber>;
          if (state.started) return { status: 409, body: { code: 'already_decided' } };
          state.next = i.nextNumber;
          return { status: 200, body: { data: { displayNumber: printedNumber(FORMAT, i.year, i.nextNumber), warning: null } } };
        },
      },
      fixture(invoicesNextNumber, () => ({ displayNumber: printedNumber(FORMAT, 2026, state.next) })),
    ],
  };
}
