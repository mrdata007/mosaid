// Mosaid Finance › Dépenses (1595, REVIEW STOP: money): the expenses proposed from a receipt (Capture, WhatsApp) and what
// became of them. A proposal counts nowhere; Confirmer (ExpenseConfirm.tsx) puts it in the cash or the bank, the VAT, the
// books and the accountant file. Rejeter (expenses.reject) moves nothing. Annuler (expenses.cancel, a reason, PIN) takes a
// confirmed one out again and the cash comes back. The API client asks the PIN when the server wants one. ?id= shows one
// expense alone: where Capture and the record links send. Figures are the server's.
import '../../i18n/ns/accueil';
import '../../i18n/ns/compta';
import '../../i18n/ns/views';
import { expensesCancel, expensesGet, expensesList, expensesReject, type OpOutput } from '@erp/contract';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { apiBase } from '../../api/transport';
import { currentLanguage, loadArabicNamespace } from '../../i18n';
import { Money } from '../../i18n/Money';
import { Shape, type Status } from '../../mosaid/Shape';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { RefusalLine, useMoneyWrite } from '../comptabilite/money';
import type { AppScreens } from '../registry';
import { ExpenseConfirm } from './ExpenseConfirm';
import { financePage } from './home';
import './expenses.css';

export type Expense = OpOutput<typeof expensesGet>;
type Action = 'confirm' | 'reject' | 'cancel';

const PAGE = 100;
/** The most expenses.list answers at once: the "to confirm" list is not paged, it is worked through. */
const MOST = 200;
const FILTERS = ['todo', 'confirmed', 'all'] as const;
const SHAPES: Record<Expense['status'], Status> = { proposed: 'warn', needs_check: 'warn', confirmed: 'ok', rejected: 'danger', cancelled: 'danger' };

/** The receipt's photo when it is one of our files (Capture: "file:<id>"); a photo from elsewhere has no web address. */
export function receiptUrl(photoPath: string): string | null {
  const file = /^file:([0-9a-f-]{36})$/i.exec(photoPath)?.[1];
  return file ? `${apiBase()}/v1/files/${file}` : null;
}

function Card({ e, onAction, alone }: { e: Expense; onAction: ((a: Action) => void) | null; alone: boolean }) {
  const { t } = useTranslation('accueil');
  const photo = receiptUrl(e.photoPath);
  const waiting = e.status === 'proposed' || e.status === 'needs_check';
  return (
    <li className="o-expense" data-testid={`expense-${e.id}`}>
      <div className="o-expense__head">
        <strong>{e.totalCentimes === null ? t('expenses.noTotal') : <Money centimes={e.totalCentimes} />}</strong>
        <span className="o-expense__status" data-status={e.status}><Shape s={SHAPES[e.status]} />{t(`expenses.status.${e.status}`)}</span>
      </div>
      <div className="o-expense__facts">
        <span>{e.expenseDate ? <bdi>{formatDateValue(e.expenseDate)}</bdi> : t('expenses.noDate')}</span>
        {e.categoryName && <span><bdi>{e.categoryName}</bdi></span>}
        {e.supplierName && <span><bdi>{e.supplierName}</bdi></span>}
        {e.vatCentimes !== null && <span>{t('expenses.vat')} <Money centimes={e.vatCentimes} /></span>}
        {e.status === 'confirmed' && e.paidFrom && <span>{t(`expenses.from.${e.paidFrom}`)}</span>}
        {e.number !== null && <span>{t('expenses.number', { number: `${e.number}/${e.year}` })}</span>}
        {e.cancelReason && <span>{t('expenses.reason')} <bdi>{e.cancelReason}</bdi></span>}
        {photo && <a href={photo} target="_blank" rel="noopener noreferrer">{t('expenses.receipt')}</a>}
      </div>
      {onAction && waiting && (
        <div className="o-expense__actions">
          {/* one solid button at most: on several lines each « Confirmer » is outlined */}
          <button type="button" className={alone ? 'o-btn o-btn--primary' : 'o-btn o-btn--outline'} onClick={() => onAction('confirm')}>{t('expenses.confirm.action')}</button>
          <button type="button" className="o-btn o-btn--secondary" onClick={() => onAction('reject')}>{t('expenses.reject.action')}</button>
        </div>
      )}
      {onAction && e.status === 'confirmed' && (
        <div className="o-expense__actions">
          <button type="button" className="o-btn o-btn--secondary" onClick={() => onAction('cancel')}>{t('expenses.cancel.action')}</button>
        </div>
      )}
    </li>
  );
}

/** Rejeter a proposal, or Annuler a confirmed expense (with its reason): the dialog says what will happen first. */
function Decide({ e, kind, onClose }: { e: Expense; kind: 'reject' | 'cancel'; onClose: () => void }) {
  const { t } = useTranslation('accueil');
  const label = useLabel();
  const client = useApiClient();
  const id = useId();
  const write = useMoneyWrite();
  const [reason, setReason] = useState('');
  const [asked, setAsked] = useState(false);
  const cancel = kind === 'cancel';

  function submit() {
    setAsked(true);
    if (cancel && !reason.trim()) return;
    void write.run(
      (clientEventId) => (cancel ? client.callOp(expensesCancel, { clientEventId, expenseId: e.id, reason }) : client.callOp(expensesReject, { expenseId: e.id })),
      onClose,
      cancel ? 'accueil:expenses.cancel.done' : 'accueil:expenses.reject.done',
    );
  }

  return (
    <Dialog
      title={t(cancel ? 'expenses.cancel.title' : 'expenses.reject.title')}
      compact
      onClose={onClose}
      buttons={[
        { label: label('compta:money.close'), onClick: onClose },
        { label: write.retryable ? label('compta:money.retry') : t(cancel ? 'expenses.cancel.action' : 'expenses.reject.confirm'), destructive: true, disabled: write.busy || write.blocked, onClick: submit },
      ]}
    >
      <p>{t(cancel ? (e.paidFrom === 'cash' ? 'expenses.cancel.cash' : 'expenses.cancel.bank') : 'expenses.reject.body')}</p>
      {cancel && (
        <div className="o-dialog__field">
          <label htmlFor={id}>{t('expenses.cancel.reason')}</label>
          <input id={id} className="o-field__input" maxLength={300} value={reason} onChange={(x) => setReason(x.target.value)} />
        </div>
      )}
      {cancel && asked && !reason.trim() && <p className="o-money__refusal" role="alert">{t('expenses.missing.reason')}</p>}
      {write.busy && <p role="status">{label('compta:money.working')}</p>}
      <RefusalLine refusal={write.refusal} />
    </Dialog>
  );
}

/** The rows and the open dialog. The dialog lives here, not in its row: a row that leaves the list does not take the message with it. */
function Cards({ rows, empty }: { rows: Expense[]; empty: string }) {
  const canDecide = usePermissions().has('expenses.confirm');
  const [open, setOpen] = useState<{ action: Action; e: Expense } | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      {rows.length === 0 ? <Empty help={empty} /> : (
        <ul>{rows.map((e) => <Card key={e.id} e={e} alone={rows.length === 1} onAction={canDecide ? (action) => setOpen({ action, e }) : null} />)}</ul>
      )}
      {open?.action === 'confirm' && <ExpenseConfirm e={open.e} onClose={close} />}
      {open && open.action !== 'confirm' && <Decide e={open.e} kind={open.action} onClose={close} />}
    </>
  );
}

/** The first query without an answer that failed or waits for the network. */
type Read = { data: unknown; isError: boolean; isPaused: boolean; error: ApiFailure | null; refetch: () => unknown };
const broken = (reads: Read[]) => reads.find((q) => q.isError || (q.data === undefined && q.isPaused));
const Broken = ({ read }: { read: Read }) => <ErrorState error={read.error ?? new ApiFailure(0, 'network')} onRetry={() => void read.refetch()} />;

function OneExpense({ id }: { id: string }) {
  const { t } = useTranslation('accueil');
  const q = useOp(expensesGet, { id });
  const bad = broken([q]);
  return (
    <>
      <Link to="/a/finance/depenses">{t('expenses.back')}</Link>
      {bad ? <Broken read={bad} /> : q.data ? <Cards rows={[q.data]} empty="" /> : <Loading rows={2} />}
    </>
  );
}

function ExpenseList() {
  const { t } = useTranslation('accueil');
  const canDecide = usePermissions().has('expenses.confirm');
  const [view, setView] = useState<(typeof FILTERS)[number]>('todo');
  const [page, setPage] = useState(0);
  const todo = view === 'todo';
  const proposed = useOp(expensesList, { status: 'proposed', offset: 0, limit: MOST });
  const incomplete = useOp(expensesList, { status: 'needs_check', offset: 0, limit: MOST });
  // one row more than a page says whether there is a next one
  const others = useOp(expensesList, { status: view === 'confirmed' ? 'confirmed' : null, offset: page * PAGE, limit: PAGE + 1 }, { enabled: !todo });
  const reads = todo ? [incomplete, proposed] : [others];
  const bad = broken(reads);
  const ready = reads.every((q) => q.data !== undefined);
  const rows = todo ? [...(incomplete.data ?? []), ...(proposed.data ?? [])] : (others.data ?? []).slice(0, PAGE);

  return (
    <>
      <p>{t('expenses.note')}{!canDecide && ` ${t('expenses.readOnly')}`}</p>
      <div className="o-expenses__filters" role="group" aria-label={t('expenses.filters')}>
        {FILTERS.map((f) => (
          <button key={f} type="button" className="o-btn o-btn--secondary" aria-pressed={view === f} onClick={() => { setView(f); setPage(0); }}>
            {t(`expenses.filter.${f}`)}
          </button>
        ))}
      </div>
      {bad ? <Broken read={bad} /> : !ready ? <Loading rows={4} /> : <Cards rows={rows} empty={t(`expenses.empty.${view}`)} />}
      {todo && reads.some((q) => q.data?.length === MOST) && <p>{t('expenses.maybeMore')}</p>}
      {!todo && ready && (page > 0 || (others.data?.length ?? 0) > PAGE) && (
        <div className="o-expense__actions">
          {page > 0 && <button type="button" className="o-btn o-btn--secondary" onClick={() => setPage(page - 1)}>{t('exposure.previous')}</button>}
          {(others.data?.length ?? 0) > PAGE && <button type="button" className="o-btn o-btn--secondary" onClick={() => setPage(page + 1)}>{t('exposure.next')}</button>}
        </div>
      )}
    </>
  );
}

export function Expenses() {
  const { t } = useTranslation('accueil');
  const id = useSearchParams()[0].get('id');
  return (
    <section className="o-expenses" aria-label={t('expenses.title')}>
      {id ? <OneExpense key={id} id={id} /> : <ExpenseList />}
    </section>
  );
}

export async function expensesScreens(): Promise<AppScreens> {
  // The shell already has the Arabic menu labels when this lazy page first opens.
  if (currentLanguage() === 'ar') await Promise.all([loadArabicNamespace('accueil'), loadArabicNamespace('compta')]);
  return { depenses: { page: financePage(Expenses, 'expenses.title') } };
}
