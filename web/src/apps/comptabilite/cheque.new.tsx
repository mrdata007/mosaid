import {
  instrumentBooksList,
  instrumentsAlerts,
  issuedDuplicateCandidates,
  issuedNonSupplierCategories,
  issuedSave,
  type ChequeNonSupplierCategoryCode,
  z,
} from '@erp/contract';
import { useQuery } from '@tanstack/react-query';
import { useSession } from '../../auth/session';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { addDays } from '../../views/calendar/dates';
import { formatMoney } from '../../i18n/format';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import { ChequeCalibration } from './cheque-calibration';
import { CirculationAlertCard } from './cheque-alerts';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { parseMoney } from '../../views/form/parse';
import { Loading, ErrorState } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { RefusalLine, todayIso, useMoneyWrite } from './money';

const key = (name: string) => ('compta:issuedCheque.' + name) as LabelKey;
const formatCategoryOption = (labelText: string, accountCode: string) => `${labelText} (${accountCode})`;
const formatCategoryHint = (accountText: string, payrollText: string | null) =>
  payrollText ? `${accountText} — ${payrollText}` : accountText;

export function NewChequeDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const permissions = usePermissions();
  const id = useId();
  const client = useApiClient();
  const books = useOp(instrumentBooksList, {});
  const categories = useOp(issuedNonSupplierCategories, {}, { retry: false });
  const canSeeAlerts = permissions.has('payments.view') || permissions.has('supplier_payments.view');
  const alerts = useOp(instrumentsAlerts, { asOf: null }, { enabled: canSeeAlerts, retry: false });
  // One dialog issues a cheque or an LCN: the kind decides which books are listed and which fields show.
  const [kind, setKind] = useState<'cheque' | 'lcn'>('cheque');
  const lcn = kind === 'lcn';
  // One selector for preparation, printing and follow-up. A finished book is read
  // here for follow-up only, never used to reserve another leaf.
  const canIssue = permissions.has('cheques.issue');
  const available = books.data?.filter(b => b.kind === kind && (b.status === 'active' || (canIssue && b.status === 'finished'))) ?? [];
  const active = available.find(b => b.status === 'active');
  const [selected, setSelected] = useState('');
  const book = available.find(b => b.id === selected) ?? active ?? available[0];
  const bookId = book?.status === 'active' ? book.id : '';
  const duplicates = useOp(issuedDuplicateCandidates, { bookId }, { enabled: !!bookId && permissions.has('cheques.prepare'), retry: false });
  const [duplicateOf, setDuplicateOf] = useState('');
  const chosenDuplicate = duplicates.data?.some(d => d.leafId === duplicateOf) ? duplicateOf : '';
  const [category, setCategory] = useState<z.infer<typeof ChequeNonSupplierCategoryCode> | ''>('');
  const chosenCategory = categories.data?.find(c => c.code === category) ?? null;
  const isAr = i18n.language.startsWith('ar');
  const [payee, setPayee] = useState('');
  const { transport } = useSession();
  const preparation = useQuery({
    queryKey: ['issued.issue-place'], retry: false,
    queryFn: () => client.route(() => transport.post('/v1/instrument-print/issue-place', {}),
      z.strictObject({ city: z.string().nullable(), arabicWordsConfirmed: z.boolean() }))
  });
  const [enteredPlace, setPlace] = useState<string | null>(null);
  const place = enteredPlace ?? preparation.data?.city ?? '';
  const [amount, setAmount] = useState('');
  const [selectedLanguage, setLanguage] = useState<'fr' | 'ar' | null>(null);
  const arabicConfirmed = preparation.data?.arabicWordsConfirmed === true;
  const lang = arabicConfirmed ? (selectedLanguage ?? (isAr ? 'ar' : 'fr')) : 'fr';
  const [issueDate, setIssueDate] = useState<string | null>(todayIso);
  const [draftDate, setDraftDate] = useState<string | null>(issueDate);
  const [rejected, setRejected] = useState<string | null>(null);
  const [cause, setCause] = useState('');
  const [remarks, setRemarks] = useState('');
  const [invoiceDate, setInvoiceDate] = useState<string | null>(null);
  const [delay, setDelay] = useState('');
  // The due date follows invoice date + delay until the user types one of their own.
  const [dueEntered, setDueEntered] = useState<string | null | undefined>(undefined);
  const delayDays = /^[0-9]{1,4}$/.test(delay) ? Number(delay) : null;
  const derivedDue = invoiceDate && delayDays !== null && delayDays <= 3650 ? addDays(invoiceDate, delayDays) : null;
  const dueDate = dueEntered !== undefined ? dueEntered : derivedDue;
  const [drawerName, setDrawerName] = useState('');
  const [drawerAddress, setDrawerAddress] = useState('');
  const [draweeName, setDraweeName] = useState('');
  const [draweeAddress, setDraweeAddress] = useState('');
  const [draweeBranch, setDraweeBranch] = useState('');
  const [crossed, setCrossed] = useState(false);
  const [atSight, setAtSight] = useState(false);
  const [aval, setAval] = useState(false);
  const [acceptOn, setAcceptOn] = useState<string | null | undefined>(undefined);
  const [badDrafts, setBadDrafts] = useState<Record<string, boolean>>({});
  // A date field commits on blur, but the form must follow every keystroke (as the issue date does): a draft that parses
  // sets the value at once, one that does not blocks saving until it is fixed.
  const dateField = (name: string, set: (v: string | null) => void) => ({
    onChange: (v: string | null) => { set(v); setBadDrafts(b => ({ ...b, [name]: false })); },
    onDraftChange: (v: string | null) => { if (v !== 'invalid') set(v); setBadDrafts(b => ({ ...b, [name]: v === 'invalid' })); },
  });
  const write = useMoneyWrite();
  const future = !!draftDate && draftDate !== 'invalid' && (draftDate > todayIso() || draftDate === rejected);
  const cents = parseMoney(amount);
  const issueOk = !!draftDate && draftDate !== 'invalid' && !future;
  const acceptance = acceptOn === undefined ? null : acceptOn ?? (issueOk ? draftDate : null);
  const dueBefore = !!dueDate && issueOk && dueDate < draftDate!;
  const acceptOk = acceptOn === undefined || (!!acceptance && issueOk && acceptance >= draftDate! && !!dueDate && acceptance <= dueDate);
  const lcnOk = !lcn || (!!drawerName.trim() && !!dueDate);
  const ready = !!bookId && !!payee.trim() && !!place.trim() && typeof cents === 'number' && cents > 0 && issueOk
    && !dueBefore && acceptOk && lcnOk && !Object.values(badDrafts).some(Boolean);
  function submit() {
    if (!ready || !draftDate || typeof cents !== 'number') return;
    void write.run(async clientEventId => {
      try {
        await client.callOp(issuedSave, {
          clientEventId, bookId, payeeName: payee.trim(), place: place.trim(), amountCentimes: cents,
          wordsLang: lang, issueDate: draftDate, reserveLeaf: true, allocations: [],
          ...(category && !lcn ? { nonSupplierCategory: category } : {}),
          ...(cause.trim() ? { cause: cause.trim() } : {}),
          ...(remarks.trim() ? { remarks: remarks.trim() } : {}),
          ...(invoiceDate ? { invoiceDate } : {}),
          ...(delayDays !== null ? { paymentDelayDays: delayDays } : {}),
          ...(dueDate ? { dueDate } : {}),
          ...(chosenDuplicate ? { duplicateOfLeafId: chosenDuplicate } : {}),
          ...(lcn ? {
            drawerName: drawerName.trim(),
            ...(drawerAddress.trim() ? { drawerAddress: drawerAddress.trim() } : {}),
            ...(draweeName.trim() ? { draweeName: draweeName.trim() } : {}),
            ...(draweeAddress.trim() ? { draweeAddress: draweeAddress.trim() } : {}),
            ...(draweeBranch.trim() ? { draweeBranch: draweeBranch.trim() } : {}),
          } : {}),
          // Only what is ticked is sent; every option is off by default.
          ...((lcn ? aval || acceptOn !== undefined : crossed || atSight) ? { printOptions: lcn
            ? { ...(aval ? { bonPourAval: true } : {}), ...(acceptOn !== undefined && acceptance ? { acceptanceDate: acceptance } : {}) }
            : { ...(crossed ? { crossed: true } : {}), ...(atSight ? { payableAtSight: true } : {}) } } : {}),
        });
      } catch (error) {
        if (error instanceof ApiFailure && error.code === 'cheque_future_date') setRejected(draftDate);
        throw error;
      }
    }, onClose, key('saved'));
  }
  return <Dialog title={label(key('title'))} onClose={onClose} buttons={[
    { label: label(key('save')), primary: true, disabled: !ready || write.busy || write.blocked, onClick: submit },
    { label: label('compta:money.cancel'), onClick: onClose },
  ]}><div className="o-money">
      {alerts.data?.circulationVsBalance && <CirculationAlertCard circ={alerts.data.circulationVsBalance} onlyWarning />}
      {books.isPending ? <Loading /> : books.isError ? <ErrorState error={books.error} /> : !active && (
        <p role="status">{label(key(lcn ? 'noLcnBooks' : 'noBooks'))}
          {canIssue && <> <Link to="/a/comptabilite/carnets?new=1" onClick={onClose}>{label(key(lcn ? 'addLcnBook' : 'addBook'))}</Link></>}
        </p>
      )}
      <label className="o-field o-money__row">{label(key('kind'))}
        <select className="o-field__input" value={kind} onChange={e => { setKind(e.target.value === 'lcn' ? 'lcn' : 'cheque'); setSelected(''); setDuplicateOf(''); }}>
          <option value="cheque">{label(key('cheque'))}</option>
          <option value="lcn">{label(key('lcn'))}</option>
        </select>
      </label>
      <label className="o-field o-money__row">{label(key(lcn ? 'lcnBook' : 'book'))}
        <select className="o-field__input" value={book?.id ?? ''} onChange={e => { setSelected(e.target.value); setDuplicateOf(''); }}>
          {available.map(b => <option key={b.id} value={b.id}>{[b.series, b.firstNumber, b.lastNumber, b.status === 'finished' && label(key('followOnly'))].filter(Boolean).join(' · ')}</option>)}
        </select>
      </label>
      {!lcn && categories.data && categories.data.length > 0 && (
        <div className="o-field o-money__row">
          <label htmlFor={`${id}-cat`}>{label(key('category'))}</label>
          <select
            id={`${id}-cat`}
            className="o-field__input"
            value={category}
            onChange={e => setCategory(e.target.value as z.infer<typeof ChequeNonSupplierCategoryCode> | '')}
          >
            <option value="">{label(key('categoryNone'))}</option>
            {categories.data.map(c => (
              <option key={c.code} value={c.code}>
                {formatCategoryOption(isAr ? c.labelAr : c.labelFr, c.accountCode)}
              </option>
            ))}
          </select>
          {chosenCategory && (
            <p className="o-cheque-category-hint">
              {formatCategoryHint(
                i18n.t('issuedCheque.categoryAccount', { ns: 'compta', code: chosenCategory.accountCode }),
                chosenCategory.isPayroll ? label(key('categoryPayrollHint')) : null,
              )}
            </p>
          )}
        </div>
      )}
      {lcn && <>
        <label className="o-field o-money__row">{label(key('drawerName'))}
          <input className="o-field__input" value={drawerName} maxLength={200} onChange={e => setDrawerName(e.target.value)} />
        </label>
        <label className="o-field o-money__row">{label(key('drawerAddress'))}
          <input className="o-field__input" value={drawerAddress} maxLength={500} onChange={e => setDrawerAddress(e.target.value)} />
        </label>
        <label className="o-field o-money__row">{label(key('draweeName'))}
          <input className="o-field__input" value={draweeName} maxLength={200} onChange={e => setDraweeName(e.target.value)} />
        </label>
        <label className="o-field o-money__row">{label(key('draweeAddress'))}
          <input className="o-field__input" value={draweeAddress} maxLength={500} onChange={e => setDraweeAddress(e.target.value)} />
        </label>
        <label className="o-field o-money__row">{label(key('draweeBranch'))}
          <input className="o-field__input" value={draweeBranch} maxLength={200} onChange={e => setDraweeBranch(e.target.value)} />
        </label>
      </>}
      <label className="o-field o-money__row">{label(key('payee'))}
        <input className="o-field__input" value={payee} maxLength={200} onChange={e => setPayee(e.target.value)} />
      </label>
      <label className="o-field o-money__row">{label(key('amount'))}
        <input className="o-field__input" inputMode="decimal" dir="ltr" value={amount} onChange={e => setAmount(e.target.value)} />
      </label>
      <label className="o-field o-money__row">{label(key('place'))}
        <input className="o-field__input" value={place} maxLength={120} onChange={e => setPlace(e.target.value)} />
      </label>
      <div className="o-field o-money__row"><label htmlFor={id}>{label(key('issueDate'))}</label>
        <DateInput id={id} value={issueDate} required formatHint invalid={future} describedBy={future ? id + '-future' : undefined}
          onChange={setIssueDate} onDraftChange={v => { setDraftDate(v); setRejected(null); }} />
        {future && <p className="o-field__error" id={id + '-future'} role="alert">{label('compta:money.refusal.cheque_future_date')}</p>}
      </div>
      <label className="o-field o-money__row">{label(key('cause'))}
        <input className="o-field__input" value={cause} maxLength={250} onChange={e => setCause(e.target.value)} />
      </label>
      <label className="o-field o-money__row">{label(key('remarks'))}
        <textarea className="o-field__input" value={remarks} maxLength={500} rows={2} onChange={e => setRemarks(e.target.value)} />
      </label>
      <div className="o-field o-money__row"><label htmlFor={id + '-inv'}>{label(key('invoiceDate'))}</label>
        <DateInput id={id + '-inv'} value={invoiceDate} formatHint {...dateField('invoice', setInvoiceDate)} />
      </div>
      <label className="o-field o-money__row">{label(key('paymentDelay'))}
        <input className="o-field__input" inputMode="numeric" dir="ltr" value={delay} maxLength={4}
          onChange={e => setDelay(e.target.value.replace(/[^0-9]/g, ''))} />
      </label>
      <div className="o-field o-money__row"><label htmlFor={id + '-due'}>{label(key('dueDate'))}</label>
        <DateInput id={id + '-due'} value={dueDate} required={lcn} formatHint invalid={dueBefore} describedBy={dueBefore ? id + '-due-err' : undefined}
          {...dateField('due', setDueEntered)} />
        {dueBefore && <p className="o-field__error" id={id + '-due-err'} role="alert">{label(key('dueBeforeIssue'))}</p>}
      </div>
      {!!duplicates.data?.length && (
        <label className="o-field o-money__row">{label(key('duplicateOf'))}
          <select className="o-field__input" value={chosenDuplicate} onChange={e => setDuplicateOf(e.target.value)}>
            <option value="">{label(key('duplicateNone'))}</option>
            {duplicates.data.map(d => (
              <option key={d.leafId} value={d.leafId}>
                {[d.number, label(key(d.state)), d.payeeName, typeof d.amountCentimes === 'number' ? formatMoney(d.amountCentimes) : null].filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
        </label>
      )}
      <fieldset className="o-field o-money__row">
        <legend>{label(key('printOptions'))}</legend>
        {lcn ? <>
          <label><input type="checkbox" checked={acceptOn !== undefined} onChange={e => setAcceptOn(e.target.checked ? null : undefined)} /> {label(key('optAcceptance'))}</label>
          {acceptOn !== undefined && (
            <DateInput id={id + '-accept'} value={acceptance} formatHint {...dateField('accept', setAcceptOn)} />
          )}
          <label><input type="checkbox" checked={aval} onChange={e => setAval(e.target.checked)} /> {label(key('optAval'))}</label>
        </> : <>
          <label><input type="checkbox" checked={crossed} onChange={e => setCrossed(e.target.checked)} /> {label(key('optCrossed'))}</label>
          <label><input type="checkbox" checked={atSight} onChange={e => setAtSight(e.target.checked)} /> {label(key('optAtSight'))}</label>
        </>}
      </fieldset>
      <label className="o-field o-money__row">{label(key('language'))}
        <select className="o-field__input" value={lang} onChange={e => setLanguage(e.target.value === 'ar' ? 'ar' : 'fr')}>
          <option value="fr">{label(key('fr'))}</option>
          {arabicConfirmed && <option value="ar">{label(key('ar'))}</option>}
        </select>
      </label>
      {!arabicConfirmed && <p role="status">{label(key('arabicSoon'))}</p>}
      {write.refusal !== 'cheque_future_date' && <RefusalLine refusal={write.refusal} />}
      {canIssue && book && <ChequeCalibration key={book.id} book={book} lang={lang} />}
    </div></Dialog>;
}
