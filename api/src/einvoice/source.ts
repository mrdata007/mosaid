// The one way to read a stored invoice for UBL (every UBL caller goes through here). 1569 (lead decision 2026-12-17):
// no UBL for a facture d'acompte, a document carrying deduction lines, or a credit note correcting a deposit, until
// that mapping is verified. app.invoice_ubl_source does not say any of that, so it is read here first, as the caller
// (RLS), and refused with einvoice_deposit_unsupported (422 at the route) before any source is built.
import { EinvoiceError, type EinvoiceInput } from './types.js';

/** A caller-scoped query (an executor connection's query, or a test's): rows of the statement. */
export type UblQuery = <T>(sql: string, params: unknown[]) => Promise<T[]>;

export async function readUblSource(query: UblQuery, invoiceId: string): Promise<EinvoiceInput | null> {
  const dep = await query<{ blocked: boolean }>(
    `SELECT i.is_deposit
            OR EXISTS (SELECT 1 FROM public.invoice_lines l
                        WHERE l.company_id = i.company_id AND l.invoice_id = i.id AND l.deducts_invoice_id IS NOT NULL)
            OR EXISTS (SELECT 1 FROM public.invoices c
                        WHERE c.company_id = i.company_id AND c.id = i.corrects_invoice_id AND c.is_deposit) AS blocked
       FROM public.invoices i
      WHERE i.company_id = app.current_company_id() AND i.id = $1`,
    [invoiceId],
  );
  if (dep[0]?.blocked) {
    throw new EinvoiceError('einvoice_deposit_unsupported', 'Deposit invoices and deposit deductions cannot be sent as e-invoices yet');
  }
  const rows = await query<{ invoice: EinvoiceInput | null }>('SELECT app.invoice_ubl_source($1) AS invoice', [invoiceId]);
  return rows[0]?.invoice ?? null;
}
