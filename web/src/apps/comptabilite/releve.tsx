// Comptabilité › Clients › Relevé client (M-C-82, Mosaid): one customer's account from a day to a day, on screen
// only (no PDF route yet). customers.statement (payments.view) gives the opening balance, every line with its
// running balance and the closing balance: all the server's figures, nothing is summed here. A payment line
// shows its method, number and today's status (a bounced cheque says Rejeté); its give-back line is a debit.
import { customersStatement, type OpOutput } from '@erp/contract';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { DateInput } from '../../views/form/DateInput';
import { Many2One } from '../../views/form/Many2One';
import type { Option } from '../../views/form/types';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { customers } from '../ventes/devis.form';
import type { LabelKey } from '../registry';
import { PAYMENT_STATUS } from './clients';
import { todayIso } from './money';
import '../../views/form/form.css';
import '../../views/list/list.css';
import './portfolio.css';

const k = (s: string) => `compta:releve.${s}` as LabelKey;
type Statement = OpOutput<typeof customersStatement>;
type Line = Statement['lines'][number];

/** The first day of the year of `today` (the statement's default start). */
export const yearStart = (today: string) => `${today.slice(0, 4)}-01-01`;

/** Where a line's document opens: invoices and credit notes their invoice, payments their payment. */
export function linePath(l: Line): string | null {
  if (l.kind === 'invoice' || l.kind === 'credit_note') return `/a/comptabilite/${l.kind === 'invoice' ? 'factures' : 'avoirs'}/${encodeURIComponent(l.documentId)}`;
  if (l.kind === 'opening') return null;
  return `/a/comptabilite/paiements/${encodeURIComponent(l.documentId)}`;
}

/** "Chèque 5512" for a payment line; nothing for a document. */
export function paymentText(l: Line): string {
  if (!l.method) return '';
  return `${i18n.t(`money.method.${l.method}`, { ns: 'compta' })}${l.instrumentNumber ? ` ${l.instrumentNumber}` : ''}`;
}

function StatementTable({ s }: { s: Statement }) {
  const label = useLabel();
  const col = (c: string) => label(k(`columns.${c}`));
  return (
    <>
      <p className="o-pf-summary" data-testid="statement-opening">
        <span>{i18n.t('releve.opening', { ns: 'compta', date: formatDateValue(s.from) })}</span>
        <strong>
          <Money centimes={s.openingCentimes} />
        </strong>
      </p>
      {s.lines.length === 0 ? (
        <Empty help={label(k('noLines'))} />
      ) : (
        <div className="o-pf-scroll">
          <table className="o-list o-pf-table">
            <thead>
              <tr>
                <th className="o-pf-col-date">{col('date')}</th>
                <th>{col('document')}</th>
                <th>{col('payment')}</th>
                <th className="o-pf-col-date">{col('dueDate')}</th>
                <th className="o-pf-col-money" data-num>
                  {col('debit')}
                </th>
                <th className="o-pf-col-money" data-num>
                  {col('credit')}
                </th>
                <th className="o-pf-col-money" data-num>
                  {col('balance')}
                </th>
              </tr>
            </thead>
            <tbody>
              {s.lines.map((l, i) => {
                const to = linePath(l);
                const words = `${label(k(`kind.${l.kind}`))}${l.number ? ` ${l.number}` : ''}`;
                const status = l.paymentStatus && l.kind === 'payment' ? PAYMENT_STATUS[l.paymentStatus] : null;
                return (
                  <tr key={`${l.documentId}-${i}`} data-kind={l.kind}>
                    <td>{formatDateValue(l.date)}</td>
                    <td>{to ? <Link className="o-link" to={to}>{words}</Link> : words}</td>
                    <td>
                      {paymentText(l)}
                      {status && (
                        <span className="o-badge o-pf-badge" data-tone={status.tone} data-s={status.s}>
                          {label(status.labelKey)}
                        </span>
                      )}
                    </td>
                    <td>{l.dueDate ? formatDateValue(l.dueDate) : ''}</td>
                    <td data-num>{l.debitCentimes ? <Money centimes={l.debitCentimes} /> : ''}</td>
                    <td data-num>{l.creditCentimes ? <Money centimes={l.creditCentimes} /> : ''}</td>
                    <td data-num data-strong>
                      <Money centimes={l.balanceCentimes} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="o-pf-summary o-pf-summary--total" data-testid="statement-closing">
        <span>{i18n.t('releve.closing', { ns: 'compta', date: formatDateValue(s.to) })}</span>
        <strong>
          <Money centimes={s.closingCentimes} />
        </strong>
      </p>
      <p className="o-pf-note">{label(k('owes'))}</p>
    </>
  );
}

export function ReleveClient() {
  const a = useAction();
  const label = useLabel();
  const ids = useId();
  const [customer, setCustomer] = useState<Option | null>(null);
  const [from, setFrom] = useState<string | null>(() => yearStart(todayIso()));
  const [to, setTo] = useState<string | null>(() => todayIso());
  const badRange = from !== null && to !== null && from > to;
  const ready = customer !== null && from !== null && to !== null && !badRange;
  const q = useOp(customersStatement, { customerId: customer?.value ?? '', from: from ?? '', to: to ?? '' }, { enabled: ready, keepPrevious: true });

  let body;
  if (!customer) body = <Empty help={label(k('pick'))} />;
  else if (badRange) body = <p className="o-money__refusal" role="alert">{label(k('badRange'))}</p>;
  else if (!ready) body = null;
  else if (q.isPending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else body = <StatementTable s={q.data} />;

  return (
    <div className="o-pf-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-pf-content">
        <div className="o-pf-bar">
          <div className="o-field o-pf-bar__customer">
            <label className="o-field__label" htmlFor={`${ids}-c`}>
              {label(k('customer'))}
            </label>
            <div className="o-field__value">
              <Many2One id={`${ids}-c`} label={label(k('customer'))} value={customer} onChange={setCustomer} source={customers} />
            </div>
          </div>
          <div className="o-field">
            <label className="o-field__label" htmlFor={`${ids}-f`}>
              {label(k('from'))}
            </label>
            <div className="o-field__value">
              <DateInput id={`${ids}-f`} value={from} onChange={setFrom} invalid={!from || badRange} required />
            </div>
          </div>
          <div className="o-field">
            <label className="o-field__label" htmlFor={`${ids}-t`}>
              {label(k('to'))}
            </label>
            <div className="o-field__value">
              <DateInput id={`${ids}-t`} value={to} onChange={setTo} invalid={!to || badRange} required />
            </div>
          </div>
        </div>
        {body}
      </div>
    </div>
  );
}
