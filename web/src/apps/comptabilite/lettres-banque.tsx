// Comptabilité › Fournisseurs › Lettres à la banque (1483): « Ordre de virement » (OV-YYYY-NNNN, from supplier payments
// of type virement debited from ONE bank account) and « Demande de chéquier / carnet d'effets » (DC-YYYY-NNNN, from a
// cheque / LCN book, suggested when 5 leaves or fewer remain). A letter is a PDF in French that the person prints and signs;
// it moves no money and changes no payment status. The number is given at the first print; a reprint keeps it and
// asks a reason. Figures, totals and words are the server's. No PIN. Screens in French and Arabic (RTL).
import {
  BankLetterRows, BookOverviews, SupplierRibBody, TransferCandidates, TransferPreview, z, BankLetterRow,
} from '@erp/contract';
// (z comes from the contract package: one zod for the whole repo)
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { withStepUp } from '../../auth/step-up';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { InfoHint } from '../../views/info/InfoHint';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { formatDateValue } from '../../views/list/widgets';
import type { LabelKey } from '../registry';
import '../../views/list/list.css';
import './portfolio.css';

const k = (s: string) => `compta:bankLetters.${s}` as LabelKey;
const PREFIX = '/v1/bank-letters/';
type Letter = z.infer<typeof BankLetterRow>;
/** Dynamic keys (a failure code picks its sentence): the typed key list cannot see them. */
const tr = i18n.t.bind(i18n) as (key: string, options: Record<string, unknown>) => string;
const LOW_LEAVES = 5;
/** The server sends a payment's number as "2026-0003": shown as the payments list and the payment do ("2026/0003"). */
const shownNumber = (n: string) => n.replace(/^(\d{4})-/, '$1/');
const dash = (...parts: string[]) => parts.join(' — ');
const colon = (a: string, b: string) => [a, b].join(' : ');

/** Failure -> the sentence of its code (with the detail: supplier, account or number), never a server sentence. */
function useFailureText() {
  return (e: unknown): string => {
    const code = e instanceof ApiFailure ? e.code : 'other';
    const detail = e instanceof ApiFailure ? (e.detail ?? '') : '';
    const known = i18n.exists(`bankLetters.err.${code}`, { ns: 'compta' });
    return tr(`bankLetters.err.${known ? code : 'other'}`, { ns: 'compta', detail });
  };
}

function useLetterApi() {
  const client = useApiClient();
  const { transport } = useSession();
  return {
    call: <S extends z.ZodType>(path: string, body: unknown, answer: S) => client.route(() => transport.post(PREFIX + path, body), answer),
    pdf: (path: string, body: unknown) => client.route(() => transport.post(PREFIX + path, body), z.instanceof(Blob)),
  };
}

/** After a letter is made: the PDF to open (a link, never a pop-up) and the number to read in the list. */
function Done({ url, onClose }: { url: string; onClose: () => void }) {
  const label = useLabel();
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <Dialog title={label(k('done.title'))} onClose={onClose} buttons={[{ label: label(k('close')), primary: true, onClick: onClose }]}>
      <p role="status">{label(k('done.text'))}</p>
      <p>
        <a href={url} target="_blank" rel="noreferrer">{label(k('done.open'))}</a>
      </p>
    </Dialog>
  );
}

// ---- transfer order -------------------------------------------------------------------------------------------

function RibEditor({ supplierId, current, onSaved }: { supplierId: string; current: string | null; onSaved: () => void }) {
  const label = useLabel();
  const api = useLetterApi();
  const failure = useFailureText();
  const session = useSession();
  const [rib, setRib] = useState(current ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const body = SupplierRibBody.safeParse({ supplierId, rib });
      if (!body.success) throw new ApiFailure(400, 'invalid_input');
      await withStepUp(session, () => api.call('supplier-rib', { supplierId, rib }, z.strictObject({ ok: z.literal(true) })));
      onSaved();
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="o-pf-rib">
      <input className="o-field__input" dir="ltr" inputMode="numeric" aria-label={label(k('ribField'))} value={rib} maxLength={40} onChange={(e) => setRib(e.target.value)} />
      <button type="button" className="o-btn" disabled={busy || rib.trim() === ''} onClick={() => void save()}>{label(k('ribSave'))}</button>
      {error && <span role="alert" className="o-field__error">{error}</span>}
    </span>
  );
}

function OrderDialog({ paymentIds, onClose }: { paymentIds: string[]; onClose: () => void }) {
  const label = useLabel();
  const api = useLetterApi();
  const failure = useFailureText();
  const queryClient = useQueryClient();
  const preview = useQuery({
    queryKey: ['bank-letters', 'preview', paymentIds],
    retry: false,
    queryFn: () => api.call('transfer-order/preview', { paymentIds }, TransferPreview),
  });
  const [city, setCity] = useState<string | null>(null);
  const [agency, setAgency] = useState('');
  const [eventId] = useState(() => crypto.randomUUID()); // one per form, not per click: a double click is a replay, not a second letter
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pdf, setPdf] = useState<string | null>(null);
  const place = city ?? preview.data?.defaultCity ?? '';
  const ready = !!preview.data && preview.data.lines.every((l) => l.ribOk) && place.trim() !== '' && !busy;
  async function make() {
    setBusy(true);
    setError(null);
    try {
      const blob = await api.pdf('transfer-order', {
        clientEventId: eventId, paymentIds, city: place.trim(), ...(agency.trim() ? { agency: agency.trim() } : {}),
      });
      await queryClient.invalidateQueries({ queryKey: ['bank-letters'] });
      setPdf(URL.createObjectURL(blob));
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }
  if (pdf) return <Done url={pdf} onClose={onClose} />;
  return (
    <Dialog
      title={label(k('order.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('order.make')), primary: true, disabled: !ready, onClick: () => void make() },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      {preview.isPending ? <Loading rows={3} /> : preview.isError ? <p role="alert">{failure(preview.error)}</p> : (
        <div className="o-money">
          <p>{colon(label(k('order.debit')), dash(preview.data.debit.label, preview.data.debit.bankName, `…${preview.data.debit.ribLast4}`))}</p>
          <div className="o-pf-scroll">
            <table className="o-list o-pf-table o-pf-table--fit">
              <thead><tr>
                <th>{label(k('col.beneficiary'))}</th><th>{label(k('col.rib'))}</th><th>{label(k('col.reference'))}</th><th data-num>{label(k('col.amount'))}</th>
              </tr></thead>
              <tbody>
                {preview.data.lines.map((l) => (
                  <tr key={l.paymentId} data-testid={`order-line-${l.paymentId}`}>
                    <td>{l.beneficiary}</td>
                    <td dir="ltr">
                      {l.ribOk ? l.rib : (
                        <>
                          <span role="alert">{label(k(l.ribLast4 ? 'ribInvalid' : 'ribMissing'))}</span>
                          <RibEditor supplierId={l.supplierId} current={null} onSaved={() => void preview.refetch()} />
                        </>
                      )}
                    </td>
                    <td>{l.reference}</td>
                    <td data-num><Money centimes={l.amountCentimes} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p><strong>{colon(label(k('order.total')), '')}<Money centimes={preview.data.totalCentimes} /></strong></p>
          <p>{preview.data.totalWordsFr}</p>
          <label className="o-field o-money__row">{label(k('city'))}
            <input className="o-field__input" value={place} maxLength={120} onChange={(e) => setCity(e.target.value)} />
          </label>
          <label className="o-field o-money__row">{label(k('agency'))}
            <input className="o-field__input" value={agency} maxLength={160} onChange={(e) => setAgency(e.target.value)} />
          </label>
          <p role="note">{label(k('order.note'))}</p>
          {error && <p role="alert" className="o-field__error">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}

// ---- reprint --------------------------------------------------------------------------------------------------

function ReprintDialog({ letter, onClose }: { letter: Letter; onClose: () => void }) {
  const label = useLabel();
  const api = useLetterApi();
  const failure = useFailureText();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pdf, setPdf] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      const blob = await api.pdf(`${letter.id}/reprint`, { reason: reason.trim() });
      await queryClient.invalidateQueries({ queryKey: ['bank-letters'] });
      setPdf(URL.createObjectURL(blob));
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }
  if (pdf) return <Done url={pdf} onClose={onClose} />;
  return (
    <Dialog
      title={`${label(k('reprint.title'))} ${letter.displayNumber}`}
      onClose={onClose}
      buttons={[
        { label: label(k('reprint.go')), primary: true, disabled: busy || reason.trim().length < 3, onClick: () => void go() },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <p>{label(k('reprint.sameNumber'))}</p>
      <label className="o-field o-money__row">{label(k('reprint.reason'))}
        <input className="o-field__input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      </label>
      {error && <p role="alert" className="o-field__error">{error}</p>}
    </Dialog>
  );
}

// ---- book request ---------------------------------------------------------------------------------------------

function BookDialog({ book, onClose }: { book: z.infer<typeof BookOverviews>[number]; onClose: () => void }) {
  const label = useLabel();
  const api = useLetterApi();
  const failure = useFailureText();
  const queryClient = useQueryClient();
  const defaults = useQuery({
    queryKey: ['bank-letters', 'book-preview', book.id],
    retry: false,
    queryFn: () => api.call('book-request/preview', { bookId: book.id }, z.looseObject({ defaultCity: z.string().nullable() })),
  });
  const [city, setCity] = useState<string | null>(null);
  const [agency, setAgency] = useState('');
  const [eventId] = useState(() => crypto.randomUUID()); // one per form, not per click: a double click is a replay, not a second letter
  const [quantity, setQuantity] = useState('25');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pdf, setPdf] = useState<string | null>(null);
  const place = city ?? defaults.data?.defaultCity ?? '';
  const qty = Number(quantity);
  const ready = Number.isInteger(qty) && qty >= 1 && qty <= 1000 && place.trim() !== '' && !busy;
  async function make() {
    setBusy(true);
    setError(null);
    try {
      const blob = await api.pdf('book-request', {
        clientEventId: eventId, bookId: book.id, quantity: qty, city: place.trim(), ...(agency.trim() ? { agency: agency.trim() } : {}),
      });
      await queryClient.invalidateQueries({ queryKey: ['bank-letters'] });
      setPdf(URL.createObjectURL(blob));
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }
  if (pdf) return <Done url={pdf} onClose={onClose} />;
  return (
    <Dialog
      title={label(k(book.kind === 'cheque' ? 'book.titleCheque' : 'book.titleLcn'))}
      onClose={onClose}
      buttons={[
        { label: label(k('book.make')), primary: true, disabled: !ready, onClick: () => void make() },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p>{dash(book.accountLabel, book.bankName)}</p>
        <label className="o-field o-money__row">{label(k('book.quantity'))}
          <input className="o-field__input" dir="ltr" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        </label>
        <label className="o-field o-money__row">{label(k('city'))}
          <input className="o-field__input" value={place} maxLength={120} onChange={(e) => setCity(e.target.value)} />
        </label>
        <label className="o-field o-money__row">{label(k('agency'))}
          <input className="o-field__input" value={agency} maxLength={160} onChange={(e) => setAgency(e.target.value)} />
        </label>
        {error && <p role="alert" className="o-field__error">{error}</p>}
      </div>
    </Dialog>
  );
}

// ---- the page -------------------------------------------------------------------------------------------------

function LettersTable({ kind, canReprint, onReprint }: { kind: 'transfer_order' | 'book_request'; canReprint: boolean; onReprint: (l: Letter) => void }) {
  const label = useLabel();
  const api = useLetterApi();
  const q = useQuery({ queryKey: ['bank-letters', 'list', kind], retry: false, queryFn: () => api.call('list', { kind }, BankLetterRows) });
  if (q.isPending) return <Loading rows={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return <Empty help={label(k('emptyLetters'))} />;
  return (
    <div className="o-pf-scroll">
      <table className="o-list o-pf-table o-pf-table--fit">
        <thead><tr>
          <th>{label(k('col.number'))}</th><th>{label(k('col.date'))}</th><th>{label(k('col.bank'))}</th>
          <th data-num>{label(k(kind === 'transfer_order' ? 'col.lines' : 'col.quantity'))}</th>
          {kind === 'transfer_order' && <th data-num>{label(k('col.amount'))}</th>}
          <th data-num>{label(k('col.prints'))}</th><th>{label(k('col.actions'))}</th>
        </tr></thead>
        <tbody>
          {q.data.map((l) => (
            <tr key={l.id} data-testid={`letter-${l.id}`}>
              <td dir="ltr">{l.displayNumber}</td>
              <td dir="ltr">{formatDateValue(l.letterDate)}</td>
              <td>{dash(l.accountLabel, l.bankName)}</td>
              <td data-num>{kind === 'transfer_order' ? l.lineCount : l.quantity}</td>
              {kind === 'transfer_order' && <td data-num><Money centimes={l.totalCentimes ?? 0} /></td>}
              <td data-num>{l.printCount}</td>
              <td>{canReprint && <button type="button" className="o-btn" onClick={() => onReprint(l)}>{label(k('reprint.button'))}</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LettresBanque() {
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const api = useLetterApi();
  const failure = useFailureText();
  const canOrder = granted.has('supplier_payments.record');
  const canBooks = granted.has('cheques.issue');
  const candidates = useQuery({ queryKey: ['bank-letters', 'candidates'], retry: false, queryFn: () => api.call('transfer-candidates', {}, TransferCandidates) });
  const books = useQuery({ queryKey: ['bank-letters', 'books'], retry: false, enabled: canBooks, queryFn: () => api.call('books', {}, BookOverviews) });
  const [selected, setSelected] = useState<string[]>([]);
  const [ordering, setOrdering] = useState(false);
  const [reprint, setReprint] = useState<Letter | null>(null);
  const [book, setBook] = useState<z.infer<typeof BookOverviews>[number] | null>(null);

  const chosen = useMemo(() => (candidates.data ?? []).filter((c) => selected.includes(c.paymentId)), [candidates.data, selected]);
  const accounts = new Set(chosen.map((c) => c.bankAccountId));
  const mixed = accounts.size > 1;
  const suggested = (books.data ?? []).filter((b) => b.suggest);
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="o-pf-view" data-bureau="journal">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-pf-content">
        <h2>{label(k('orders.title'))} <InfoHint label={label(k('orders.title'))}>{label(k('note'))}</InfoHint></h2>
        {candidates.isPending ? <Loading rows={3} /> : candidates.isError ? <p role="alert">{failure(candidates.error)}</p> : candidates.data.length === 0 ? <Empty help={label(k('orders.empty'))} /> : (
          <div className="o-pf-scroll">
            <table data-mobile-rows="bank" className="o-list o-pf-table o-pf-table--fit">
              <thead><tr>
                <td />
                <th>{label(k('col.payment'))}</th><th>{label(k('col.date'))}</th><th>{label(k('col.supplier'))}</th><th>{label(k('col.account'))}</th>
                <th data-num>{label(k('col.amount'))}</th><th>{label(k('col.rib'))}</th><th>{label(k('col.order'))}</th>
              </tr></thead>
              <tbody>
                {candidates.data.map((c) => (
                  <tr key={c.paymentId} data-testid={`candidate-${c.paymentId}`}>
                    <td data-rank="0">
                      {canOrder && (
                        <input type="checkbox" aria-label={`${label(k('select'))} ${shownNumber(c.number)}`} disabled={c.letterNumber !== null}
                          checked={selected.includes(c.paymentId)} onChange={() => toggle(c.paymentId)} />
                      )}
                    </td>
                    <td data-rank="3" data-caption={label(k('col.payment'))} dir="ltr">{shownNumber(c.number)}</td>
                    <td data-rank="4" data-caption={label(k('col.date'))} dir="ltr">{formatDateValue(c.paidOn)}</td>
                    <td data-rank="1" data-caption={label(k('col.supplier'))}>{c.supplierName}</td>
                    <td data-rank="5" data-caption={label(k('col.account'))}>{c.bankAccountLabel ?? '—'}</td>
                    <td data-rank="2" data-caption={label(k('col.amount'))} data-num><Money centimes={c.amountCentimes} /></td>
                    <td data-rank="6" data-caption={label(k('col.rib'))}>{label(k(c.ribOk ? 'ribOk' : 'ribMissing'))}</td>
                    <td data-rank="7" data-caption={label(k('col.order'))} dir="ltr">{c.letterNumber ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {mixed && <p role="alert" className="o-field__error">{label(k('err.mixed_debit_accounts'))}</p>}
        {canOrder && (
          <p>
            <button type="button" className="o-btn o-btn--primary" disabled={chosen.length === 0 || mixed} onClick={() => setOrdering(true)}>
              {label(k('orders.make'))}
            </button>
          </p>
        )}
        <LettersTable kind="transfer_order" canReprint={canOrder} onReprint={setReprint} />

        {canBooks && (
          <>
            <h2>{label(k('books.title'))}</h2>
            {suggested.length > 0 && (
              <p role="status" data-testid="book-suggestion">
                {i18n.t('bankLetters.books.suggest', { ns: 'compta', limit: LOW_LEAVES, name: suggested.map((b) => `${b.accountLabel} ${b.firstNumber}-${b.lastNumber}`).join(', ') })}
              </p>
            )}
            {books.isPending ? <Loading rows={2} /> : books.isError ? <p role="alert">{failure(books.error)}</p> : books.data.length === 0 ? <Empty help={label(k('books.empty'))} /> : (
              <div className="o-pf-scroll">
                <table className="o-list o-pf-table o-pf-table--fit">
                  <thead><tr>
                    <th>{label(k('col.type'))}</th><th>{label(k('col.book'))}</th><th>{label(k('col.account'))}</th>
                    <th data-num>{label(k('col.free'))}</th><th>{label(k('col.actions'))}</th>
                  </tr></thead>
                  <tbody>
                    {books.data.map((b) => (
                      <tr key={b.id} data-testid={`book-${b.id}`}>
                        <td>{label(k(b.kind === 'cheque' ? 'kind.cheque' : 'kind.lcn'))}</td>
                        <td dir="ltr">{[b.series, b.firstNumber, b.lastNumber].filter(Boolean).join(' · ')}</td>
                        <td>{dash(b.accountLabel, b.bankName)}</td>
                        <td data-num>{b.freeLeaves}{b.suggest ? ` — ${label(k('books.low'))}` : ''}</td>
                        <td><button type="button" className="o-btn" onClick={() => setBook(b)}>{label(k('books.request'))}</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <LettersTable kind="book_request" canReprint onReprint={setReprint} />
          </>
        )}
      </div>
      {ordering && <OrderDialog paymentIds={selected} onClose={() => { setOrdering(false); setSelected([]); }} />}
      {reprint && <ReprintDialog letter={reprint} onClose={() => setReprint(null)} />}
      {book && <BookDialog book={book} onClose={() => setBook(null)} />}
    </div>
  );
}
