// Comptabilité › Clients › Paiements proposés (1300, REVIEW STOP: money): customer payments PROPOSED by Mosaid IA
// (MCP « proposer_encaissement_client ») or anyone holding payments.propose. A proposal is not in the books: no
// payment, no number, no cash / bank move. A person holding payments.record confirms it (payments.confirm_proposal,
// PIN asked by the API client, the usual payments.record rules then apply) or rejects it (nothing moves).
// Confirmer opens a dialog where the person picks the cash register (cash) or the bank account (transfer, cheque,
// LCN; the default preselected; a cheque / LCN may wait for its deposit slip). Figures are the server's.
import { cashRegisters, paymentsConfirmProposal, paymentsProposals, paymentsRejectProposal, type OpOutput } from '@erp/contract';
import { useId, useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import type { LabelKey } from '../registry';
import { Dialog } from '../../views/dialog/Dialog';
import { RefusalLine, useActiveBankAccounts, useMoneyWrite } from './money';
import '../../views/list/list.css';
import './portfolio.css';

const k = (s: string) => `compta:paiementsProposes.${s}` as LabelKey;
type Proposal = OpOutput<typeof paymentsProposals>[number];

/** "FA-2026-0001 (1 200,00)" pieces of a proposal's allocations (pure; the amount stays a Money element). */
export function allocationNumbers(p: Pick<Proposal, 'allocations'>): string[] {
  return p.allocations.map((a) => a.displayNumber ?? '?');
}

/** Where the money lands, as chosen in the dialog (pure): cash -> a register only; otherwise -> a bank account only. */
export function confirmTarget(method: Proposal['method'], registerId: string | null, bankAccountId: string | null): { cashRegisterId: string | null; bankAccountId: string | null } {
  return method === 'cash' ? { cashRegisterId: registerId, bankAccountId: null } : { cashRegisterId: null, bankAccountId };
}

/**
 * Confirmer: the person picks the cash register (cash) or the bank account (transfer, cheque, LCN), the default one
 * preselected; nothing is chosen silently. A cheque / LCN may also wait for its deposit slip (no account yet), as
 * payments.record. When the person cannot list registers / accounts, the dialog says the default one is used.
 */
function ConfirmDialog({ p, confirm, onClose }: { p: Proposal; confirm: ReturnType<typeof useMoneyWrite>; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const granted = usePermissions();
  const ids = useId();
  const cash = p.method === 'cash';
  const mayCash = granted.has('cash.view');
  const registers = useOp(cashRegisters, {}, { enabled: cash && mayCash });
  const active = (registers.data ?? []).filter((r) => r.active);
  const defaultRegister = active.find((r) => r.isDefault)?.id ?? (active.length === 1 ? active[0]!.id : null);
  const banks = useActiveBankAccounts();
  const instrument = p.method === 'cheque' || p.method === 'lcn';
  const [register, setRegister] = useState<string | null>(null);
  // undefined = not touched (the default is shown); null = a cheque / LCN left for its deposit slip
  const [bank, setBank] = useState<string | null | undefined>(undefined);
  const chosenRegister = register ?? defaultRegister;
  const chosenBank = bank === undefined ? banks.defaultBankId : bank;
  const listsRegisters = cash && mayCash && active.length > 0;
  const listsBanks = !cash && banks.canReadBanks && banks.banks.length > 0;
  const missing = (listsRegisters && !chosenRegister) || (listsBanks && !instrument && !chosenBank);
  const loading = cash && mayCash && registers.isPending;
  const customerPart = `${p.customerName ?? ''} · `;
  const methodPart = ` · ${i18n.t(`money.method.${p.method}`, { ns: 'compta' })}`;

  function submit() {
    if (missing) return;
    const target = confirmTarget(p.method, listsRegisters ? chosenRegister : null, listsBanks ? (chosenBank ?? null) : null);
    void confirm.run((eventId) => client.callOp(paymentsConfirmProposal, { clientEventId: eventId, proposalId: p.id, ...target }), onClose, k('confirmed'));
  }

  return (
    <Dialog
      title={label(k('confirmTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(confirm.retryable ? ('compta:money.retry' as LabelKey) : k('confirm')), primary: true, disabled: confirm.busy || confirm.blocked || loading || missing, onClick: submit },
        { label: label('compta:money.cancel' as LabelKey), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">
          {customerPart}
          <Money centimes={p.amountCentimes} />
          {methodPart}
        </p>
        {loading ? (
          <p role="status">{label('compta:money.loading' as LabelKey)}</p>
        ) : registers.isError ? (
          <RefusalLine refusal="other" />
        ) : listsRegisters ? (
          <div className="o-field">
            <label className="o-field__label" htmlFor={`${ids}-r`}>
              {label('compta:money.register.register' as LabelKey)}
            </label>
            <select id={`${ids}-r`} className="o-field__input" value={chosenRegister ?? ''} onChange={(e) => setRegister(e.target.value || null)}>
              {!defaultRegister && <option value="">{label('compta:money.register.chooseRegister' as LabelKey)}</option>}
              {active.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
        ) : listsBanks ? (
          <div className="o-field">
            <label className="o-field__label" htmlFor={`${ids}-b`}>
              {label('compta:money.register.bankAccount' as LabelKey)}
            </label>
            <select id={`${ids}-b`} className="o-field__input" value={chosenBank ?? ''} onChange={(e) => setBank(e.target.value || null)}>
              {instrument ? (
                <option value="">{label(k('atDeposit'))}</option>
              ) : (
                !banks.defaultBankId && <option value="">{label('compta:money.register.chooseBankAccount' as LabelKey)}</option>
              )}
              {banks.banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <p className="o-dialog__text">{label(k(cash ? 'defaultRegister' : 'defaultBank'))}</p>
        )}
        {confirm.busy && <p role="status">{label('compta:money.working' as LabelKey)}</p>}
        <RefusalLine refusal={confirm.refusal} />
      </div>
    </Dialog>
  );
}

function Row({ p, canDecide }: { p: Proposal; canDecide: boolean }) {
  const label = useLabel();
  const client = useApiClient();
  const confirm = useMoneyWrite();
  const reject = useMoneyWrite();
  const [picking, setPicking] = useState(false);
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
              onClick={() => setPicking(true)}
            >
              {label(k('confirm'))}
            </button>
            {picking && <ConfirmDialog p={p} confirm={confirm} onClose={() => setPicking(false)} />}
            <button
              type="button"
              className="o-btn o-btn--secondary"
              disabled={busy}
              onClick={() => void reject.run(() => client.callOp(paymentsRejectProposal, { proposalId: p.id }), () => undefined, k('rejected'))}
            >
              {label(k('reject'))}
            </button>
            {!picking && <RefusalLine refusal={confirm.refusal ?? reject.refusal} />}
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
      <div className="o-pf-scroll">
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
      </div>
    );

  return (
    <div className="o-pf-view" data-bureau="journal">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-pf-content">
        <p className="o-pf-legal" role="note">
          {label(k(canDecide ? 'note' : 'noteReadOnly'))}
          <InfoHint label={label(a.action.titleKey)}>{label(k('noteInfo'))}</InfoHint>
        </p>
        {body}
      </div>
    </div>
  );
}
