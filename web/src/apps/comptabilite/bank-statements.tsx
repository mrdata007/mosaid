import {
  bankAccountant, bankConfirm, bankMarkPersonal, bankMatches, bankStatementGrid, bankStatementLines, bankStatementPreview,
  bankStatementProposals, bankStatementRefusal, bankStatementsList, bankUndo, bankVoid, FILE_MAX_BYTES, IMPORT_FILE_ERRORS, isIssuedPaper, issuedLinkBankLine, issuedList, parseMoney,
  statementAccounts, paymentsList, supplierPaymentsList, bankDepositsGet, paymentsGet, supplierPaymentsGet, type OpOutput, type OpInput, type z,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { withStepUp } from '../../auth/step-up';
import { ApiFailure } from '../../api/errors';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { usePermissions } from '../../shell/context';
import { formatBigIntMoney } from '../../i18n/format';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { FilePicker } from '../../views/form/FilePicker';
import { ControlPanel } from '../../views/ControlPanel';
import { ErrorState, Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import { formatDateValue } from '../../views/list/widgets';

import { BankAccountDialog } from './bank-accounts';
import { parseStatementGrid, statementAmount, statementHeaderIssues, type GridIssue, type HeaderIssue } from './statement-grid';
import '../../views/form/formbar.css';
import './bank-statements.css';

const separator = ' · ';
const dateRange = ' – ';
const STATUS_TONE = { proposed: 'info', needs_check: 'warning', balanced: 'info', reconciled: 'success', void: undefined } as const;

function StatementAmount({ value }: { value: string }) {
  return (
    <span className="mo-money" dir="ltr">
      {formatBigIntMoney(value)}
    </span>
  );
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
      await cache.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith('bank_statements.') || String(q.queryKey[0]).startsWith('issued.') });
    } catch (e) {
      setError(e);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return { run, busy, error };
}

/** BTP-005: a refusal of bank_statements.grid in words (null = the generic error state). */
export function statementSaveErrorKey(e: unknown): 'saveInvalid' | 'saveDuplicate' | 'saveAccount' | null {
  if (!(e instanceof ApiFailure)) return null;
  if (e.code === 'invalid_input' || e.code === 'invalid_event') return 'saveInvalid';
  if (e.code === 'duplicate_document') return 'saveDuplicate';
  if (e.code === 'not_found') return 'saveAccount';
  return null;
}

type FileRefusal = z.output<typeof bankStatementRefusal>;

/** A file that was not read: every line the server names, or what is wrong with the file itself. The lines can still be typed. */
function FileError({ error, refusal }: { error: unknown; refusal: FileRefusal | undefined }) {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  const { t: tv } = useTranslation('views', { keyPrefix: 'import.errors.file' });
  if (refusal) {
    const more = refusal.count - refusal.issues.length;
    const isPdf = refusal.issues[0]!.kind.startsWith('pdf'); // nobody corrects the bank's PDF
    return (
      <div role="alert" className="o-bank-entry__issues">
        <p>{t('fileRefused')}</p>
        <ul>
          {refusal.issues.map((i, k) => <li key={k}>{t(`fileIssue.${i.kind}`, { line: i.line, column: i.column, value: i.value })}</li>)}
          {more > 0 && <li>{t('moreIssues', { count: more })}</li>}
        </ul>
        <p className="o-bank-entry__hint">{!isPdf && <>{t('fileFix')} </>}{t('fileByHand')}</p>
      </div>
    );
  }
  const code = IMPORT_FILE_ERRORS.find(c => error instanceof ApiFailure && error.code === c);
  if (!code) return <ErrorState error={error} />;
  return <>
    <ErrorState error={error} message={code === 'unsupported_type' ? t('fileType') : tv(code)} />
    <p className="o-bank-entry__hint">{t('fileByHand')}</p>
  </>;
}

const SKIPPED_SHOWN = 100;

type LeftOut = Pick<z.output<typeof bankStatementPreview>, 'skipped' | 'unread'>;

/** What the file holds that is not in the grid: balances, totals and text, other sheets, hidden columns. Said, because an operation could be there. */
function FileLeftOut({ skipped = [], unread = [] }: LeftOut) {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  if (!skipped.length && !unread.length) return null;
  return (
    <div role="status" className="o-bank-entry__issues o-bank-entry__issues--info">
      {skipped.length > 0 && <>
        <p>{t('skipped', { count: skipped.length })}</p>
        <ul>
          {skipped.slice(0, SKIPPED_SHOWN).map(l => <li key={l.line}>{t(`skippedLine.${l.kind}`, { line: l.line, text: l.text })}</li>)}
          {skipped.length > SKIPPED_SHOWN && <li>{t('moreSkipped', { count: skipped.length - SKIPPED_SHOWN })}</li>}
        </ul>
      </>}
      {unread.length > 0 && <>
        <p>{t('unread')}</p>
        <ul>{unread.map((u, k) => <li key={k}>{t(`unreadPart.${u.kind}`, { name: u.name })}</li>)}</ul>
      </>}
      <p className="o-bank-entry__hint">{t('skippedHelp')}</p>
    </div>
  );
}

function EntryGrid({ first, accounts, onSaved, canManageAccounts }: { first: boolean; accounts: { id: string; label: string }[]; onSaved: (id: string) => void; canManageAccounts: boolean }) {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  const client = useApiClient();
  const write = useBankWrite();
  const [lineIssues, setLineIssues] = useState<GridIssue[]>([]);
  const [headerIssues, setHeaderIssues] = useState<HeaderIssue[]>([]);
  const [fileName, setFileName] = useState('');
  const { transport } = useSession();
  const [grid, setGrid] = useState('');
  const [fingerprint, setFingerprint] = useState<string>();
  const fileLines = useRef(''); // the lines as the last file gave them
  const [loading, setLoading] = useState(false);
  const [uploadError, setUploadError] = useState<unknown>();
  const [refusal, setRefusal] = useState<FileRefusal>();
  const [leftOut, setLeftOut] = useState<LeftOut>({});
  const [selectedAccount, setSelectedAccount] = useState('');
  const [addingAccount, setAddingAccount] = useState(false);
  // G2: a labelled button opens the entry (it was a bare disclosure arrow); the dates are typed jj/mm/aaaa
  const [params] = useSearchParams();
  const entry = params.get('entry');
  const [open, setOpen] = useState(entry === 'manual' || entry === 'file');
  // N08: the file leads; the typed box appears on request, or with the lines a file gave (checked before saving)
  const [manual, setManual] = useState(entry === 'manual');
  const fileInput = useRef<HTMLInputElement>(null);
  const rowsInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (entry === 'file') fileInput.current?.focus();
    if (entry === 'manual') rowsInput.current?.focus();
  }, [entry]);
  const [start, setStart] = useState<string | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const ids = useId();
  const accountValue = selectedAccount && accounts.some((a) => a.id === selectedAccount) ? selectedAccount : (accounts[0]?.id ?? '');
  async function preview(file: File) {
    setLoading(true);
    setUploadError(undefined);
    setRefusal(undefined);
    setLeftOut({});
    // The file before goes, with its lines: beside the name of the new one they would pass for its own. Lines typed or changed by hand stay.
    setFingerprint(undefined);
    if (grid === fileLines.current) {
      setGrid('');
      setLineIssues([]);
    }
    let answer: unknown; // a refusal keeps only its code (ApiFailure): the lines it names are read here
    try {
      if (file.size > FILE_MAX_BYTES) throw new ApiFailure(413, 'too_large');
      const upload = transport.upload?.bind(transport);
      if (!upload) throw new ApiFailure(400, 'unsupported_type');
      const result = await client.route(async () => {
        const res = await upload('/v1/bank/statements/preview', file);
        answer = res.body;
        return res;
      }, bankStatementPreview);
      const decimal = (value: string | null) => {
        if (value === null) return '';
        const cents = BigInt(value);
        const n = cents < 0n ? -cents : cents;
        return (cents < 0n ? '-' : '') + String(n / 100n) + '.' + String(n % 100n).padStart(2, '0');
      };
      fileLines.current = result.rows.map(([date, label, amount, balance]) =>
        [date.split('-').reverse().join('/'), '"' + label.replaceAll('"', '""') + '"', decimal(amount), decimal(balance)].join(';')).join('\n');
      setGrid(fileLines.current);
      setManual(true);
      setFingerprint(result.fileSha256);
      setLeftOut(result);
      setLineIssues([]);
      setHeaderIssues([]);
    } catch (err) {
      setUploadError(err);
      setRefusal(bankStatementRefusal.safeParse(answer).data);
    } finally {
      setLoading(false);
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const get = (key: string) => String(form.get(key) ?? '');
    // BTP-005 / EPI-011: every line read here, each fault named with its line (nothing sent while one remains)
    let grid: ReturnType<typeof parseStatementGrid>;
    try {
      grid = parseStatementGrid(get('rows'));
    } catch {
      grid = { rows: [], issues: [{ line: 1, kind: 'columns', value: '' }] }; // an unclosed quote
    }
    const header = { start: get('start'), end: get('end'), opening: get('opening'), closing: get('closing') };
    const hIssues = statementHeaderIssues(header, grid.rows.length + grid.issues.length);
    setLineIssues(grid.issues);
    setHeaderIssues(hIssues);
    if (grid.issues.length || hIssues.length) return;
    const input: Omit<OpInput<typeof bankStatementGrid>, 'clientEventId'> = {
      fileSha256: fingerprint, accountId: get('account'), start: header.start, end: header.end,
      opening: String(statementAmount(header.opening)), closing: String(statementAmount(header.closing)), rows: grid.rows,
    };
    await write.run(JSON.stringify(input), async clientEventId => {
      const saved = await client.callOp(bankStatementGrid, { ...input, clientEventId });
      setGrid('');
      setFingerprint(undefined);
      setLeftOut({});
      onSaved(saved.id);
    });
  }
  return <>
    {/* one solid button in the panel: opened, the toggle steps back for the form's own next step */}
    <button type="button" className={first && !open ? 'o-btn o-btn--primary o-bank-entry__toggle' : 'o-btn o-btn--secondary o-bank-entry__toggle'} aria-expanded={open} aria-controls={`${ids}-entry`} onClick={() => setOpen((o) => !o)}>
      {t('enter')}
    </button>
    {open && <div id={`${ids}-entry`}>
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
      {/* EPI-011: one field per block (label above its input), the file picker in French, the help above the box */}
      <form className="o-bank-entry" noValidate onSubmit={e => void submit(e)}>
        <div className="o-bank-entry__account">
          <label className="o-bank-entry__field">
            <span className="o-bank-entry__label">{t('account')}</span>
            <select className="o-field__input" name="account" required value={accountValue} onChange={e => setSelectedAccount(e.target.value)}>
              {accounts.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
          </label>
          {canManageAccounts && accounts.length > 0 && (
            <button type="button" className="o-btn o-btn--secondary" onClick={() => setAddingAccount(true)}>
              {t('addAccount')}
            </button>
          )}
        </div>
        <div className="o-bank-entry__field">
          <label className="o-bank-entry__label" htmlFor={`${ids}-file`}>{t('file')}</label>
          <FilePicker id={`${ids}-file`} inputRef={fileInput} accept=".csv,.xlsx,.pdf" disabled={loading || write.busy} fileName={loading ? t('reading') : fileName || null}
            onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) { setFileName(file.name); void preview(file); } }} />
        </div>
        {uploadError != null && <FileError error={uploadError} refusal={refusal} />}
        <FileLeftOut {...leftOut} />
        {manual ? (
          <div className="o-bank-entry__field o-bank-entry__grid">
            <span className="o-bank-entry__label">
              <label htmlFor={`${ids}-rows`}>{t('grid')}</label>
              <InfoHint label={t('grid')}>{t('gridExample')}</InfoHint>
            </span>
            <span className="o-bank-entry__hint" id={`${ids}-rows-format`}>{t('gridFormat')}</span>
            <textarea ref={rowsInput} id={`${ids}-rows`} dir="ltr" aria-describedby={`${ids}-rows-format`} className="o-field__input" name="rows" rows={6} value={grid} disabled={loading} onChange={e => setGrid(e.target.value)}
              aria-invalid={lineIssues.length > 0 || headerIssues.includes('empty') || undefined} />
          </div>
        ) : (
          <button type="button" className="o-btn o-btn--secondary o-bank-entry__manual" onClick={() => { flushSync(() => setManual(true)); rowsInput.current?.focus(); }}>
            {t('typeByHand')}
          </button>
        )}
        <div className="o-bank-entry__row">
          <div className="o-bank-entry__field">
            <label className="o-bank-entry__label" htmlFor={`${ids}-start`}>{t('start')}</label>
            <DateInput id={`${ids}-start`} name="start" value={start} onChange={setStart} required formatHint invalid={headerIssues.includes('start') || headerIssues.includes('period')} />
          </div>
          <div className="o-bank-entry__field">
            <label className="o-bank-entry__label" htmlFor={`${ids}-end`}>{t('end')}</label>
            <DateInput id={`${ids}-end`} name="end" value={end} onChange={setEnd} required formatHint invalid={headerIssues.includes('end') || headerIssues.includes('period')} />
          </div>
          <label className="o-bank-entry__field">
            <span className="o-bank-entry__label">{t('opening')}</span>
            <input className="o-field__input" name="opening" inputMode="decimal" required aria-invalid={headerIssues.includes('opening') || undefined} />
          </label>
          <label className="o-bank-entry__field">
            <span className="o-bank-entry__label">{t('closing')}</span>
            <input className="o-field__input" name="closing" inputMode="decimal" required aria-invalid={headerIssues.includes('closing') || undefined} />
          </label>
        </div>
        {(headerIssues.length > 0 || lineIssues.length > 0) && (
          <div role="alert" className="o-bank-entry__issues">
            <p>{t('invalidGrid')}</p>
            <ul>
              {headerIssues.map(h => <li key={h}>{t(`header.${h}`)}</li>)}
              {lineIssues.slice(0, 20).map((l, k) => <li key={k}>{t(`line.${l.kind}`, { line: l.line, value: l.value, ...(l.kind === 'columns' ? { count: Number(l.value) } : {}) })}</li>)}
              {lineIssues.length > 20 && <li>{t('moreIssues', { count: lineIssues.length - 20 })}</li>}
            </ul>
          </div>
        )}
        {write.error != null && <SaveError error={write.error} />}
        <div className="o-bank-entry__actions">
          <button className={accounts.length === 0 ? 'o-btn o-btn--secondary' : 'o-btn o-btn--primary'} disabled={write.busy || loading || accounts.length === 0}>{t('check')}</button>
        </div>
      </form>
    </div>}
    {addingAccount && <BankAccountDialog onClose={() => setAddingAccount(false)} onSaved={(newId) => setSelectedAccount(newId)} />}
  </>;
}

function SaveError({ error }: { error: unknown }) {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  const key = statementSaveErrorKey(error);
  return key ? <ErrorState error={error} message={t(key)} /> : <ErrorState error={error} />;
}

function ManualPayment({ lineId, incoming }: { lineId: string; incoming: boolean }) {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  const ids = useId();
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
  return (
    <div className="o-bank-partial">
      <button
        type="button"
        className="o-btn o-btn--secondary o-bank-partial__toggle"
        aria-expanded={open}
        aria-controls={`${ids}-panel`}
        onClick={() => setOpen((o) => !o)}
      >
        {t('partialInstrument')}
      </button>
      {open && (
        <form id={`${ids}-panel`} className="o-formbar o-bank-partial__form" onSubmit={(e) => void confirm(e)}>
          <div className="o-field" data-size="wide">
            <label className="o-field__label" htmlFor={`${ids}-q`}>
              {t('partnerSearch')}
            </label>
            <div className="o-field__value">
              <input
                id={`${ids}-q`}
                type="search"
                className="o-field__input"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelected('');
                }}
              />
            </div>
          </div>
          <div className="o-field" data-size="list">
            <label className="o-field__label" htmlFor={`${ids}-p`}>
              {t('payment')}
            </label>
            <div className="o-field__value">
              <select
                id={`${ids}-p`}
                className="o-field__input"
                required
                value={selected}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setFinal(false);
                }}
              >
                <option value="">{t('choose')}</option>
                {list.data?.rows.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.partnerName} {String(row.year) + '/' + String(row.number)} {formatBigIntMoney(String(row.amountCentimes))}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="o-field" data-size="date">
            <label className="o-field__label" htmlFor={`${ids}-a`}>
              {t('allocation')}
            </label>
            <div className="o-field__value">
              <input
                id={`${ids}-a`}
                className="o-field__input"
                dir="ltr"
                required
                inputMode="decimal"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            </div>
          </div>
          <div className="o-formbar__actions">
            <button type="submit" className="o-btn o-btn--primary" disabled={write.busy || !current || !amount.ok || amount.centimes <= 0}>
              {t('confirmAllocation')}
              {amount.ok && amount.centimes > 0 && <>{separator}<StatementAmount value={String(amount.centimes)} /></>}
            </button>
          </div>
          {list.isError && (
            <div className="o-formbar__line">
              <ErrorState error={list.error} />
            </div>
          )}
          {current && current.status !== 'cleared' && (
            <label className="o-formbar__line o-bank-partial__check">
              <input type="checkbox" className="o-check" checked={final} onChange={(e) => setFinal(e.target.checked)} />
              <span>{t('finalCentime')}</span>
            </label>
          )}
          {write.error != null && (
            <div className="o-formbar__line">
              <LinkError error={write.error} />
            </div>
          )}
        </form>
      )}
    </div>
  );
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
  const ready = deposit ? !!slip.data?.lines.length && !slip.isFetching : !!payment.data && !payment.isFetching;
  const allocations = payment.data?.allocations.filter(a => !a.released) ?? [];
  return <Dialog title={t(deposit ? 'confirmSlip' : 'confirmBounce')} onClose={onClose}
    buttons={[{ label: t('cancelEffect'), onClick: onClose }, { label: t('confirm') + separator + formatBigIntMoney(choice.amount), primary: true, disabled: !ready || !!error, onClick: onConfirm }]}>
    {error ? <ErrorState error={error} /> : deposit ? slip.data ? <>
      <p>{t('instrumentsCleared')}</p>
      <ul>{slip.data.lines.map(l => <li key={l.paymentId}>{l.instrumentNumber || l.paymentId}{separator}<StatementAmount value={String(l.amountCentimes)} /></li>)}</ul>
      <p>{t('noReopen')}</p>
    </> : <Loading /> : payment.isSuccess ? payment.data ? <>
      <p>{t('instrumentBounced')} {payment.data.instrumentNumber || choice.reference}</p>
      {allocations.length ? <><p>{t('reopened')}</p><ul>{allocations.map(a =>
        <li key={a.documentId}>{a.displayNumber || a.documentId}{separator}<StatementAmount value={String(a.amountCentimes)} /></li>)}</ul></> : <p>{t('noReopen')}</p>}
    </> : <p>{t('unavailable')}</p> : <Loading />}
  </Dialog>;
}

function ManualIssuedInstrument({ lineId, accountId, debitCentimes }: { lineId: string; accountId: string; debitCentimes: bigint }) {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const write = useBankWrite();
  const client = useApiClient();
  const session = useSession();
  const papers = useOp(issuedList, {}, { enabled: open });
  // only a paper written in Mosaid is linked here; a supplier payment alone is matched by the proposals of the line
  const candidates = (papers.data ?? []).filter(isIssuedPaper).filter(
    (p) =>
      p.state === 'given' &&
      p.bankAccountId === accountId &&
      !p.bankLineId &&
      (p.outcome === null || p.outcome === 'cashed') &&
      BigInt(p.amountCentimes) === debitCentimes,
  );
  const current = candidates.find((p) => p.id === selected);
  async function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!current) return;
    await write.run(JSON.stringify(['issued-link', lineId, current.id]), async (clientEventId) => {
      await withStepUp(session, () => client.callOp(issuedLinkBankLine, { clientEventId, paperId: current.id, lineId }));
      setSelected('');
      setOpen(false);
    });
  }
  return (
    <div className="o-bank-partial">
      <button
        type="button"
        className="o-btn o-btn--secondary o-bank-partial__toggle"
        aria-expanded={open}
        aria-controls={`${ids}-issued`}
        onClick={() => setOpen((o) => !o)}
      >
        {t('linkIssued')}
      </button>
      {open && (
        <form id={`${ids}-issued`} className="o-formbar o-bank-partial__form" onSubmit={(e) => void confirm(e)}>
          {papers.isPending ? (
            <Loading />
          ) : papers.isError ? (
            <ErrorState error={papers.error} />
          ) : candidates.length === 0 ? (
            <p className="o-formbar__line" role="status">{t('noIssuedCandidates')}</p>
          ) : (
            <>
              <div className="o-field" data-size="list">
                <label className="o-field__label" htmlFor={`${ids}-paper`}>
                  {t('issuedPaper')}
                </label>
                <div className="o-field__value">
                  <select
                    id={`${ids}-paper`}
                    className="o-field__input"
                    required
                    value={selected}
                    onChange={(e) => setSelected(e.target.value)}
                  >
                    <option value="">{t('chooseIssued')}</option>
                    {candidates.map((p) => (
                      <option key={p.id} value={p.id}>
                        {[p.leafNumber, p.payeeName, formatBigIntMoney(String(p.amountCentimes))].filter(Boolean).join(separator)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="o-formbar__actions">
                <button type="submit" className="o-btn o-btn--primary" disabled={write.busy || !current}>
                  {t('confirmIssuedLink')}{separator}<StatementAmount value={String(debitCentimes)} />
                </button>
              </div>
            </>
          )}
          {write.error != null && (
            <div className="o-formbar__line">
              <LinkError error={write.error} />
            </div>
          )}
        </form>
      )}
    </div>
  );
}

function LinkError({ error }: { error: unknown }) {
  const { t } = useTranslation('compta', { keyPrefix: 'sage-task-3' });
  if (error instanceof ApiFailure && error.code === 'invalid_date') {
    return <ErrorState error={error} message={t('issuedLinkDateInvalid')} />;
  }
  if (error instanceof ApiFailure && (error.code === 'period_locked' || error.code === 'document_linked' || error.code === 'instrument_bounced' || error.code === 'refund_linked')) {
    return <ErrorState error={error} message={t(`refused_${error.code}`)} />;
  }
  return <ErrorState error={error} />;
}

function Matches({ lineId, accountId, lineAmount, balanced, flagged, keywordFlag, incoming }: { lineId: string; accountId: string; lineAmount: string; balanced: boolean; flagged: boolean; keywordFlag: boolean; incoming: boolean }) {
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
  return <section className="o-bank-choices" aria-label={t('choices')}>
    {balanced && choices.isError && <ErrorState error={choices.error} />}
    {balanced && choices.isSuccess && choices.data.length === 0 && <p>{t('none')}</p>}
    {choices.data?.map(p => <p className="o-bank-match" key={p.kind + p.id + p.action}>
      <span><strong>{t(p.kind)} {p.reference}</strong>{separator}<StatementAmount value={p.amount} />{separator}{t(p.action)}</span>
      {mayConfirm && (p.kind !== 'issued_instrument' || perms.has('cheques.issue')) && <button type="button" className="o-btn" disabled={write.busy} onClick={() => {
        if (p.action === 'bounce' || p.kind === 'deposit') setEffect(p);
        else confirmChoice(p);
      }}>{t('confirm')}{separator}<StatementAmount value={p.amount} /></button>}
    </p>)}
    {effect && <InstrumentDialog choice={effect} incoming={incoming} onClose={() => setEffect(null)} onConfirm={() => confirmChoice(effect)} />}
    {matches.isError && <ErrorState error={matches.error} />}
    {matches.isSuccess && matches.data.length === 0 && <p role="status">{t('pendingAccountant')}</p>}
    {matches.data?.map(m => <div className="o-bank-match" key={m.matchId}>
      <span>{t('matched')}{separator}{t(m.kind)}{separator}<StatementAmount value={m.amount} />{separator}{t(m.action)}{m.manualOverride && <strong>{separator}{t('manualOverride')}</strong>}</span>
      {mayConfirm && m.action !== 'bounce' && m.kind !== 'issued_instrument' && (
        <div className="o-bank-match__undo">
          <span id={`undo-${m.matchId}`}>{t(m.action === 'clear' ? 'undoClearWarning' : 'undoWarning')}</span>
          <button type="button" className="o-btn o-btn--secondary" disabled={write.busy} aria-describedby={`undo-${m.matchId}`}
            onClick={() => void write.run(m.matchId, clientEventId => client.callOp(bankUndo, { clientEventId, matchId: m.matchId }))}>{t('undo')}</button>
        </div>
      )}
    </div>)}
    {mayConfirm && balanced && !flagged && <ManualPayment lineId={lineId} incoming={incoming} />}
    {mayConfirm && balanced && !flagged && !incoming && perms.has('cheques.issue') && (
      <ManualIssuedInstrument lineId={lineId} accountId={accountId} debitCentimes={-BigInt(lineAmount)} />
    )}
    {flagged && <p role="status">{t('accountant')}</p>}
    <div className="o-bank-line-actions">
      {(mayConfirm || (flagged && keywordFlag && perms.has('cash.manage'))) && <button type="button" className="o-btn o-btn--secondary" data-testid="bank-line-accountant" disabled={write.busy} onClick={() => void write.run('accountant' + lineId + !flagged,
        clientEventId => client.callOp(bankAccountant, { clientEventId, lineId, flag: !flagged }))}>{t(flagged ? 'release' : 'accountant')}</button>}
      {perms.has('bank.import') && <button type="button" className="o-btn o-btn--secondary" data-testid="bank-line-personal" disabled={write.busy}
        onClick={() => void write.run('personal' + lineId, clientEventId => client.callOp(bankMarkPersonal, { clientEventId, lineId }))}>{t('personal')}</button>}
    </div>
    {write.error != null && <LinkError error={write.error} />}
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
  return <div className="o-pf-view" data-bureau="bank-review"><ControlPanel start={<Breadcrumbs crumbs={action.crumbs} />} />
    <div className="o-content o-pf-content">
      {statements.data?.length === 0 && <p role="status">{t('empty')}</p>}
      {perms.has('bank.import') && <EntryGrid first={statements.data?.length === 0} accounts={accounts.data ?? []} onSaved={select} canManageAccounts={perms.has('cash.manage')} />}
      {accounts.isError && <ErrorState error={accounts.error} />}
      {statements.isPending ? <Loading /> : statements.isError ? <ErrorState error={statements.error} /> :
        !statements.data.length ? null :
          <ul className="o-bank-statements">{statements.data.map(s => <li key={s.id}><button type="button" aria-current={s.id === id || undefined} onClick={() => select(s.id)}>
            <span>{accounts.data?.find(a => a.id === s.accountId)?.label ?? t('account')}{separator}<bdi dir="ltr">{formatDateValue(s.start)}{dateRange}{formatDateValue(s.end)}</bdi></span>
            <span className="o-badge" data-tone={STATUS_TONE[s.status]}>{t(s.status)}</span>
          </button></li>)}</ul>}
      {selected && <>
        <p>{t('opening')} <StatementAmount value={selected.opening} />{separator}{t('closing')} <StatementAmount value={selected.closing} /></p>
        {selected.checks.map((issue, i) => <p role="status" key={i}>{t(`issue_${issue.issue}` as const)}
          {'line' in issue && separator + issue.line}{'gap' in issue && <>{separator}<StatementAmount value={issue.gap} /></>}</p>)}
        {lines.isPending ? <Loading /> : lines.isError ? <ErrorState error={lines.error} /> :
          <table className="o-list o-bank-lines"><thead><tr><th>{t('date')}</th><th>{t('label')}</th><th data-money>{t('amount')}</th></tr></thead>
            <tbody>{lines.data.map(l => <Fragment key={l.id}><tr data-selected={l.id === lineId || undefined}><td data-tabular>{formatDateValue(l.date)}</td><td><button className="o-link" type="button"
              aria-expanded={l.id === lineId} onClick={() => setLineId(l.id)}>{l.label}</button></td><td data-money><StatementAmount value={l.amount} /></td></tr>
              {/* what can be done with a line opens under it, not below the last line of the statement */}
              {l.id === selectedLine?.id && <tr className="o-bank-lines__detail"><td colSpan={3}><Matches lineId={l.id} accountId={selected.accountId} lineAmount={l.amount} incoming={BigInt(l.amount) > 0n}
                keywordFlag={l.keywordFlag} flagged={l.accountantReview} balanced={selected.status === 'balanced'} /></td></tr>}
            </Fragment>)}</tbody></table>}
        {perms.has('bank.reconcile') && perms.has('cash.manage') && selected.status !== 'void' &&
          <details className="o-bank-void"><summary>{t('voidAction')}</summary><button type="button" className="o-btn o-btn--secondary" disabled={write.busy}
            onClick={() => void write.run('void' + id, clientEventId => client.callOp(bankVoid, { clientEventId, statementId: id }))}>{t('confirmVoid')}</button></details>}
        {write.error != null && <ErrorState error={write.error} />}
      </>}
    </div>
  </div>;
}
