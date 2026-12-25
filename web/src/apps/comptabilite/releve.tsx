// Comptabilité › Clients › Relevé client (M-C-82, Mosaid): one customer's account from a day to a day, on screen
// only (no PDF route yet). customers.statement (payments.view) gives the opening balance, every line with its
// running balance and the closing balance: all the server's figures, nothing is summed here. A payment line
// shows its method, number and today's status (a bounced cheque says Rejeté); its give-back line is a debit.
// A RAS line (0900, #95) credits the tax the customer withheld, named by its certificate reference.
import { customersStatement, type OpOutput } from '@erp/contract';
import { useId, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { ReportButtons } from '../../views/export/ReportButtons';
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
import '../../views/form/formbar.css';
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
  // 1601: a refund is read and cancelled from the customer's sheet or the credit note: it has no page of its own
  if (l.kind === 'opening' || l.kind === 'refund' || l.kind === 'refund_cancelled') return null;
  return `/a/comptabilite/paiements/${encodeURIComponent(l.documentId)}`;
}

/**
 * The document cell's words: the kind and its number ("Facture FA-2026-0001"). A RAS line (#95) names its
 * certificate ("Retenue à la source (certificat RAS-2026-01)") or says the certificate is still to receive.
 */
export function lineWords(l: Line, kindLabel: (kind: Line['kind']) => string): string {
  if (l.kind === 'ras' || l.kind === 'ras_reversed') {
    return l.number
      ? i18n.t(`releve.ras.${l.kind}`, { ns: 'compta', ref: l.number })
      : i18n.t(`releve.ras.${l.kind}_pending`, { ns: 'compta' });
  }
  // 1571: a facture d'acompte is named so (customers.statement isDeposit)
  const kind = l.kind === 'invoice' && l.isDeposit === true ? i18n.t('releve.kind.deposit', { ns: 'compta' }) : kindLabel(l.kind);
  return `${kind}${l.number ? ` ${l.number}` : ''}`;
}

/** "Chèque 5512" for a payment line; nothing for a document. */
export function paymentText(l: Line): string {
  if (!l.method) return '';
  return `${i18n.t(`money.method.${l.method}`, { ns: 'compta' })}${l.instrumentNumber ? ` ${l.instrumentNumber}` : ''}`;
}

function StatementTable({ s }: { s: Statement }) {
  const label = useLabel();
  const col = (c: string) => label(k(`columns.${c}`));
  const owing = s.closingCentimes > 0 ? 'owes' : s.closingCentimes < 0 ? 'inFavour' : 'nothing';
  return (
    <>
      <p className="o-statement-headline" data-testid="statement-headline">
        <span>{i18n.t(`releve.headline.${owing}`, { ns: 'compta', date: formatDateValue(s.to) })}</span>
        <strong>
          <Money centimes={Math.abs(s.closingCentimes)} />
        </strong>
      </p>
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
          <table className="o-list o-pf-table o-statement-table">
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
                const words = lineWords(l, (kind) => label(k(`kind.${kind}`)));
                const status = l.paymentStatus && l.kind === 'payment' ? PAYMENT_STATUS[l.paymentStatus] : null;
                return (
                  <tr key={`${l.documentId}-${i}`} data-kind={l.kind}>
                    <td>{formatDateValue(l.date)}</td>
                    <td data-label={col('document')}>{to ? <Link className="o-link" to={to}>{words}</Link> : words}</td>
                    <td data-label={col('payment')}>
                      {paymentText(l)}
                      {status && (
                        <span className="o-badge o-pf-badge" data-tone={status.tone} data-s={status.s}>
                          {label(status.labelKey)}
                        </span>
                      )}
                    </td>
                    <td data-label={col('dueDate')}>{l.dueDate ? formatDateValue(l.dueDate) : ''}</td>
                    <td data-num data-label={col('debit')}>{l.debitCentimes ? <Money centimes={l.debitCentimes} /> : ''}</td>
                    <td data-num data-label={col('credit')}>{l.creditCentimes ? <Money centimes={l.creditCentimes} /> : ''}</td>
                    <td data-num data-strong data-label={i18n.t('releve.remaining', { ns: 'compta' })}>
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
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [picked, setPicked] = useState<Option | null>(null);
  const schema = customersStatement.input.shape;
  const customerId = schema.customerId.safeParse(params.get('customer')).data;
  const today = todayIso();
  const from = schema.from.safeParse(params.get('from') ?? yearStart(today)).data ?? null;
  const to = schema.to.safeParse(params.get('to') ?? today).data ?? null;
  const badRange = from !== null && to !== null && from > to;
  const ready = Boolean(customerId && from && to && !badRange);
  const q = useOp(customersStatement, { customerId: customerId ?? '', from: from ?? '', to: to ?? '' }, { enabled: ready });
  const name = q.data?.customerName ?? (picked?.value === customerId ? picked?.label : undefined);
  const customer = customerId ? { value: customerId, label: name ?? label(k('customer')) } : null;

  function updateFilter(key: string, value: string | null) {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  let body;
  if (!customer) body = <Empty help={label(k('pick'))} />;
  else if (badRange) body = <p className="o-money__refusal" role="alert">{label(k('badRange'))}</p>;
  else if (!ready) body = null;
  else if (q.isPending) body = <Loading rows={5} />;
  // An unknown customer: asking again cannot help, the list of customers can.
  else if (q.isError && q.error instanceof ApiFailure && q.error.code === 'not_found')
    body = <Empty title={label(k('unknown'))} help={label(k('unknownHelp'))} action={{ label: label(k('toClients')), onClick: () => void navigate('/a/comptabilite/clients') }} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else body = <StatementTable s={q.data} />;

  return (
    <div className="o-pf-view" data-bureau="journal">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-pf-content">
        <div className="o-formbar o-statement-filters">
          <div className="o-field" data-size="wide">
            <label className="o-field__label" htmlFor={`${ids}-c`}>
              {label(k('customer'))}
            </label>
            <div className="o-field__value">
              <Many2One id={`${ids}-c`} label={label(k('customer'))} value={customer} onChange={(option) => {
                setPicked(option);
                updateFilter('customer', option?.value ?? null);
              }} source={customers} />
            </div>
          </div>
          <div className="o-field" data-size="date">
            <label className="o-field__label" htmlFor={`${ids}-f`}>
              {label(k('from'))}
            </label>
            <div className="o-field__value">
              <DateInput id={`${ids}-f`} value={from} onChange={(value) => updateFilter('from', value ?? '')} invalid={!from || badRange} required formatHint stops="nothing" />
            </div>
          </div>
          <div className="o-field" data-size="date">
            <label className="o-field__label" htmlFor={`${ids}-t`}>
              {label(k('to'))}
            </label>
            <div className="o-field__value">
              <DateInput id={`${ids}-t`} value={to} onChange={(value) => updateFilter('to', value ?? '')} invalid={!to || badRange} required formatHint stops="nothing" />
            </div>
          </div>
          <div className="o-formbar__actions">
            <ReportButtons report="customer_statement" params={{customerId,from,to}} disabled={!ready} />
          </div>
        </div>
        {body}
      </div>
    </div>
  );
}
