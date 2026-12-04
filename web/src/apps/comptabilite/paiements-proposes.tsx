// Comptabilité › Clients › Paiements proposés (1300, REVIEW STOP: money): customer payments PROPOSED by Mosaid IA
// (MCP « proposer_encaissement_client ») or anyone holding payments.propose. A proposal is not in the books: no
// payment, no number, no cash / bank move. A person holding payments.record confirms it (payments.confirm_proposal,
// PIN asked by the API client, the usual payments.record rules then apply) or rejects it (nothing moves).
// Cash goes to the default register; a transfer to the default bank account; a cheque / LCN waits for its deposit
// slip (as payments.record without a bank account). Figures are the server's: nothing is computed here.
import { paymentsConfirmProposal, paymentsProposals, paymentsRejectProposal, type OpOutput } from '@erp/contract';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { RefusalLine, useMoneyWrite } from './money';
import '../../views/list/list.css';
import './portfolio.css';

const k = (s: string) => `compta:paiementsProposes.${s}` as LabelKey;
type Proposal = OpOutput<typeof paymentsProposals>[number];

/** "FA-2026-0001 (1 200,00)" pieces of a proposal's allocations (pure; the amount stays a Money element). */
export function allocationNumbers(p: Pick<Proposal, 'allocations'>): string[] {
  return p.allocations.map((a) => a.displayNumber ?? '?');
}

function Row({ p, canDecide }: { p: Proposal; canDecide: boolean }) {
  const label = useLabel();
  const client = useApiClient();
  const confirm = useMoneyWrite();
  const reject = useMoneyWrite();
  const busy = confirm.busy || reject.busy;
  const col = (s: string) => label(k(`col.${s}`));
  const numbers = allocationNumbers(p);
  return (
    <tr data-testid={`proposal-${p.id}`}>
      <td>{p.customerName ?? ''}</td>
      <td data-label={col('date')}>{formatDateValue(p.paidOn)}</td>
      <td data-label={col('method')}>
        {i18n.t(`money.method.${p.method}`, { ns: 'compta' })}
        {p.instrumentNumber ? ` ${p.instrumentNumber}` : ''}
      </td>
      <td data-num data-label={col('amount')}>
        <Money centimes={p.amountCentimes} />
      </td>
      <td data-label={col('invoices')}>{numbers.length ? numbers.join(', ') : label(k('advance'))}</td>
      <td data-label={col('note')}>{p.note ?? ''}</td>
      <td data-label={col('proposedAt')}>{p.proposedAtLocal}</td>
      <td>
        {canDecide ? (
          <>
            <button
              type="button"
              className="o-btn o-btn--primary"
              disabled={busy || confirm.blocked}
              onClick={() =>
                void confirm.run(
                  (eventId) => client.callOp(paymentsConfirmProposal, { clientEventId: eventId, proposalId: p.id, cashRegisterId: null, bankAccountId: null }),
                  () => undefined,
                  k('confirmed'),
                )
              }
            >
              {label(confirm.retryable ? 'compta:money.retry' as LabelKey : k('confirm'))}
            </button>{' '}
            <button
              type="button"
              className="o-btn o-btn--secondary"
              disabled={busy}
              onClick={() => void reject.run(() => client.callOp(paymentsRejectProposal, { proposalId: p.id }), () => undefined, k('rejected'))}
            >
              {label(k('reject'))}
            </button>
            <RefusalLine refusal={confirm.refusal ?? reject.refusal} />
          </>
        ) : null}
      </td>
    </tr>
  );
}

export function PaiementsProposes() {
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const q = useOp(paymentsProposals, { status: 'proposed' });
  const canDecide = granted.has('payments.record');
  const col = (s: string) => label(k(`col.${s}`));

  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty help={label(k('empty'))} />;
  else
    body = (
      <table className="o-list o-pf-table">
        <thead>
          <tr>
            <th>{col('customer')}</th>
            <th className="o-pf-col-date">{col('date')}</th>
            <th>{col('method')}</th>
            <th className="o-pf-col-money" data-num>
              {col('amount')}
            </th>
            <th>{col('invoices')}</th>
            <th>{col('note')}</th>
            <th>{col('proposedAt')}</th>
            <th>{col('actions')}</th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((p) => (
            <Row key={p.id} p={p} canDecide={canDecide} />
          ))}
        </tbody>
      </table>
    );

  return (
    <div className="o-pf-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-pf-content">
        <p className="o-pf-legal" role="note">
          {label(k(canDecide ? 'note' : 'noteReadOnly'))}
        </p>
        {body}
      </div>
    </div>
  );
}
