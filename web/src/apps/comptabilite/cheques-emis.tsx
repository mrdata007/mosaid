// Comptabilité › Fournisseurs › Chèques et effets émis (GCE gap row 22, Mosaid): the cheques and LCN we issued, with
// where each one stands (remis / en circulation, non remis, encaissé, rejeté, annulé) and its days. Read only: it
// reads issued.list (supplier_payments.view) and the three totals of instruments.alerts (issuedFollowup: in
// circulation, to be debited within 3 days, cashed this month, integer centimes, the server's). It changes nothing.
// List, totals and the « Chèques en circulation » box count the same cheques (1596): the papers written in Mosaid and the
// supplier payments by cheque / LCN without one, whose number opens the payment.
// The status is named by the contract's issuedFollowStatus (the same words as the Excel/CSV export).
import { instrumentsAlerts, isIssuedPaper, issuedFollowStatus, issuedList, ISSUED_FOLLOW_STATUSES, type IssuedFollowStatus, type OpOutput } from '@erp/contract';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { Shape, type Status } from '../../mosaid/Shape';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { ExportDialog } from '../../views/list/ExportDialog';
import type { BadgeTone } from '../../views/list/types';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { ChequeAlertsBanner } from './cheque-alerts';
import '../../views/list/list.css';
import './portfolio.css';

const k = (s: string) => `compta:emis.${s}` as LabelKey;
export type IssuedRow = OpOutput<typeof issuedList>[number];

export const ISSUED_STATUS: Record<IssuedFollowStatus, { tone: BadgeTone; s: Status }> = {
  in_circulation: { tone: 'info', s: 'info' },
  not_handed: { tone: 'info', s: 'draft' },
  cashed: { tone: 'success', s: 'ok' },
  rejected: { tone: 'danger', s: 'danger' },
  cancelled: { tone: 'neutral', s: 'danger' },
};

/** The rows of a chosen status (all when none), in the server's order (pure). */
export const issuedRowsFor = (rows: readonly IssuedRow[], status: IssuedFollowStatus | null) =>
  status ? rows.filter((r) => issuedFollowStatus(r) === status) : [...rows];

/** How many rows each status holds (a count of lines, never an amount: the amounts are the server's). */
export function issuedCounts(rows: readonly IssuedRow[]): Record<IssuedFollowStatus, number> {
  const out = Object.fromEntries(ISSUED_FOLLOW_STATUSES.map((s) => [s, 0])) as Record<IssuedFollowStatus, number>;
  for (const r of rows) out[issuedFollowStatus(r)] += 1;
  return out;
}

/** A chip's text: its name and how many lines it holds. */
const chipText = (name: string, n: number) => `${name} (${n})`;

/** The columns of the export of this list (api/src/export/lists/instruments.ts, issued.list). */
export const ISSUED_EXPORT_COLUMNS = ['kind', 'number', 'payee', 'issueDate', 'dueDate', 'outcomeOn', 'bankDebitDate', 'amount', 'status'];

function Totals() {
  const label = useLabel();
  const q = useOp(instrumentsAlerts, { asOf: null }, { retry: false });
  const f = q.data?.issuedFollowup ?? null;
  if (f && [f.inCirculation, f.dueSoon, f.cashedThisMonth].every(g => g.count === 0 && g.totalCentimes === 0))
    return <p className="o-pf-note">{label('compta:noIssued')} <Money centimes={0} /></p>;
  const card = (id: string, name: string, g: { count: number; totalCentimes: number } | null) => (
    <div className="o-pf-card" data-testid={`issued-total-${id}`}>
      <span className="o-pf-card__name">{name}</span>
      <span className="o-pf-card__amount">{g ? <Money centimes={g.totalCentimes} /> : label(k('totals.noFigures'))}</span>
      <span className="o-pf-card__count">{g ? i18n.t('emis.pieces', { ns: 'compta', count: g.count }) : ''}</span>
    </div>
  );
  return (
    <section className="o-pf-cards" aria-label={label(k('title'))}>
      {card('circulation', label(k('totals.circulation')), f?.inCirculation ?? null)}
      {card('dueSoon', label(k('totals.dueSoon')), f?.dueSoon ?? null)}
      {card('cashedMonth', label(k('totals.cashedMonth')), f?.cashedThisMonth ?? null)}
    </section>
  );
}

export function ChequesEmis() {
  const a = useAction();
  const label = useLabel();
  const q = useOp(issuedList, {}, { keepPrevious: true });
  const [status, setStatus] = useState<IssuedFollowStatus | null>(null);
  const [exporting, setExporting] = useState(false);
  const [params] = useSearchParams();
  const selected = params.get('instrument');
  const selectedRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (selected && q.data) {
      selectedRow.current?.scrollIntoView?.({ block: 'center' });
      selectedRow.current?.focus({ preventScroll: true });
    }
  }, [selected, q.data]);

  let body;
  if (q.isPending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else {
    const counts = issuedCounts(q.data);
    const rows = issuedRowsFor(q.data, status);
    body = (
      <>
        {q.data.length > 0 && <div className="o-pf-chips" role="group" aria-label={label(k('columns.status'))}>
          <button type="button" aria-pressed={status === null} onClick={() => setStatus(null)}>
            {chipText(label(k('all')), q.data.length)}
          </button>
          {ISSUED_FOLLOW_STATUSES.map((s) => (
            <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(status === s ? null : s)}>
              {chipText(label(k(`status.${s}`)), counts[s])}
            </button>
          ))}
        </div>}
        {rows.length === 0 ? (
          <Empty help={label(k('empty'))} />
        ) : (
          <div className="o-pf-scroll">
            <table className="o-list o-pf-table o-pf-table--issued" data-testid="issued-table">
              <thead>
                <tr>
                  <th>{label(k('columns.kind'))}</th>
                  <th>{label(k('columns.number'))}</th>
                  <th>{label(k('columns.payee'))}</th>
                  <th className="o-pf-col-date">{label(k('columns.issueDate'))}</th>
                  <th className="o-pf-col-date">{label(k('columns.dueDate'))}</th>
                  <th className="o-pf-col-date">{label(k('columns.outcomeOn'))}</th>
                  <th className="o-pf-col-date">{label(k('columns.bankDebit'))}</th>
                  <th className="o-pf-col-money" data-num>
                    {label(k('columns.amount'))}
                  </th>
                  <th>{label(k('columns.status'))}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const st = issuedFollowStatus(r);
                  const badge = ISSUED_STATUS[st];
                  const paper = isIssuedPaper(r) ? r : null;
                  return (
                    <tr key={r.id} data-status={st} ref={selected === r.id ? selectedRow : undefined}
                      tabIndex={selected === r.id ? -1 : undefined} aria-current={selected === r.id ? 'true' : undefined}>
                      <td data-label={label(k('columns.kind'))}>{label(k(`kind.${r.kind}`))}</td>
                      <td data-label={label(k('columns.number'))}>
                        {paper ? <bdi>{paper.leafNumber ?? ''}</bdi> : (
                          <Link className="o-link" to={`/a/comptabilite/paiements-fournisseurs/${encodeURIComponent(r.id)}`}
                            aria-label={`${label('compta:paiements.smart.supplierPayment' as LabelKey)} ${r.leafNumber}`}>
                            <bdi>{r.leafNumber}</bdi>
                          </Link>
                        )}
                      </td>
                      <td data-label={label(k('columns.payee'))}>{r.payeeName}</td>
                      <td data-label={label(k('columns.issueDate'))}>{formatDateValue(r.issueDate)}</td>
                      <td data-label={label(k('columns.dueDate'))}>{r.dueDate ? formatDateValue(r.dueDate) : ''}</td>
                      <td data-label={label(k('columns.outcomeOn'))}>{r.outcomeOn ? formatDateValue(r.outcomeOn) : ''}</td>
                      <td data-label={label(k('columns.bankDebit'))}>{paper?.bankDebitDate ? formatDateValue(paper.bankDebitDate) : ''}</td>
                      <td data-num data-label={label(k('columns.amount'))}>
                        <Money centimes={r.amountCentimes} />
                      </td>
                      <td data-label={label(k('columns.status'))}>
                        <span className="o-badge" data-tone={badge.tone} data-s={badge.s}>
                          <Shape s={badge.s} />
                          {label(k(`status.${st}`))}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {exporting && <ExportDialog op="issued.list" query={{}} columns={ISSUED_EXPORT_COLUMNS} total={q.data.length} onClose={() => setExporting(false)} />}
      </>
    );
  }

  return (
    <div className="o-pf-view" data-bureau="journal">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} actions={
        <button type="button" className="o-btn o-btn--secondary" disabled={!q.data} onClick={() => setExporting(true)}>
          {label('compta:portefeuille.export' as LabelKey)}
        </button>
      } />
      <div className="o-content o-pf-content">
        {q.data?.length === 0 && body}
        <Totals />
        <ChequeAlertsBanner />
        {q.data?.length !== 0 && body}
        {/* below the list, so that its first line stays high on the screen */}
        <p className="o-pf-note" role="note">
          {label(k('note'))}
        </p>
      </div>
    </div>
  );
}
