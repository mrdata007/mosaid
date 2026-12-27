// Comptabilité › Comptes bancaires (BUG-004): lets Finance (cash.manage) add, edit, set default, and
// deactivate company bank accounts so bank reconciliation (Rapprocher) is never deadlocked by an empty
// account picker. Every write uses PIN step-up (contract bank-accounts.ts) and MoneyEvent idempotency.
import '../../i18n/ns/compta';
import '../../i18n/ns/views';
import {
  bankAccountsAdd,
  bankAccountsDeactivate,
  bankAccountsEdit,
  bankAccountsList,
  bankAccountsSetDefault,
  meCompany,
  readRib,
  type OpOutput,
} from '@erp/contract';
import { Link } from 'react-router';
import { useId, useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel, NewLabel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { grants } from '../permissions';
import type { LabelKey } from '../registry';
import { RefusalLine, useMoneyWrite } from './money';
import { normalizeDigits } from '../../views/form/parse';
// also shown in Contacts and on a contact's Comptabilité tab, without the accounting screens' CSS
import { COMPTABILITE, grantsAction, grantsApp } from '../registry';
import './money.css';
import './journals.css';
import './portfolio.css';
import '../../views/bureau/bureau.css';
import './accounts.css';

type BankAccount = OpOutput<typeof bankAccountsList>[number];

const bk = (s: string) => `compta:bankAccounts.${s}` as LabelKey;
const mk = (s: string) => `compta:money.${s}` as LabelKey;

export function BankAccountDialog({
  account,
  onClose,
  onSaved,
}: {
  account?: BankAccount | null;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const editing = Boolean(account);
  const [name, setName] = useState(account?.label ?? '');
  const [bankName, setBankName] = useState(account?.bankName ?? '');
  const [rib, setRib] = useState('');
  const [invalid, setInvalid] = useState<'invalidLabel' | 'invalidBank' | 'invalidRib' | 'invalidRibKey' | null>(null);
  const ribError = invalid === 'invalidRib' || invalid === 'invalidRibKey';

  function submit() {
    const cleanLabel = name.trim();
    const cleanBank = bankName.trim();
    const cleanRib = normalizeDigits(rib.trim());
    if (!cleanLabel) return setInvalid('invalidLabel');
    if (!cleanBank) return setInvalid('invalidBank');
    if (!editing || cleanRib) {
      const { error } = readRib(cleanRib);
      if (error) return setInvalid(error === 'rib_length' ? 'invalidRib' : 'invalidRibKey');
    }
    setInvalid(null);
    let savedId = account?.id ?? '';
    void w.run(
      async (clientEventId) => {
        if (account) {
          const res = await client.callOp(bankAccountsEdit, {
            clientEventId,
            accountId: account.id,
            label: cleanLabel,
            bankName: cleanBank,
            ...(cleanRib ? { rib: cleanRib } : {}),
          });
          savedId = res.id;
        } else {
          const res = await client.callOp(bankAccountsAdd, {
            clientEventId,
            label: cleanLabel,
            bankName: cleanBank,
            rib: cleanRib,
          });
          savedId = res.id;
        }
      },
      () => {
        if (savedId) onSaved?.(savedId);
        onClose();
      },
      bk('saved'),
    );
  }

  return (
    <Dialog
      title={label(bk(editing ? 'editTitle' : 'addTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? mk('retry') : bk('save')), primary: true, disabled: w.busy || w.blocked, onClick: submit },
        { label: label(mk('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <div className="o-field o-money__row">
          <label className="o-field__label" htmlFor={`${ids}-label`}>
            {label(bk('label'))}
          </label>
          <input
            id={`${ids}-label`}
            className="o-field__input"
            aria-invalid={invalid === 'invalidLabel' || undefined}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
          />
        </div>
        <div className="o-field o-money__row">
          <label className="o-field__label" htmlFor={`${ids}-bank`}>
            {label(bk('bankName'))}
          </label>
          <input
            id={`${ids}-bank`}
            className="o-field__input"
            aria-invalid={invalid === 'invalidBank' || undefined}
            value={bankName}
            onChange={(e) => setBankName(e.target.value)}
            maxLength={120}
          />
        </div>
        <div className="o-field o-money__row">
          <label className="o-field__label" htmlFor={`${ids}-rib`}>
            {label(bk('rib'))}
          </label>
          <input
            id={`${ids}-rib`}
            className="o-field__input"
            dir="ltr"
            inputMode="numeric"
            aria-invalid={ribError || undefined}
            aria-describedby={ribError ? `${ids}-error` : undefined}
            value={rib}
            onChange={(e) => {
              setRib(normalizeDigits(e.target.value));
              if (ribError) setInvalid(null);
            }}
            maxLength={128}
            placeholder={account ? `•••• ${account.ribLast4}` : undefined}
          />
        </div>
        <p className="o-dialog__text">{label(bk(editing ? 'ribKeepHint' : 'ribHint'))}</p>
        {invalid && (
          <p id={`${ids}-error`} className="o-money__refusal" role="alert">
            {label(bk(invalid))}
          </p>
        )}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

const ribMask = (last4: string) => `•••• ${last4}`;
const accountSummary = (a: BankAccount) => `${a.label} — ${a.bankName} (${ribMask(a.ribLast4)})`;
const deactivatePrompt = (prefix: string, a: BankAccount) => `${prefix} (${a.label} — ${a.bankName})`;

function DeactivateDialog({ account, onClose }: { account: BankAccount; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  return (
    <Dialog
      title={label(bk('deactivate'))}
      onClose={onClose}
      buttons={[
        {
          label: label(w.retryable ? mk('retry') : bk('deactivate')),
          destructive: true,
          disabled: w.busy || w.blocked,
          onClick: () =>
            void w.run(
              (clientEventId) => client.callOp(bankAccountsDeactivate, { clientEventId, accountId: account.id }),
              onClose,
              bk('deactivated'),
            ),
        },
        { label: label(mk('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{deactivatePrompt(label(bk('confirmDeactivate')), account)}</p>
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

function SetDefaultDialog({ account, onClose }: { account: BankAccount; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  return (
    <Dialog
      title={label(bk('setDefault'))}
      onClose={onClose}
      buttons={[
        {
          label: label(w.retryable ? mk('retry') : bk('save')),
          primary: true,
          disabled: w.busy || w.blocked,
          onClick: () =>
            void w.run(
              (clientEventId) => client.callOp(bankAccountsSetDefault, { clientEventId, accountId: account.id }),
              onClose,
              bk('defaultSaved'),
            ),
        },
        { label: label(mk('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{accountSummary(account)}</p>
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

// The company owns these accounts. Keep the order, mask, default and PIN challenges of Comptabilité.
// Transfer letters are instructions for the bank. This link cannot initiate or settle a payment.
function AccountHolder() {
  const label = useLabel();
  const granted = usePermissions();
  const company = useOp(meCompany, {}, { retry: false });
  const canOrder = grantsApp(granted, COMPTABILITE)
    && grantsAction(granted, COMPTABILITE.actions['lettres-banque']!)
    && granted.has('supplier_payments.record');
  return (
    <div className="o-contact-accounts">
      {company.data?.name && (
        <dl>
          <dt>{label('compta:bankAccounts.holder')}</dt>
          <dd><bdi>{company.data.name}</bdi></dd>
        </dl>
      )}
      {canOrder && (
        <div>
          <Link to="/a/comptabilite/lettres-banque" className="o-btn o-btn--secondary">{label('compta:bankAccounts.prepare')}</Link>
          <p>{label('compta:bankAccounts.explain')}</p>
        </div>
      )}
    </div>
  );
}

export function BankAccounts() {
  const action = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const canManage = grants(granted, ['cash.manage']);
  const q = useOp(bankAccountsList, {}, { enabled: canManage });
  const [modal, setModal] = useState<
    | { kind: 'add' }
    | { kind: 'edit'; account: BankAccount }
    | { kind: 'default'; account: BankAccount }
    | { kind: 'deactivate'; account: BankAccount }
    | null
  >(null);

  return (
    <div className="o-pf-view" data-bureau="journal">
      <ControlPanel
        start={<Breadcrumbs crumbs={action.crumbs} />}
        create={canManage && (
              <button type="button" className="o-btn o-btn--primary" onClick={() => setModal({ kind: 'add' })}>
                <NewLabel>{label(bk('new'))}</NewLabel>
              </button>
        )}
      />
      <div className="o-content o-pf-content">
        <AccountHolder />
        {q.isPending ? (
          <Loading rows={3} />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !q.data.length ? (
          <Empty help={label(bk('empty'))} action={canManage ? { label: label(bk('new')), onClick: () => setModal({ kind: 'add' }) } : undefined} />
        ) : (
          <div className="o-table-wrap">
            <table className="o-list o-pf-table o-bank-table">
              <thead>
                <tr>
                  <th>{label(bk('label'))}</th>
                  <th>{label(bk('bankName'))}</th>
                  <th>{label(bk('rib'))}</th>
                  <th>{label(bk('status'))}</th>
                  {canManage && <th>{label(bk('actions'))}</th>}
                </tr>
              </thead>
              <tbody>
                {q.data.map((a) => (
                  <tr key={a.id}>
                    <td>
                      {a.label}
                      {a.isDefault && <span className="o-badge">{label(bk('defaultBadge'))}</span>}
                    </td>
                    <td data-label={label(bk('bankName'))}>{a.bankName}</td>
                    <td dir="ltr" data-label={label(bk('rib'))}>{ribMask(a.ribLast4)}</td>
                    <td data-label={label(bk('status'))}><span data-bank-state={a.active ? 'active' : 'inactive'}>{label(bk(a.active ? 'active' : 'inactive'))}</span></td>
                    {canManage && (
                      <td className="o-carnets-actions">
                        <div className="o-actions-inline">
                          {a.active && (
                            <button type="button" className="o-btn o-btn--secondary" onClick={() => setModal({ kind: 'edit', account: a })}>
                              {label(bk('edit'))}
                            </button>
                          )}
                          {a.active && !a.isDefault && (
                            <button type="button" className="o-btn o-btn--secondary" onClick={() => setModal({ kind: 'default', account: a })}>
                              {label(bk('setDefault'))}
                            </button>
                          )}
                          {a.active && (
                            <button type="button" className="o-btn o-btn--secondary" onClick={() => setModal({ kind: 'deactivate', account: a })}>
                              {label(bk('deactivate'))}
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {modal?.kind === 'add' && <BankAccountDialog onClose={() => setModal(null)} />}
      {modal?.kind === 'edit' && <BankAccountDialog account={modal.account} onClose={() => setModal(null)} />}
      {modal?.kind === 'default' && <SetDefaultDialog account={modal.account} onClose={() => setModal(null)} />}
      {modal?.kind === 'deactivate' && <DeactivateDialog account={modal.account} onClose={() => setModal(null)} />}
    </div>
  );
}
