// Comptabilité › Carnets: the cheque books and LCN books of the company (instrument_books.*). The owner
// (cheques.issue) creates a book with « Nouveau carnet »; whoever may see the supplier payments sees the list.
// Nothing is computed here but a count of free leaves, taken from the book's own leaves (instrument_books.get).
// « Imprimer les talons »: one label per leaf number, printed by the browser (print or save as PDF).
import {
  instrumentBookAccounts,
  instrumentBooksCreate,
  instrumentBooksGet,
  instrumentBooksList,
  type OpOutput,
} from '@erp/contract';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiFailure } from '../../api/errors';
import { opKey, useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel, NewLabel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { normalizeDigits } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { grants } from '../permissions';
import type { LabelKey } from '../registry';
import { RefusalLine, refusalOf, todayIso, type Refusal } from './money';

type Book = OpOutput<typeof instrumentBooksList>[number];
type BookDetail = OpOutput<typeof instrumentBooksGet>;
type Kind = Book['kind'];
type Status = Book['status'];
type Account = OpOutput<typeof instrumentBookAccounts>[number];

const accountText = (a: Account) => `${a.bankName} — ${a.label}`;

const ck = (s: string) => `compta:carnets.${s}` as LabelKey;
const mk = (s: string) => `compta:money.${s}` as LabelKey;

/** The most leaves one book can hold (the database refuses more). */
export const MAX_LEAVES = 500;

export interface BookFilters {
  kind: '' | Kind;
  accountId: string;
  status: '' | Status;
  number: string;
}
export const NO_FILTERS: BookFilters = { kind: '', accountId: '', status: '', number: '' };

/** Free leaves of a book: the ones still to be written (not reserved, printed, used, spoiled or lost). */
export function leavesLeft(book: Pick<BookDetail, 'leaves'>): number {
  return book.leaves.filter((l) => l.state === 'free').length;
}

/** Does the typed number fall in the book (its first or last leaf, a part of one, or a leaf between them)? */
export function bookHasNumber(book: Pick<Book, 'firstNumber' | 'lastNumber'>, typed: string): boolean {
  const q = normalizeDigits(typed.trim());
  if (!q) return true;
  if (!/^[0-9]+$/.test(q)) return false;
  if (book.firstNumber.includes(q) || book.lastNumber.includes(q)) return true;
  if (q.length !== book.firstNumber.length) return false;
  const n = BigInt(q);
  return n >= BigInt(book.firstNumber) && n <= BigInt(book.lastNumber);
}

export function filterBooks(books: readonly Book[], f: BookFilters): Book[] {
  return books.filter(
    (b) =>
      (!f.kind || b.kind === f.kind) &&
      (!f.accountId || b.bankAccountId === f.accountId) &&
      (!f.status || b.status === f.status) &&
      bookHasNumber(b, f.number),
  );
}

/** Pure check of the dialog's numbers; null = fine. The server checks again. */
export function bookProblem(kind: Kind, first: string, last: string): 'invalidNumbers' | 'invalidLength' | 'invalidRange' | 'tooMany' | null {
  if (!/^[0-9]+$/.test(first) || !/^[0-9]+$/.test(last)) return 'invalidNumbers';
  if (first.length !== last.length || (kind === 'cheque' && first.length !== 7)) return 'invalidLength';
  const span = BigInt(last) - BigInt(first);
  if (span < 0n) return 'invalidRange';
  if (span >= BigInt(MAX_LEAVES)) return 'tooMany';
  return null;
}

export function leafNumbers(book: Pick<BookDetail, 'leaves'>): string[] {
  return book.leaves.map((l) => l.number).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

type Problem = NonNullable<ReturnType<typeof bookProblem>> | 'numberTaken' | 'noAccount';

export function NewBookDialog({ accounts, onClose }: { accounts: Account[]; onClose: () => void }) {
  const label = useLabel();
  const granted = usePermissions();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const ids = useId();
  const [kind, setKind] = useState<Kind>('cheque');
  const [accountId, setAccountId] = useState(accounts.length === 1 ? accounts[0]!.id : '');
  const [series, setSeries] = useState('');
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [receivedOn, setReceivedOn] = useState(todayIso());
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  // one event id per attempt: the same one goes out again after a network failure, a new one after a clear refusal
  const eventId = useRef(crypto.randomUUID());

  async function submit() {
    if (sending.current) return;
    const f = normalizeDigits(first.trim());
    const l = normalizeDigits(last.trim());
    if (!accountId) return setProblem('noAccount');
    const bad = bookProblem(kind, f, l);
    if (bad) return setProblem(bad);
    setProblem(null);
    setRefusal(null);
    sending.current = true;
    setBusy(true);
    try {
      await client.callOp(instrumentBooksCreate, {
        clientEventId: eventId.current,
        kind,
        bankAccountId: accountId,
        ...(series.trim() ? { series: series.trim() } : {}),
        firstNumber: f,
        lastNumber: l,
        ...(receivedOn ? { receivedOn } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      await queryClient.invalidateQueries();
      toast.success(label(ck('saved')));
      onClose();
    } catch (e) {
      if (e instanceof ApiFailure && e.code === 'number_taken') {
        eventId.current = crypto.randomUUID();
        setProblem('numberTaken');
      } else if (e instanceof ApiFailure && e.code === 'invalid_event') {
        eventId.current = crypto.randomUUID();
        setProblem('invalidRange');
      } else {
        const r = refusalOf(e);
        if (r === 'not_found' || r === 'forbidden' || r === 'invalid_input') eventId.current = crypto.randomUUID();
        setRefusal(r);
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const field = (key: string, control: ReactNode) => (
    <div className="o-field o-money__row">
      <label className="o-field__label" htmlFor={`${ids}-${key}`}>
        {label(ck(key))}
      </label>
      {control}
    </div>
  );
  const noBank = accounts.length === 0;
  const canOpenAccounts = grants(granted, ['cash.manage']);
  const numbersInvalid = (problem !== null && problem !== 'noAccount' && problem !== 'numberTaken') || undefined;

  return (
    <Dialog
      title={label(ck('newTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(ck('save')), primary: true, disabled: busy || noBank, onClick: () => void submit() },
        { label: label(mk('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        {noBank && (
          <p className="o-money__refusal" role="status" data-testid="carnets-no-bank">
            {label(ck('noBank'))}
            {canOpenAccounts && (
              <Link to="/a/comptabilite/comptes-bancaires" onClick={onClose} style={{ marginInlineStart: '0.3em' }}>
                {label(ck('goBank'))}
              </Link>
            )}
          </p>
        )}
        {field(
          'kind',
          <select id={`${ids}-kind`} className="o-field__input" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            <option value="cheque">{label(ck('kindCheque'))}</option>
            <option value="lcn">{label(ck('kindLcn'))}</option>
          </select>,
        )}
        {field(
          'account',
          <select
            id={`${ids}-account`}
            className="o-field__input"
            aria-invalid={problem === 'noAccount' || undefined}
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
          >
            <option value="">{label(ck('chooseAccount'))}</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountText(a)}
              </option>
            ))}
          </select>,
        )}
        {field('series', <input id={`${ids}-series`} className="o-field__input" value={series} maxLength={40} onChange={(e) => setSeries(e.target.value)} />)}
        {field(
          'firstLeaf',
          <input id={`${ids}-firstLeaf`} className="o-field__input" dir="ltr" inputMode="numeric" value={first} aria-invalid={numbersInvalid} onChange={(e) => setFirst(e.target.value)} />,
        )}
        {field(
          'lastLeaf',
          <input id={`${ids}-lastLeaf`} className="o-field__input" dir="ltr" inputMode="numeric" value={last} aria-invalid={numbersInvalid} onChange={(e) => setLast(e.target.value)} />,
        )}
        {field('receivedOn', <DateInput id={`${ids}-receivedOn`} value={receivedOn || null} onChange={(v) => setReceivedOn(v ?? '')} formatHint />)}
        {field('note', <input id={`${ids}-note`} className="o-field__input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />)}
        <p className="o-dialog__text">{label(ck(kind === 'cheque' ? 'hintCheque' : 'hintLcn'))}</p>
        {problem && (
          <p className="o-money__refusal" role="alert">
            {label(ck(`problem.${problem}`))}
          </p>
        )}
        <RefusalLine refusal={refusal} />
      </div>
    </Dialog>
  );
}

/** The stubs of one book: a label per leaf number. Printed by the browser; only the sheet is drawn on paper. */
export function StubsDialog({ book, accountName, onClose }: { book: Book; accountName: string; onClose: () => void }) {
  const label = useLabel();
  const q = useOp(instrumentBooksGet, { id: book.id });
  const numbers = q.data ? leafNumbers(q.data) : [];
  return (
    <Dialog
      title={label(ck('stubsTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(ck('print')), primary: true, disabled: !numbers.length, onClick: () => window.print() },
        { label: label(ck('close')), onClick: onClose },
      ]}
    >
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="o-carnets-sheet">
          {numbers.map((n) => (
            <div key={n} className="o-carnets-stub">
              <strong dir="ltr">
                {book.series ? `${book.series} ` : ''}
                {n}
              </strong>
              <span>{label(ck(book.kind === 'cheque' ? 'kindCheque' : 'kindLcn'))}</span>
              <span>{accountName}</span>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}

const STATUS_KEY: Record<Status, string> = { active: 'statusActive', finished: 'statusFinished', closed: 'statusClosed' };

export function Carnets() {
  const action = useAction();
  const label = useLabel();
  const client = useApiClient();
  const granted = usePermissions();
  const canIssue = grants(granted, ['cheques.issue']);
  const books = useOp(instrumentBooksList, {});
  // active bank account labels (id, label, bankName) are readable with supplier_payments.view, same as the list
  const accountsQ = useOp(instrumentBookAccounts, {}, { retry: false });
  const accounts = accountsQ.data ?? [];
  const [filters, setFilters] = useState<BookFilters>(NO_FILTERS);
  const [modal, setModal] = useState<{ kind: 'new' } | { kind: 'stubs'; book: Book } | null>(null);
  // « Ajouter un chéquier » from the cheque window arrives with ?new=1.
  const [params, setParams] = useSearchParams();
  const asked = canIssue && params.get('new') === '1';
  const closeNew = () => {
    setModal(null);
    if (asked) setParams((p) => (p.delete('new'), p), { replace: true });
  };

  // the list carries no count: each book's own leaves say how many are free
  const details = useQueries({
    queries: (books.data ?? []).map((b) => ({
      queryKey: opKey(instrumentBooksGet, { id: b.id }),
      queryFn: () => client.callOp(instrumentBooksGet, { id: b.id }),
    })),
  });
  const stamp = details.map((d) => d.dataUpdatedAt).join(',');
  const leftOf = useMemo(() => {
    const m = new Map<string, number>();
    (books.data ?? []).forEach((b, i) => {
      const d = details[i]?.data;
      if (d) m.set(b.id, leavesLeft(d));
    });
    return m;
    // details changes identity on every render; its timestamps say when it really changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [books.data, stamp]);

  const accountName = (id: string) => {
    const a = accounts.find((x) => x.id === id);
    return a ? accountText(a) : '—';
  };
  const rows = filterBooks(books.data ?? [], filters);
  const set = (patch: Partial<BookFilters>) => setFilters((f) => ({ ...f, ...patch }));

  return (
    <div className="o-pf-view" data-bureau="journal">
      <ControlPanel
        start={<Breadcrumbs crumbs={action.crumbs} />}
        create={canIssue && (
              <button type="button" className="o-btn o-btn--primary" onClick={() => setModal({ kind: 'new' })}>
                <NewLabel>{label(ck('new'))}</NewLabel>
              </button>
        )}
      />
      <div className="o-content o-pf-content">
        {books.data && books.data.length > 0 && <div className="o-pf-bar o-carnets-bar">
          <div className="o-field">
            <label className="o-field__label" htmlFor="carnets-f-kind">
              {label(ck('kind'))}
            </label>
            <select id="carnets-f-kind" className="o-field__input" value={filters.kind} onChange={(e) => set({ kind: e.target.value as BookFilters['kind'] })}>
              <option value="">{label(ck('all'))}</option>
              <option value="cheque">{label(ck('kindCheque'))}</option>
              <option value="lcn">{label(ck('kindLcn'))}</option>
            </select>
          </div>
          <div className="o-field">
            <label className="o-field__label" htmlFor="carnets-f-account">
              {label(ck('account'))}
            </label>
            <select id="carnets-f-account" className="o-field__input" value={filters.accountId} onChange={(e) => set({ accountId: e.target.value })}>
              <option value="">{label(ck('all'))}</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountText(a)}
                </option>
              ))}
            </select>
          </div>
          <div className="o-field">
            <label className="o-field__label" htmlFor="carnets-f-status">
              {label(ck('status'))}
            </label>
            <select id="carnets-f-status" className="o-field__input" value={filters.status} onChange={(e) => set({ status: e.target.value as BookFilters['status'] })}>
              <option value="">{label(ck('all'))}</option>
              <option value="active">{label(ck('statusActive'))}</option>
              <option value="finished">{label(ck('statusFinished'))}</option>
              <option value="closed">{label(ck('statusClosed'))}</option>
            </select>
          </div>
          <div className="o-field">
            <label className="o-field__label" htmlFor="carnets-f-number">
              {label(ck('searchNumber'))}
            </label>
            <input id="carnets-f-number" className="o-field__input" dir="ltr" inputMode="numeric" value={filters.number} onChange={(e) => set({ number: e.target.value })} />
          </div>
        </div>}
        {books.isPending ? (
          <Loading rows={3} />
        ) : books.error ? (
          <ErrorState error={books.error} onRetry={() => void books.refetch()} />
        ) : !books.data.length ? (
          <Empty help={label(ck('empty'))} action={canIssue ? { label: label(ck('new')), onClick: () => setModal({ kind: 'new' }) } : undefined} />
        ) : !rows.length ? (
          <Empty help={label(ck('noMatch'))} />
        ) : (
          <div className="o-pf-scroll">
            <table className="o-list o-pf-table o-carnets-table">
              <thead>
                <tr>
                  <th>{label(ck('kind'))}</th>
                  <th>{label(ck('account'))}</th>
                  <th>{label(ck('series'))}</th>
                  <th>{label(ck('firstLeaf'))}</th>
                  <th>{label(ck('lastLeaf'))}</th>
                  <th>{label(ck('leavesLeft'))}</th>
                  <th>{label(ck('status'))}</th>
                  <th>{label(ck('receivedOn'))}</th>
                  <th className="o-carnets-actions-head">{label(ck('actions'))}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((b) => (
                  <tr key={b.id}>
                    <td data-label={label(ck('kind'))}>{label(ck(b.kind === 'cheque' ? 'kindCheque' : 'kindLcn'))}</td>
                    <td className="o-carnets-account" data-label={label(ck('account'))}>
                      {accountName(b.bankAccountId)}
                    </td>
                    <td data-label={label(ck('series'))}>
                      <bdi dir="ltr">{b.series || '—'}</bdi>
                    </td>
                    <td data-label={label(ck('firstLeaf'))}>
                      <bdi dir="ltr">{b.firstNumber}</bdi>
                    </td>
                    <td data-label={label(ck('lastLeaf'))}>
                      <bdi dir="ltr">{b.lastNumber}</bdi>
                    </td>
                    <td data-label={label(ck('leavesLeft'))}>
                      <bdi dir="ltr">{leftOf.has(b.id) ? String(leftOf.get(b.id)) : '…'}</bdi>
                    </td>
                    <td data-label={label(ck('status'))}>{label(ck(STATUS_KEY[b.status]))}</td>
                    <td data-label={label(ck('receivedOn'))}>{formatDateValue(b.receivedOn)}</td>
                    <td className="o-carnets-actions" data-label={label(ck('actions'))}>
                      <button type="button" className="o-btn o-btn--secondary o-carnets-stubs-btn" onClick={() => setModal({ kind: 'stubs', book: b })}>
                        {label(ck('stubs'))}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {(modal?.kind === 'new' || asked) && <NewBookDialog accounts={accounts} onClose={closeNew} />}
      {modal?.kind === 'stubs' && <StubsDialog book={modal.book} accountName={accountName(modal.book.bankAccountId)} onClose={() => setModal(null)} />}
    </div>
  );
}
