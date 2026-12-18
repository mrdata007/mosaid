// 1568 Facture d'acompte (REVIEW STOP: money), what the forms show of it. Display only: every figure is the
// database's (invoices.get deductions, orders.get invoices[].isDeposit / depositsAvailableCentimes); the web only
// says them, never computes a deposit.
// - A final invoice (or a credit note giving a deposit back): its deduction lines, one row per deposit (number, date,
//   HT, TVA, TTC, negative), read-only under the invoice lines.
// - The order: its deposit invoices (link to each, Brouillon until posted), the deposit still to deduct, and a warning
//   when the order is closed or fully invoiced with a deposit left over (lead decision 1: allowed, the deposit stays
//   owed to the customer until a credit note on it).
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Money } from '../../i18n/Money';
import { formatDateValue } from '../../views/list/widgets';
import { i18n } from '../../i18n';
import { INVOICE_PATH, recordPath } from './links';
import './factures.css';

const SEP = ' · ';

export interface Deduction {
  invoiceId: string;
  displayNumber: string | null;
  invoiceDate: string | null;
  htCentimes: number;
  vatCentimes: number;
  ttcCentimes: number;
  /** invoices.get: the deducted HT / VAT per rate (the database's sums of the deduction lines). */
  vatBreakdown?: { vatRateBp: number; htCentimes: number; vatCentimes: number }[];
}

/** "Acompte FA-2026-0003 du 12/12/2026" (the number alone when the deposit has no date). */
export function depositOfText(x: Pick<Deduction, 'displayNumber' | 'invoiceDate'>): string {
  const number = x.displayNumber ?? i18n.t('factureForm.draftTitle', { ns: 'ventes' });
  return x.invoiceDate
    ? i18n.t('factureForm.deduction', { ns: 'ventes', number, date: formatDateValue(x.invoiceDate) })
    : i18n.t('factureForm.deductionNoDate', { ns: 'ventes', number });
}

/**
 * The invoice before its deductions (the Montant HT / TVA / TTC rows above "Acompte …" and Net à payer): the stored
 * header minus the server's deduction lines (invoices.get deductions, their sums, negative). Integer centimes, the same
 * subtraction the PDF makes (api/src/pdf), so gross + deductions = the stored header exactly; nothing is re-rounded or
 * re-split here.
 */
export function grossOf(r: { htCentimes: number; vatCentimes: number; ttcCentimes: number }, deductions: readonly Deduction[]): { htCentimes: number; vatCentimes: number; ttcCentimes: number } {
  const sum = (f: (x: Deduction) => number) => deductions.reduce((n, x) => n + f(x), 0);
  return {
    htCentimes: r.htCentimes - sum((x) => x.htCentimes),
    vatCentimes: r.vatCentimes - sum((x) => x.vatCentimes),
    ttcCentimes: r.ttcCentimes - sum((x) => x.ttcCentimes),
  };
}

/**
 * 1571: depositOfText with the invoice number in its own unbreakable span (a narrow phone broke "FA-2026-0001" at
 * its hyphens). Same words; the number is cut out of the translated sentence, so the word order stays the language's.
 */
function DepositOf({ x }: { x: Pick<Deduction, 'displayNumber' | 'invoiceDate'> }) {
  const MARK = '\u0001';
  const number = x.displayNumber ?? i18n.t('factureForm.draftTitle', { ns: 'ventes' });
  const text = x.invoiceDate
    ? i18n.t('factureForm.deduction', { ns: 'ventes', number: MARK, date: formatDateValue(x.invoiceDate) })
    : i18n.t('factureForm.deductionNoDate', { ns: 'ventes', number: MARK });
  const [before, after] = text.split(MARK);
  if (after === undefined) return <>{depositOfText(x)}</>;
  return (
    <>
      {before}
      <span className="o-deposit-deductions__number">{number}</span>
      {after}
    </>
  );
}

const rateText = (bp: number) => (bp / 100).toFixed(bp % 100 === 0 ? 0 : 2).replace('.', ',');

/**
 * Under a final invoice's lines: each deposit deducted, read-only (with its VAT per rate when it has several). On a
 * credit note giving deposits back (restored) the block is titled "Acomptes rétablis". Nothing drawn when there is none.
 */
export function DeductionLines({ deductions, restored = false }: { deductions: readonly Deduction[]; restored?: boolean }) {
  const { t } = useTranslation('ventes');
  if (deductions.length === 0) return null;
  return (
    <section className="o-deposit-deductions" aria-labelledby="deposit-deductions-title" data-testid="deposit-deductions">
      <h3 className="o-deposit-deductions__title" id="deposit-deductions-title">
        {t(restored ? 'factureForm.restoredTitle' : 'factureForm.deductionsTitle')}
      </h3>
      <table className="o-deposit-deductions__table">
        <thead>
          <tr>
            <th scope="col">{t('factureForm.deductionsDeposit')}</th>
            <th scope="col" data-num>
              {t('factureForm.deductionsHt')}
            </th>
            <th scope="col" data-num>
              {t('factureForm.deductionsVat')}
            </th>
            <th scope="col" data-num>
              {t('factureForm.deductionsTtc')}
            </th>
          </tr>
        </thead>
        <tbody>
          {deductions.flatMap((x) => [
            <tr key={x.invoiceId}>
              <th scope="row">
                <Link className="o-link" to={recordPath(INVOICE_PATH, x.invoiceId)}>
                  <DepositOf x={x} />
                </Link>
              </th>
              <td data-num data-label={t('factureForm.deductionsHt')}>
                <Money centimes={x.htCentimes} />
              </td>
              <td data-num data-label={t('factureForm.deductionsVat')}>
                <Money centimes={x.vatCentimes} />
              </td>
              <td data-num data-label={t('factureForm.deductionsTtc')}>
                <Money centimes={x.ttcCentimes} />
              </td>
            </tr>,
            ...((x.vatBreakdown ?? []).length > 1
              ? x.vatBreakdown!.map((b) => (
                  <tr key={`${x.invoiceId}-${b.vatRateBp}`} className="o-deposit-deductions__rate">
                    <th scope="row">{t('factureForm.totals.rateTax', { rate: rateText(b.vatRateBp) })}</th>
                    <td data-num data-label={t('factureForm.deductionsHt')}>
                      <Money centimes={b.htCentimes} />
                    </td>
                    <td data-num data-label={t('factureForm.deductionsVat')}>
                      <Money centimes={b.vatCentimes} />
                    </td>
                    <td data-num />
                  </tr>
                ))
              : []),
          ])}
        </tbody>
      </table>
    </section>
  );
}

export interface DepositOrder {
  status: 'open' | 'closed' | 'cancelled';
  invoiceStatus: 'to_invoice' | 'fully_invoiced' | 'nothing_to_invoice';
  invoices: { id: string; kind: 'invoice' | 'credit_note'; displayNumber: string | null; status: 'draft' | 'posted' | 'cancelled'; isDeposit?: boolean }[];
  depositsAvailableCentimes?: number;
}

/** A deposit is left over: the order is closed (or nothing is left to invoice) and a posted deposit is not deducted. */
export const depositLeftOver = (o: DepositOrder): boolean =>
  (o.depositsAvailableCentimes ?? 0) > 0 && o.status !== 'cancelled' && (o.status === 'closed' || o.invoiceStatus === 'fully_invoiced');

/** On the order: its deposit invoices and the deposit still to deduct; nothing drawn without a deposit. */
export function OrderDeposits({ rec }: { rec: DepositOrder }) {
  const { t } = useTranslation('ventes');
  const deposits = rec.invoices.filter((x) => x.kind === 'invoice' && x.isDeposit === true);
  if (deposits.length === 0) return null;
  const available = rec.depositsAvailableCentimes ?? 0;
  const left = depositLeftOver(rec);
  return (
    <div className="o-form-banner o-order-deposits" role="group" data-tone={left ? 'warning' : 'info'} aria-labelledby="order-deposits-title" data-testid="order-deposits">
      <strong id="order-deposits-title">{t('commandeForm.deposits.title')}</strong>
      <ul className="o-order-deposits__list">
        {deposits.map((x) => (
          <li key={x.id}>
            <Link className="o-link" to={recordPath(INVOICE_PATH, x.id)}>
              {x.displayNumber ?? t('factureForm.draftTitle')}
            </Link>
            <span className="o-order-deposits__state">{SEP + t(`factures.status.${x.status}`)}</span>
          </li>
        ))}
      </ul>
      <span className="o-order-deposits__available">
        {t('commandeForm.deposits.available')} <Money centimes={available} />
      </span>
      {left && (
        <p className="o-order-deposits__warning" role="status">
          {t('commandeForm.deposits.leftOver')}
        </p>
      )}
    </div>
  );
}
