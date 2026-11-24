import {
  bankAccountant, bankConfirm, bankMarkPersonal, bankMatches, bankStatementGrid, bankStatementLines,
  bankStatementProposals, bankStatementsList, bankUndo, bankVoid, FILE_MAX_BYTES, parseCsv, parseMoney,
  statementAccounts, paymentsList, supplierPaymentsList, bankDepositsGet, paymentsGet, supplierPaymentsGet, type OpOutput, type OpInput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { ApiFailure } from '../../api/errors';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { ControlPanel } from '../../views/ControlPanel';
import { Empty, ErrorState, Loading } from '../../views/states/states';

import { BankAccountDialog } from './bank-accounts';

const separator = ' · ';
const dateRange = ' – ';

function amountText(value: string) {
  const n = BigInt(value);
  const cents = n < 0n ? -n : n;
  return (n < 0n ? '−' : '') + (cents / 100n).toLocaleString('fr-FR') + ',' + (cents % 100n).toString().padStart(2, '0') + ' DH';
}

// An uncertain response must be retried with the same event. A changed
// selection gets a distinct event before it can reach the API.
function useBankWrite() {
  const pending = useRef(false);
  const events = useRef(new Map<string, string>());
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function run(key: string, submit: (event: string) => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const event = events.current.get(key) ?? crypto.randomUUID();
      events.current.set(key, event);
      await submit(event);
      events.current.delete(key);
      await cache.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith('bank_statements.') });
    } catch (e) {
      setError(e);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return { run, busy, error };
}

function EntryGrid({ accounts, onSaved, canManageAccounts }: { accounts: { id: string; label: string }[]; onSaved: (id: string) => void; canManageAccounts: boolean }) {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  const client = useApiClient();
  const write = useBankWrite();
  const [bad, setBad] = useState(false);
  const { transport } = useSession();
  const [grid, setGrid] = useState('');
  const [fingerprint, setFingerprint] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [uploadError, setUploadError] = useState<unknown>();
  const [selectedAccount, setSelectedAccount] = useState('');
  const [addingAccount, setAddingAccount] = useState(false);
  const accountValue = selectedAccount && accounts.some((a) => a.id === selectedAccount) ? selectedAccount : (accounts[0]?.id ?? '');
  async function preview(file: File) {
    setLoading(true);
    setUploadError(undefined);
    try {
      if (file.size > FILE_MAX_BYTES) throw new ApiFailure(413, 'too_large');
      const upload = transport.upload?.bind(transport);
      if (!upload) throw new ApiFailure(400, 'unsupported_type');
      const result = await client.route(() => upload('/v1/bank/statements/preview', file),
        bankStatementGrid.input.pick({ rows: true, fileSha256: true }).required());
      const decimal = (value: string | null) => {
        if (value === null) return '';
        const cents = BigInt(value);
        const n = cents < 0n ? -cents : cents;
        return (cents < 0n ? '-' : '') + String(n / 100n) + '.' + String(n % 100n).padStart(2, '0');
      };
      setGrid('sep=;\n' + result.rows.map(([date, label, amount, balance]) =>
        [date, '"' + label.replaceAll('"', '""') + '"', decimal(amount), decimal(balance)].join(';')).join('\n'));
      setFingerprint(result.fileSha256);
      setBad(false);
    } catch (err) {
      setUploadError(err);
    } finally {
      setLoading(false);
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const get = (key: string) => String(form.get(key) ?? '');
    const money = (value: string) => {
      const parsed = parseMoney(value);
      if (!parsed.ok) throw new Error('invalid_amount');
      return String(parsed.centimes);
    };
    let input: Omit<OpInput<typeof bankStatementGrid>, 'clientEventId'>;
    try {
      const rows = parseCsv(get('rows')).filter(row => row.some(Boolean)).map(row => {
        if (row.length < 3 || row.length > 4) throw new Error('invalid_input');
        return [row[0]!, row[1]!, money(row[2]!), row[3] ? money(row[3]) : null] as [string, string, string, string | null];
      });
      input = { fileSha256: fingerprint, accountId: get('account'), start: get('start'), end: get('end'), opening: money(get('opening')), closing: money(get('closing')), rows };
      setBad(false);
    } catch {
      setBad(true);
      return;
    }
    await write.run(JSON.stringify(input), async clientEventId => {
      const saved = await client.callOp(bankStatementGrid, { ...input, clientEventId });
      setGrid('');
      setFingerprint(undefined);
      onSaved(saved.id);
    });
  }
  return <>
    <details><summary>{t('enter')}</summary>
      {accounts.length === 0 && (
        <div role="status" style={{ marginBottom: '0.75rem' }}>
          <p>{t('noAccounts')}</p>
          {canManageAccounts && (
            <button type="button" className="o-btn o-btn--primary" onClick={() => setAddingAccount(true)}>
              {t('addAccount')}
            </button>
          )}
        </div>
      )}
      <form onSubmit={e => void submit(e)}>
        <label>{t('account')} <select name="account" required value={accountValue} onChange={e => setSelectedAccount(e.target.value)}>
          {accounts.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select></label>
        {canManageAccounts && accounts.length > 0 && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setAddingAccount(true)}>
            {t('addAccount')}
          </button>
        )}
        <label>{t('start')} <input name="start" type="date" required /></label>
        <label>{t('end')} <input name="end" type="date" required /></label>
        <label>{t('opening')} <input name="opening" inputMode="decimal" required /></label>
        <label>{t('closing')} <input name="closing" inputMode="decimal" required /></label>
        <label>{t('file')} <input type="file" accept=".csv,.xlsx" disabled={loading || write.busy}
          onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void preview(file); }} /></label>
        {uploadError != null && <ErrorState error={uploadError} />}
        <label>{t('grid')} <textarea name="rows" rows={5} value={grid} disabled={loading} onChange={e => setGrid(e.target.value)} required /></label>
        {bad && <p role="alert">{t('invalidGrid')}</p>}
        {write.error != null && <ErrorState error={write.error} />}
        <button className="o-btn o-btn--primary" disabled={write.busy || loading || accounts.length === 0}>{t('check')}</button>
      </form>
    </details>
    {addingAccount && <BankAccountDialog onClose={() => setAddingAccount(false)} onSaved={(newId) => setSelectedAccount(newId)} />}
  </>;
}

function ManualPayment({ lineId, incoming }: { lineId: string; incoming: boolean }) {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [typed, setTyped] = useState('');
  const [final, setFinal] = useState(false);
  const write = useBankWrite();
  const client = useApiClient();
  const list = useOp(incoming ? paymentsList : supplierPaymentsList, {
    filters: ['transfer', 'cheque', 'lcn', 'recorded', 'deposited', 'cleared'], groupBy: null, groupKey: null, limit: 50, offset: 0,
    sort: { field: 'date', dir: 'desc' }, search: query ? { field: 'partner', text: query } : null,
  }, { enabled: open });
  const amount = parseMoney(typed);
  const current = list.data?.rows.find(row => row.id === selected);
  async function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!current || !amount.ok || amount.centimes <= 0) return;
    const item = { kind: 'payment' as const, id: current.id, action: current.status !== 'cleared' && final ? 'clear' as const : 'link' as const, amount: String(amount.centimes) };
    await write.run(JSON.stringify([lineId, item]), async clientEventId => {
      await client.callOp(bankConfirm, { clientEventId, lineId, items: [item] });
      setFinal(false);
      setTyped('');
      setSelected('');
    });
  }
  return <details onToggle={e => setOpen(e.currentTarget.open)}><summary>{t('partialInstrument')}</summary>
    {open && <form onSubmit={e => void confirm(e)}>
      <label>{t('partnerSearch')} <input value={query} onChange={e => { setQuery(e.target.value); setSelected(''); }} /></label>
      {list.isError && <ErrorState error={list.error} />}
      <label>{t('payment')} <select required value={selected} onChange={e => { setSelected(e.target.value); setFinal(false); }}>
        <option value="">{t('choose')}</option>
        {list.data?.rows.map(row => <option key={row.id} value={row.id}>{row.partnerName} {String(row.year) + '/' + String(row.number)} {amountText(String(row.amountCentimes))}</option>)}
      </select></label>
      {current && current.status !== 'cleared' && <label><input type="checkbox" checked={final} onChange={e => setFinal(e.target.checked)} />{t('finalCentime')}</label>}
      <label>{t('allocation')} <input required inputMode="decimal" value={typed} onChange={e => setTyped(e.target.value)} /></label>
      <button className="o-btn" disabled={write.busy || !current || !amount.ok || amount.centimes <= 0}>{t('confirm')}</button>
      {write.error != null && <ErrorState error={write.error} />}
    </form>}
  </details>;
}

type Choice = OpOutput<typeof bankStatementProposals>[number];

function InstrumentDialog({ choice, incoming, onConfirm, onClose }: {
  choice: Choice; incoming: boolean; onConfirm: () => void; onClose: () => void;
}) {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  const deposit = choice.kind === 'deposit';
  const slip = useOp(bankDepositsGet, { id: choice.id }, { enabled: deposit });
  // A debit on the bank statement returns a customer's incoming cheque.
  const payment = useOp(incoming ? supplierPaymentsGet : paymentsGet, { paymentId: choice.id }, { enabled: !deposit });
  const error = deposit ? slip.error : payment.error;
  const tooLarge = deposit && (slip.data?.lines.length ?? 0) > 50;
  const ready = deposit ? !!slip.data?.lines.length && !slip.isFetching && !tooLarge : !!payment.data && !payment.isFetching;
  const allocations = payment.data?.allocations.filter(a => !a.released) ?? [];
  return <Dialog title={t(deposit ? 'confirmSlip' : 'confirmBounce')} onClose={onClose}
    buttons={[{ label: t('cancelEffect'), onClick: onClose }, { label: t('confirm'), primary: true, disabled: !ready || !!error, onClick: onConfirm }]}>
    {error ? <ErrorState error={error} /> : deposit ? slip.data ? <>
      <p>{t('instrumentsCleared')}</p>
      <ul>{slip.data.lines.map(l => <li key={l.paymentId}>{l.instrumentNumber || l.paymentId}{separator}{amountText(String(l.amountCentimes))}</li>)}</ul>
      <p>{t('noReopen')}</p>
      {tooLarge && <p>{t('splitSlip')}</p>}
    </> : <Loading /> : payment.isSuccess ? payment.data ? <>
      <p>{t('instrumentBounced')} {payment.data.instrumentNumber || choice.reference}</p>
      {allocations.length ? <><p>{t('reopened')}</p><ul>{allocations.map(a =>
        <li key={a.documentId}>{a.displayNumber || a.documentId}{separator}{amountText(String(a.amountCentimes))}</li>)}</ul></> : <p>{t('noReopen')}</p>}
    </> : <p>{t('unavailable')}</p> : <Loading />}
  </Dialog>;
}

function Matches({ lineId, balanced, flagged, keywordFlag, incoming }: { lineId: string; balanced: boolean; flagged: boolean; keywordFlag: boolean; incoming: boolean }) {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  const client = useApiClient();
  const perms = usePermissions();
  const mayConfirm = perms.has('bank.reconcile') && perms.has('cash.manage');
  const choices = useOp(bankStatementProposals, { lineId }, { enabled: balanced });
  const matches = useOp(bankMatches, { lineId });
  const write = useBankWrite();
  const [effect, setEffect] = useState<Choice | null>(null);
  function confirmChoice(p: Choice) {
    setEffect(null);
    void write.run(JSON.stringify([lineId, p]), clientEventId => client.callOp(bankConfirm, {
      clientEventId, lineId, items: [{ kind: p.kind, id: p.id, action: p.action, amount: p.amount }]
    }));
  }
  return <section aria-label={t('choices')}>
    {balanced && choices.isError && <ErrorState error={choices.error} />}
    {balanced && choices.isSuccess && choices.data.length === 0 && <p>{t('none')}</p>}
    {choices.data?.map(p => <p key={p.kind + p.id + p.action}>
      <strong>{t(p.kind)} {p.reference}</strong>{separator}{amountText(p.amount)}{separator}{t(p.action)}
      {mayConfirm && <button type="button" className="o-btn" disabled={write.busy} onClick={() => {
        if (p.action === 'bounce' || p.kind === 'deposit') setEffect(p);
        else confirmChoice(p);
      }}>{t('confirm')}</button>}
    </p>)}
    {effect && <InstrumentDialog choice={effect} incoming={incoming} onClose={() => setEffect(null)} onConfirm={() => confirmChoice(effect)} />}
    {matches.isError && <ErrorState error={matches.error} />}
    {matches.isSuccess && matches.data.length === 0 && <p role="status">{t('pendingAccountant')}</p>}
    {matches.data?.map(m => <p key={m.matchId}>{t('matched')}{separator}{t(m.kind)}{separator}{amountText(m.amount)}{separator}{t(m.action)}{m.manualOverride && <strong>{separator}{t('manualOverride')}</strong>}
      {mayConfirm && m.action === 'link' && <span><span>{t('undoWarning')} </span><button type="button" disabled={write.busy}
        onClick={() => void write.run(m.matchId, clientEventId => client.callOp(bankUndo, { clientEventId, matchId: m.matchId }))}>{t('undo')}</button></span>}
    </p>)}
    {mayConfirm && balanced && !flagged && <ManualPayment lineId={lineId} incoming={incoming} />}
    {flagged && <p role="status">{t('accountant')}</p>}
    {(mayConfirm || (flagged && keywordFlag && perms.has('cash.manage'))) && <button type="button" disabled={write.busy} onClick={() => void write.run('accountant' + lineId + !flagged,
      clientEventId => client.callOp(bankAccountant, { clientEventId, lineId, flag: !flagged }))}>{t(flagged ? 'release' : 'accountant')}</button>}
    {perms.has('bank.import') && <button type="button" disabled={write.busy}
      onClick={() => void write.run('personal' + lineId, clientEventId => client.callOp(bankMarkPersonal, { clientEventId, lineId }))}>{t('personal')}</button>}
    {write.error != null && <ErrorState error={write.error} />}
  </section>;
}

export function BankStatements() {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  const action = useAction();
  const perms = usePermissions();
  const client = useApiClient();
  const write = useBankWrite();
  const statements = useOp(bankStatementsList, {});
  const accounts = useOp(statementAccounts, {});
  const [id, setId] = useState('');
  const [lineId, setLineId] = useState('');
  const selected = statements.data?.find(s => s.id === id);
  const lines = useOp(bankStatementLines, { statementId: id }, { enabled: Boolean(selected) });
  const selectedLine = lines.data?.find(l => l.id === lineId);
  const select = (value: string) => { setId(value); setLineId(''); };
  return <div className="o-pf-view"><ControlPanel start={<Breadcrumbs crumbs={action.crumbs} />} />
    <div className="o-content o-pf-content">
      {perms.has('bank.import') && <EntryGrid accounts={accounts.data ?? []} onSaved={select} canManageAccounts={perms.has('cash.manage')} />}
      {accounts.isError && <ErrorState error={accounts.error} />}
      {statements.isPending ? <Loading /> : statements.isError ? <ErrorState error={statements.error} /> :
        !statements.data.length ? <Empty help={t('empty')} /> :
          <ul>{statements.data.map(s => <li key={s.id}><button className="o-link" type="button" onClick={() => select(s.id)}>
            {accounts.data?.find(a => a.id === s.accountId)?.label ?? t('account')}{separator}{s.start}{dateRange}{s.end}{separator}{t(s.status)}
          </button></li>)}</ul>}
      {selected && <>
        <p>{t('splitSlip')}</p>
        <p>{t('opening')} {amountText(selected.opening)}{separator}{t('closing')} {amountText(selected.closing)}</p>
        {selected.checks.map((issue, i) => <p role="status" key={i}>{t(`issue_${issue.issue}` as const)}
          {'line' in issue && ' · ' + issue.line}{'gap' in issue && ' · ' + amountText(issue.gap)}</p>)}
        {lines.isPending ? <Loading /> : lines.isError ? <ErrorState error={lines.error} /> :
          <table className="o-list"><thead><tr><th>{t('date')}</th><th>{t('label')}</th><th>{t('amount')}</th></tr></thead>
            <tbody>{lines.data.map(l => <tr key={l.id}><td>{l.date}</td><td><button className="o-link" type="button"
              onClick={() => setLineId(l.id)}>{l.label}</button></td><td>{amountText(l.amount)}</td></tr>)}</tbody></table>}
        {selectedLine && <Matches key={selectedLine.id} lineId={selectedLine.id} incoming={BigInt(selectedLine.amount) > 0n}
          keywordFlag={selectedLine.keywordFlag} flagged={selectedLine.accountantReview} balanced={selected.status === 'balanced'} />}
        {perms.has('bank.reconcile') && perms.has('cash.manage') && selected.status !== 'void' &&
          <details><summary>{t('voidAction')}</summary><button type="button" disabled={write.busy}
            onClick={() => void write.run('void' + id, clientEventId => client.callOp(bankVoid, { clientEventId, statementId: id }))}>{t('confirmVoid')}</button></details>}
        {write.error != null && <ErrorState error={write.error} />}
      </>}
    </div>
  </div>;
}
