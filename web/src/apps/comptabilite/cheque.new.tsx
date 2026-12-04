import {
  instrumentBooksList,
  instrumentsAlerts,
  issuedNonSupplierCategories,
  issuedSave,
  type ChequeNonSupplierCategoryCode,
  z,
} from '@erp/contract';
import { useQuery } from '@tanstack/react-query';
import { useSession } from '../../auth/session';
import { useId, useState } from 'react';
import { ApiFailure } from '../../api/errors';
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
  const active = books.data?.filter(b => b.kind === 'cheque' && b.status === 'active') ?? [];
  const [selected, setSelected] = useState('');
  const bookId = selected || active[0]?.id || '';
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
  const write = useMoneyWrite();
  const future = !!draftDate && draftDate !== 'invalid' && (draftDate > todayIso() || draftDate === rejected);
  const cents = parseMoney(amount);
  const ready = !!bookId && !!payee.trim() && !!place.trim() && typeof cents === 'number' && cents > 0 && !!draftDate && draftDate !== 'invalid' && !future;
  function submit() {
    if (!ready || !draftDate || typeof cents !== 'number') return;
    void write.run(async clientEventId => {
      try {
        await client.callOp(issuedSave, {
          clientEventId, bookId, payeeName: payee.trim(), place: place.trim(), amountCentimes: cents,
          wordsLang: lang, issueDate: draftDate, reserveLeaf: true, allocations: [],
          ...(category ? { nonSupplierCategory: category } : {}),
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
      {books.isPending ? <Loading /> : books.isError ? <ErrorState error={books.error} /> : !active.length && <p role="status">{label(key('noBooks'))}</p>}
      <label className="o-field o-money__row">{label(key('book'))}
        <select className="o-field__input" value={bookId} onChange={e => setSelected(e.target.value)}>
          {active.map(b => <option key={b.id} value={b.id}>{[b.series, b.firstNumber, b.lastNumber].filter(Boolean).join(' · ')}</option>)}
        </select>
      </label>
      {categories.data && categories.data.length > 0 && (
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
      <label className="o-field o-money__row">{label(key('language'))}
        <select className="o-field__input" value={lang} onChange={e => setLanguage(e.target.value === 'ar' ? 'ar' : 'fr')}>
          <option value="fr">{label(key('fr'))}</option>
          {arabicConfirmed && <option value="ar">{label(key('ar'))}</option>}
        </select>
      </label>
      {!arabicConfirmed && <p role="status">{label(key('arabicSoon'))}</p>}
      {write.refusal !== 'cheque_future_date' && <RefusalLine refusal={write.refusal} />}
      {permissions.has('cheques.issue') && books.data && <ChequeCalibration books={books.data.filter(b => b.status !== 'closed')} lang={lang} />}
    </div></Dialog>;
}
