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
}

/** "Acompte FA-2026-0003 du 12/12/2026" (the number alone when the deposit has no date). */
export function depositOfText(x: Pick<Deduction, 'displayNumber' | 'invoiceDate'>): string {
  const number = x.displayNumber ?? i18n.t('factureForm.draftTitle', { ns: 'ventes' });
  return x.invoiceDate
    ? i18n.t('factureForm.deduction', { ns: 'ventes', number, date: formatDateValue(x.invoiceDate) })
    : i18n.t('factureForm.deductionNoDate', { ns: 'ventes', number });
}

/** The invoice before its deductions: the stored header minus the (negative) deducted sums, both the database's. */
export function grossOf(r: { htCentimes: number; vatCentimes: number; ttcCentimes: number }, deductions: readonly Deduction[]): { htCentimes: number; vatCentimes: number; ttcCentimes: number } {
  const sum = (f: (x: Deduction) => number) => deductions.reduce((n, x) => n + f(x), 0);
  return {
    htCentimes: r.htCentimes - sum((x) => x.htCentimes),
    vatCentimes: r.vatCentimes - sum((x) => x.vatCentimes),
    ttcCentimes: r.ttcCentimes - sum((x) => x.ttcCentimes),
  };
}

/** Under a final invoice's lines: each deposit deducted, read-only. Nothing drawn when there is none. */
export function DeductionLines({ deductions }: { deductions: readonly Deduction[] }) {
  const { t } = useTranslation('ventes');
  if (deductions.length === 0) return null;
  return (
    <section className="o-deposit-deductions" aria-labelledby="deposit-deductions-title" data-testid="deposit-deductions">
      <h3 className="o-deposit-deductions__title" id="deposit-deductions-title">
        {t('factureForm.deductionsTitle')}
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
          {deductions.map((x) => (
            <tr key={x.invoiceId}>
              <th scope="row">
                <Link className="o-link" to={recordPath(INVOICE_PATH, x.invoiceId)}>
                  {depositOfText(x)}
                </Link>
              </th>
              <td data-num>
                <Money centimes={x.htCentimes} />
              </td>
              <td data-num>
                <Money centimes={x.vatCentimes} />
              </td>
              <td data-num>
                <Money centimes={x.ttcCentimes} />
              </td>
            </tr>
          ))}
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
