// Comptabilité › Journaux › Pièces comptables (ledger.entries, ledger.entry_get; ledger.view). A list by journal and dates
// (50 more on "Charger plus", by cursor), a read screen with the lines and a link to the source document, "Nouvelle
// pièce" (ledger.post_manual, PIN) and "Extourner" on a manual entry. The manual form refuses to send unless debit =
// credit (the typed amounts are summed, nothing else is), asks the customer / supplier on a partner account, and refuses
// partner lines in journal AN (old partner balances go in OD dated on the books start, against 8900).
import { ledgerAccounts, ledgerEntries, ledgerEntryGet, ledgerPostManual, ledgerReverse, ledgerSettings, type OpOutput } from '@erp/contract';
import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { parseMoney } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { ErrorState, Loading } from '../../views/states/states';
import { useOpenable } from '../links';
import { PartnerPicker, type Partner } from '../partner-pick';
import { cat, fiscalYearStart, LedgerPage, Field, RefusalBox, lk, useLedgerWrite } from './ledger.shared';
import { todayIso } from './money';
import './ledger.css';
import '../../views/form/form.css';
import '../../views/list/list.css';
import './portfolio.css';

type Entry = OpOutput<typeof ledgerEntries>[number];
type Account = OpOutput<typeof ledgerAccounts>[number];
const JOURNALS = ['VT', 'AC', 'BQ', 'CS', 'ST', 'OD', 'AN'] as const;
type Journal = (typeof JOURNALS)[number];
const MANUAL_JOURNALS = ['OD', 'BQ', 'AN'] as const;
const PAGE = 50;

/** Where a source document opens (null = no screen for it, e.g. a stock movement or a manual entry). */
export function sourcePath(type: string | null, id: string | null): string | null {
  if (!type || !id) return null;
  const action = type === 'invoice' ? 'factures' : type === 'supplier_invoice' ? 'factures-fournisseurs' : type === 'payment' ? 'paiements' : null;
  return action ? `/a/comptabilite/${action}/${encodeURIComponent(id)}` : null;
}

// ---- the manual entry form (pure part) -------------------------------------------------------------------

export interface DraftLine {
  key: number;
  account: string;
  debit: string;
  credit: string;
  label: string;
  partnerText: string;
  partner: Partner | null;
}
export type EntryProblem = 'tooFew' | 'accountUnknown' | 'accountGroup' | 'bothSides' | 'noAmount' | 'badAmount' | 'partnerMissing' | 'anPartner' | 'unbalanced';
export interface EntryCheck {
  problem: EntryProblem | null;
  /** The line the problem is on (1-based), when it is on one. */
  line: number | null;
  /** The typed debit and credit totals (centimes): what the person typed, shown beside the balance. */
  debit: number;
  credit: number;
}

export const emptyLine = (key: number): DraftLine => ({ key, account: '', debit: '', credit: '', label: '', partnerText: '', partner: null });
const isBlank = (l: DraftLine) => !l.account.trim() && !l.debit.trim() && !l.credit.trim();

/** Checks the typed entry before anything is sent: lines, accounts, partners, journal AN, debit = credit. */
export function checkEntry(lines: DraftLine[], accounts: ReadonlyMap<string, Account>, journal: Journal): EntryCheck {
  const used = lines.filter((l) => !isBlank(l));
  let debit = 0;
  let credit = 0;
  for (const [i, l] of used.entries()) {
    const at = i + 1;
    const fail = (problem: EntryProblem): EntryCheck => ({ problem, line: at, debit, credit });
    const a = accounts.get(l.account.trim());
    if (!a || !a.active) return fail('accountUnknown');
    if (a.isGroup) return fail('accountGroup');
    const d = l.debit.trim() ? parseMoney(l.debit) : 0;
    const c = l.credit.trim() ? parseMoney(l.credit) : 0;
    if (d === null || c === null || d < 0 || c < 0) return fail('badAmount');
    if (d > 0 && c > 0) return fail('bothSides');
    if (d === 0 && c === 0) return fail('noAmount');
    if (a.partnerKind) {
      if (journal === 'AN') return fail('anPartner');
      if (!l.partner) return fail('partnerMissing');
    }
    debit += d;
    credit += c;
  }
  if (used.length < 2) return { problem: 'tooFew', line: null, debit, credit };
  if (debit !== credit) return { problem: 'unbalanced', line: null, debit, credit };
  return { problem: null, line: null, debit, credit };
}

/** The ledger.post_manual lines of a checked entry. */
export function manualLines(lines: DraftLine[], accounts: ReadonlyMap<string, Account>) {
  return lines
    .filter((l) => !isBlank(l))
    .map((l) => {
      const a = accounts.get(l.account.trim())!;
      const d = l.debit.trim() ? (parseMoney(l.debit) ?? 0) : 0;
      const c = l.credit.trim() ? (parseMoney(l.credit) ?? 0) : 0;
      return {
        accountId: a.id,
        ...(d > 0 ? { debit: d } : { credit: c }),
        ...(l.label.trim() ? { label: l.label.trim() } : {}),
        ...(a.partnerKind === 'customer' && l.partner ? { customerId: l.partner.id } : {}),
        ...(a.partnerKind === 'supplier' && l.partner ? { supplierId: l.partner.id } : {}),
      };
    });
}

function NewEntryDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useLedgerWrite();
  const ids = useId();
  const accountsQ = useOp(ledgerAccounts, {});
  const settingsQ = useOp(ledgerSettings, {});
  const byCode = useMemo(() => new Map((accountsQ.data ?? []).map((a) => [a.code, a])), [accountsQ.data]);
  const [journal, setJournal] = useState<(typeof MANUAL_JOURNALS)[number]>('OD');
  const [date, setDate] = useState<string | null>(todayIso());
  const [text, setText] = useState('');
  const [ref, setRef] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([emptyLine(1), emptyLine(2)]);
  const [shownProblem, setShownProblem] = useState<EntryCheck | null>(null);
  const patch = (key: number, p: Partial<DraftLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const live = useMemo(() => checkEntry(lines, byCode, journal), [lines, byCode, journal]);

  function submit() {
    const c = checkEntry(lines, byCode, journal);
    if (c.problem || !date || !text.trim()) {
      setShownProblem(c.problem ? c : { ...c, problem: null });
      return;
    }
    setShownProblem(null);
    void w.run(
      (clientEventId) => client.callOp(ledgerPostManual, { clientEventId, journal, date, label: text.trim(), ref: ref.trim() || null, lines: manualLines(lines, byCode) }),
      onClose,
    );
  }
  const problem = shownProblem?.problem ?? null;
  return (
    <Dialog
      title={label(lk('entries.newTitle'))}
      onClose={w.busy ? () => undefined : onClose}
      buttons={[
        { label: label(w.retryable ? lk('retry') : lk('save')), primary: true, disabled: w.locked || accountsQ.isPending, onClick: submit },
        { label: label(lk('cancel')), disabled: w.busy, onClick: onClose },
      ]}
    >
      <div className="o-money o-lg-entry">
        {accountsQ.isError && <ErrorState error={accountsQ.error} onRetry={() => void accountsQ.refetch()} />}
        <div className="o-lg-entry__head">
          <Field id={`${ids}-j`} labelKey={lk('entries.journal')}>
            <select id={`${ids}-j`} className="o-field__input" value={journal} onChange={(e) => setJournal(e.target.value as (typeof MANUAL_JOURNALS)[number])}>
              {MANUAL_JOURNALS.map((j) => (
                <option key={j} value={j}>
                  {j}
                </option>
              ))}
            </select>
          </Field>
          <Field id={`${ids}-d`} labelKey={lk('entries.date')}>
            <DateInput id={`${ids}-d`} value={date} onChange={setDate} invalid={shownProblem !== null && !date} required />
          </Field>
          <Field id={`${ids}-l`} labelKey={lk('entries.label')}>
            <input id={`${ids}-l`} className="o-field__input" maxLength={200} aria-invalid={(shownProblem !== null && !text.trim()) || undefined} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          <Field id={`${ids}-r`} labelKey={lk('entries.ref')}>
            <input id={`${ids}-r`} className="o-field__input" maxLength={100} value={ref} onChange={(e) => setRef(e.target.value)} />
          </Field>
        </div>
        {journal === 'AN' && <p className="o-pf-note">{label(lk('entries.anHint'))}</p>}
        {journal === 'OD' && settingsQ.data?.booksStart && (
          <p className="o-pf-note">
            {cat(label(lk('entries.odHint')), ' (', formatDateValue(settingsQ.data.booksStart), ')')}
          </p>
        )}
        <datalist id={`${ids}-acc`}>
          {(accountsQ.data ?? [])
            .filter((a) => !a.isGroup && a.active)
            .map((a) => (
              <option key={a.id} value={a.code}>
                {a.name}
              </option>
            ))}
        </datalist>
        <table className="o-list o-lg-lines">
          <thead>
            <tr>
              <th>{label(lk('entries.account'))}</th>
              <th>{label(lk('entries.lineLabel'))}</th>
              <th data-num>{label(lk('entries.debit'))}</th>
              <th data-num>{label(lk('entries.credit'))}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const acc = byCode.get(l.account.trim());
              return (
                <tr key={l.key} aria-invalid={shownProblem?.line === i + 1 || undefined}>
                  <td>
                    <input
                      className="o-field__input"
                      list={`${ids}-acc`}
                      dir="ltr"
                      aria-label={`${label(lk('entries.account'))} ${i + 1}`}
                      value={l.account}
                      onChange={(e) => patch(l.key, { account: e.target.value.trim(), partner: null, partnerText: '' })}
                    />
                    {acc && <span className="o-lg-accname">{acc.name}</span>}
                    {acc?.partnerKind && journal !== 'AN' && (
                      <PartnerPicker
                        side={acc.partnerKind}
                        text={l.partner ? l.partner.name : l.partnerText}
                        onText={(v) => patch(l.key, { partnerText: v, partner: null })}
                        onPick={(p) => patch(l.key, { partner: p, partnerText: p.name })}
                        labels={{
                          field: label(lk(acc.partnerKind === 'customer' ? 'entries.customer' : 'entries.supplier')),
                          placeholder: label(lk('entries.partnerSearch')),
                          loading: label(lk('working')),
                          none: label(lk('entries.partnerNone')),
                          failed: label(lk('entries.partnerFailed')),
                        }}
                      />
                    )}
                  </td>
                  <td>
                    <input className="o-field__input" aria-label={`${label(lk('entries.lineLabel'))} ${i + 1}`} maxLength={200} value={l.label} onChange={(e) => patch(l.key, { label: e.target.value })} />
                  </td>
                  <td>
                    <input className="o-field__input" inputMode="decimal" dir="ltr" aria-label={`${label(lk('entries.debit'))} ${i + 1}`} value={l.debit} onChange={(e) => patch(l.key, { debit: e.target.value })} />
                  </td>
                  <td>
                    <input className="o-field__input" inputMode="decimal" dir="ltr" aria-label={`${label(lk('entries.credit'))} ${i + 1}`} value={l.credit} onChange={(e) => patch(l.key, { credit: e.target.value })} />
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>
                <button type="button" className="o-btn o-btn--secondary" disabled={lines.length >= 200} onClick={() => setLines((ls) => [...ls, emptyLine(Math.max(...ls.map((x) => x.key)) + 1)])}>
                  {label(lk('entries.addLine'))}
                </button>
              </td>
              <td data-num data-testid="total-debit">
                <Money centimes={live.debit} />
              </td>
              <td data-num data-testid="total-credit">
                <Money centimes={live.credit} />
              </td>
            </tr>
          </tfoot>
        </table>
        {live.debit !== live.credit && <p className="o-pf-note">{label(lk('entries.difference'))}</p>}
        {problem && (
          <p className="o-money__refusal" role="alert" data-problem={problem}>
            {shownProblem?.line ? `${label(lk('entries.line'))} ${shownProblem.line} : ` : ''}
            {label(lk(`entries.problem.${problem}`))}
          </p>
        )}
        {shownProblem && !problem && (
          <p className="o-money__refusal" role="alert">
            {label(lk('entries.problem.header'))}
          </p>
        )}
        {w.busy && <p role="status">{label(lk('working'))}</p>}
        <RefusalBox refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

function ReverseDialog({ entry, onClose, onDone }: { entry: { id: string; entryDate: string }; onClose: () => void; onDone: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useLedgerWrite();
  const ids = useId();
  const [date, setDate] = useState<string | null>(todayIso());
  const [reason, setReason] = useState('');
  const submit = () => {
    if (!date || !reason.trim()) return;
    void w.run((clientEventId) => client.callOp(ledgerReverse, { clientEventId, entryId: entry.id, date, reason: reason.trim() }), () => {
      onDone();
      onClose();
    });
  };
  return (
    <Dialog
      title={label(lk('entries.reverseTitle'))}
      onClose={w.busy ? () => undefined : onClose}
      centered
      buttons={[
        { label: label(w.retryable ? lk('retry') : lk('entries.reverse')), primary: true, disabled: w.locked || !date || !reason.trim(), onClick: submit },
        { label: label(lk('cancel')), disabled: w.busy, onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(lk('entries.reverseBody'))}</p>
        <Field id={`${ids}-d`} labelKey={lk('entries.date')}>
          <DateInput id={`${ids}-d`} value={date} onChange={setDate} invalid={false} required />
        </Field>
        <Field id={`${ids}-r`} labelKey={lk('entries.reason')}>
          <input id={`${ids}-r`} className="o-field__input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {w.busy && <p role="status">{label(lk('working'))}</p>}
        <RefusalBox refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

/** The read screen of one entry: header, lines, the link to its source document, "Extourner" on a manual entry. */
function EntryDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const label = useLabel();
  const granted = usePermissions();
  const openable = useOpenable();
  const q = useOp(ledgerEntryGet, { id });
  const [reversing, setReversing] = useState(false);
  const e = q.data;
  const source = e ? sourcePath(e.sourceType, e.sourceId) : null;
  const to = source ? openable(source) : null;
  const canReverse = !!e && e.origin === 'manual' && e.reversesId === null && granted.has('ledger.post_manual');
  return (
    <Dialog
      title={e ? `${e.journal}${e.number !== null ? ` ${e.number}` : ''}` : label(lk('entries.title'))}
      onClose={onClose}
      buttons={[...(canReverse ? [{ label: label(lk('entries.reverse')), primary: true, onClick: () => setReversing(true) }] : []), { label: label(lk('close')), onClick: onClose }]}
    >
      {q.isPending && <Loading rows={4} />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {e && (
        <div className="o-money">
          <dl className="o-lg-facts">
            <dt>{label(lk('entries.date'))}</dt>
            <dd>{formatDateValue(e.entryDate)}</dd>
            <dt>{label(lk('entries.docDate'))}</dt>
            <dd>{formatDateValue(e.docDate)}</dd>
            <dt>{label(lk('entries.origin'))}</dt>
            <dd>{label(lk(`entries.originName.${e.origin}`))}</dd>
            <dt>{label(lk('entries.label'))}</dt>
            <dd>{e.label}</dd>
          </dl>
          {e.crossedYear && <p className="o-pf-note">{label(lk('entries.crossedYear'))}</p>}
          {to ? (
            <p>
              <Link className="o-link" to={to}>
                {label(lk('entries.source'))}
              </Link>
            </p>
          ) : (
            e.sourceType && <p className="o-pf-note">{label(lk('entries.sourceNone'))}</p>
          )}
          <table className="o-list o-lg-lines" aria-label={label(lk('entries.lines'))}>
            <thead>
              <tr>
                <th>{label(lk('entries.account'))}</th>
                <th>{label(lk('entries.lineLabel'))}</th>
                <th data-num>{label(lk('entries.debit'))}</th>
                <th data-num>{label(lk('entries.credit'))}</th>
              </tr>
            </thead>
            <tbody>
              {e.lines.map((l) => (
                <tr key={l.lineNo}>
                  <td dir="ltr">
                    {l.accountCode} <span className="o-lg-accname">{l.accountName}</span>
                  </td>
                  <td>{l.label}</td>
                  <td data-num>{l.debitCentimes !== 0 && <Money centimes={l.debitCentimes} />}</td>
                  <td data-num>{l.creditCentimes !== 0 && <Money centimes={l.creditCentimes} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {reversing && e && <ReverseDialog entry={e} onClose={() => setReversing(false)} onDone={onClose} />}
    </Dialog>
  );
}

function Rows({ input, last, onMore, onOpen }: { input: { journal: Journal | null; from: string; to: string; after: string | null }; last: boolean; onMore: (cursor: string) => void; onOpen: (id: string) => void }) {
  const label = useLabel();
  const q = useOp(ledgerEntries, { ...input, limit: PAGE });
  if (q.isPending)
    return (
      <tr>
        <td colSpan={6}>
          <Loading rows={2} />
        </td>
      </tr>
    );
  if (q.isError)
    return (
      <tr>
        <td colSpan={6}>
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        </td>
      </tr>
    );
  return (
    <>
      {q.data.map((r: Entry) => (
        <tr key={r.id} className="o-lg-clickrow" onClick={() => onOpen(r.id)}>
          <td>{formatDateValue(r.entryDate)}</td>
          <td dir="ltr">
            <button type="button" className="o-link" onClick={() => onOpen(r.id)}>
              {r.journal}
              {r.number !== null ? ` ${r.number}` : ` · ${label(lk('entries.unnumbered'))}`}
            </button>
          </td>
          <td>{r.label}</td>
          <td>{label(lk(`entries.originName.${r.origin}`))}</td>
          <td data-num>
            <Money centimes={r.totalCentimes} />
          </td>
          <td>{r.reversesId && <span className="o-lg-tag">{label(lk('entries.reversal'))}</span>}</td>
        </tr>
      ))}
      {last && q.data.length === PAGE && (
        <tr>
          <td colSpan={6}>
            <button type="button" className="o-btn o-btn--secondary" onClick={() => onMore(q.data.at(-1)!.cursor)}>
              {label(lk('entries.more'))}
            </button>
          </td>
        </tr>
      )}
    </>
  );
}

export function Pieces() {
  const label = useLabel();
  const granted = usePermissions();
  const ids = useId();
  const settings = useOp(ledgerSettings, {});
  const today = todayIso();
  const [journal, setJournal] = useState<Journal | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [afters, setAfters] = useState<(string | null)[]>([null]);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const f = from ?? fiscalYearStart(today, settings.data?.fiscalStartMonth ?? 1);
  const t = to ?? today;
  const reset = () => setAfters([null]);
  return (
    <LedgerPage
      note={lk('entries.note')}
      buttons={
        granted.has('ledger.post_manual') && (
          <button type="button" className="o-btn o-btn--primary" onClick={() => setCreating(true)}>
            {label(lk('entries.new'))}
          </button>
        )
      }
    >
      <div className="o-pf-bar">
        <Field id={`${ids}-j`} labelKey={lk('entries.journal')}>
          <select
            id={`${ids}-j`}
            className="o-field__input"
            value={journal ?? ''}
            onChange={(e) => {
              setJournal(e.target.value === '' ? null : (e.target.value as Journal));
              reset();
            }}
          >
            <option value="">{label(lk('entries.allJournals'))}</option>
            {JOURNALS.map((j) => (
              <option key={j} value={j}>
                {j}
              </option>
            ))}
          </select>
        </Field>
        <Field id={`${ids}-f`} labelKey={lk('from')}>
          <DateInput
            id={`${ids}-f`}
            value={f}
            onChange={(v) => {
              setFrom(v);
              reset();
            }}
            invalid={false}
          />
        </Field>
        <Field id={`${ids}-t`} labelKey={lk('to')}>
          <DateInput
            id={`${ids}-t`}
            value={t}
            onChange={(v) => {
              setTo(v);
              reset();
            }}
            invalid={false}
          />
        </Field>
      </div>
      <div className="o-pf-scroll">
        <table className="o-list o-pf-table" aria-label={label(lk('entries.title'))}>
          <thead>
            <tr>
              <th className="o-pf-col-date">{label(lk('entries.date'))}</th>
              <th>{label(lk('entries.number'))}</th>
              <th>{label(lk('entries.label'))}</th>
              <th>{label(lk('entries.origin'))}</th>
              <th className="o-pf-col-money" data-num>
                {label(lk('entries.total'))}
              </th>
              <th />
            </tr>
          </thead>
          <tbody>
            {afters.map((after, i) => (
              <Rows key={`${journal}-${f}-${t}-${after}`} input={{ journal, from: f, to: t, after }} last={i === afters.length - 1} onMore={(c) => setAfters((a) => [...a, c])} onOpen={setOpen} />
            ))}
          </tbody>
        </table>
      </div>
      <EmptyHint journal={journal} from={f} to={t} />
      {open && <EntryDialog id={open} onClose={() => setOpen(null)} />}
      {creating && <NewEntryDialog onClose={() => setCreating(false)} />}
    </LedgerPage>
  );
}

/** "Aucune pièce": said when the first page of the filter is empty (the query is shared with the rows: one request). */
function EmptyHint({ journal, from, to }: { journal: Journal | null; from: string; to: string }) {
  const label = useLabel();
  const q = useOp(ledgerEntries, { journal, from, to, after: null, limit: PAGE });
  return q.data && q.data.length === 0 ? <p className="o-pf-note">{label(lk('entries.empty'))}</p> : null;
}
