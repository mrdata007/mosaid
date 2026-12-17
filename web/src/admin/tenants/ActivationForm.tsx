// « Activer un virement » inside the drawer: plan, period, transfer date, amount TTC, reference, start (computed), renewal date, note.
// One POST (activate-virement): plan choice + payment + invoice + renewal date in one database transaction. The start of the
// period is decided by the database (a recorded payment is final); the form shows the same rule so nothing surprises.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { PAYMENT_REFERENCE_RE } from '@erp/contract';
import { useToast } from '../../views/states/states';
import { adminErrorKey, AdminFailure } from '../api';
import { formatDay, formatDh } from '../format';
import { useAdminSession } from '../session';
import { useAdminGet } from '../useAdminGet';
import { useTranslation } from 'react-i18next';
import { activationRef, type ActivationRefAnswer, addDays, centimesField, discountDroppedBy, gridTtc, periodEnd, periodStart, PLAN_TIERS, setupHt, type TenantOverview } from './model';
import { useLabels, useTn } from './parts';

type Period = 'semiannual' | 'yearly';

const casablanca = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Today's Casablanca day, yyyy-mm-dd (the day the database uses), whatever the browser's time zone. */
export function todayIso(now = new Date()): string {
  return casablanca.format(now);
}

/** A write may have gone through even though no answer came back: these failures send the person to check the payments first. */
const AMBIGUOUS = new Set(['invalid_event', 'network', 'internal', 'busy', 'unknown_code', 'bad_answer']);
const MAX_BACK_DAYS = 31;

export function ActivationForm({ overview, onDone, onCancel, onRecheck }: { overview: TenantOverview; onDone: () => void; onCancel: () => void; onRecheck: () => void }) {
  const { t } = useTn();
  const { t: ta } = useTranslation('admin');
  const labels = useLabels();
  const s = useAdminSession();
  const toast = useToast();
  const id = useId();
  const sending = useRef(false);

  const [tier, setTier] = useState<string>(overview.subscription?.planTier ?? overview.planTier);
  const [period, setPeriod] = useState<Period>(overview.subscription?.period === 'yearly' ? 'yearly' : 'semiannual');
  const [receivedOn, setReceivedOn] = useState(todayIso());
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // ONE event id for this form: every retry of the same form sends the same id, so the server answers a replay with the first answer
  // and never records a second payment.
  const eventId = useRef<string | null>(null);
  // after a failure whose outcome is unknown, resubmitting waits for a fresh read of the overview (a new object)
  const [blockedOn, setBlockedOn] = useState<TenantOverview | null>(null);
  const mustCheck = blockedOn === overview;

  const planAmount = gridTtc(overview, tier, period);
  const setupFee = setupHt(overview, tier, period);
  const amountShown = planAmount === null ? '' : centimesField(planAmount);
  const amountCentimes = planAmount;
  const start = useMemo(
    () => periodStart({ receivedOn, planState: overview.planState, paidUntil: overview.paidUntil, graceUntil: overview.graceUntil, trialEndsOn: overview.trialEndsOn }),
    [receivedOn, overview.planState, overview.paidUntil, overview.graceUntil, overview.trialEndsOn],
  );
  const computedEnd = periodEnd(start, period);

  const today = todayIso();
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(receivedOn) && receivedOn <= today;
  const refTrim = reference.trim();
  const refOk = refTrim === '' || PAYMENT_REFERENCE_RE.test(refTrim);
  const minDate = addDays(today, -MAX_BACK_DAYS);
  const amountOk = amountCentimes !== null && amountCentimes > 0;
  const dateInRange = dateOk && receivedOn >= minDate;
  // 1519: the references and the recorded discount come from their own read (the overview keeps the shape older APIs parse).
  // Loading, missing or failed: no reference and no discount warning are shown, never a wrong one.
  const refRead = useAdminGet<ActivationRefAnswer>(`/tenants/${overview.id}/activation-ref`);
  const refData = refRead.loading || refRead.error ? null : refRead.data;
  const reloadRef = refRead.reload;
  const seenOverview = useRef(overview);
  useEffect(() => {
    // a fresh overview (after a check or a change) reads the references again
    if (seenOverview.current === overview) return;
    seenOverview.current = overview;
    reloadRef();
  }, [overview, reloadRef]);
  // the plan changes while a real discount was recorded: the agreed discount is dropped
  const discountDropped = discountDroppedBy(refData, tier, period);
  // the reference an empty field records (the stored one, or the next one when the activation records a new plan choice first)
  const refShown = activationRef(refData, tier, period);
  const valid = dateInRange && refOk && amountOk && !mustCheck && !overview.testCompany && overview.status !== 'suspended';

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || sending.current) return;
    sending.current = true;
    eventId.current ??= crypto.randomUUID();
    setBusy(true);
    setFailure(null);
    try {
      const answer = await s.api.post<{ data: { invoiceNumber: string; paidUntil: string } }>(`/tenants/${overview.id}/activate-virement`, {
        clientEventId: eventId.current,
        tier,
        period,
        receivedOn,
        amountTtcCentimes: amountCentimes,
        reference: refTrim === '' ? null : refTrim,
        note: note.trim() === '' ? null : note.trim(),
      });
      toast.success(`${t('activate.done', { date: formatDay(answer.data.paidUntil) })} ${t('activate.doneFacture', { invoice: answer.data.invoiceNumber })}`);
      onDone();
    } catch (err) {
      if (err instanceof AdminFailure && err.code === 'no_session') return;
      if (err instanceof AdminFailure && AMBIGUOUS.has(err.code)) {
        setBlockedOn(overview);
        onRecheck();
        setFailure(t('activate.checkFirst'));
      } else setFailure(ta(adminErrorKey(err)));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const f = (name: string) => `${id}-${name}`;
  return (
    <form className="mo-tn-form" onSubmit={(e) => void submit(e)} aria-label={t('activate.title')} noValidate>
      <p>{t('activate.intro')}</p>
      {overview.testCompany && <p className="mo-tn-error">{t('drawer.testCompany')}</p>}
      {overview.status === 'suspended' && <p className="mo-tn-error">{t('activate.suspended')}</p>}

      <div className="mo-tn-field">
        <label htmlFor={f('tier')}>{t('activate.plan')}</label>
        <select id={f('tier')} value={tier} onChange={(e) => setTier(e.target.value)}>
          {PLAN_TIERS.map((p) => (
            <option key={p} value={p}>
              {labels.plan(p)}
            </option>
          ))}
        </select>
      </div>
      <div className="mo-tn-field">
        <label htmlFor={f('period')}>{t('activate.period')}</label>
        <select id={f('period')} value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
          <option value="semiannual">{t('period.semiannual')}</option>
          <option value="yearly">{t('period.yearly')}</option>
        </select>
      </div>

      <div className="mo-tn-field">
        <label htmlFor={f('on')}>{t('activate.receivedOn')}</label>
        <input id={f('on')} type="date" min={minDate} max={today} value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} aria-invalid={!dateInRange || undefined} aria-describedby={f('on-hint')} />
        {!dateInRange && (
          <span id={f('on-hint')} className="mo-tn-hint" role="alert">
            {t('activate.dateRange', { min: formatDay(minDate) })}
          </span>
        )}
      </div>
      <div className="mo-tn-field">
        <label htmlFor={f('amount')}>{t('activate.amount')}</label>
        <input id={f('amount')} readOnly value={amountShown} aria-invalid={!amountOk || undefined} aria-describedby={f('amount-hint')} />
        {planAmount !== null && (
          <span id={f('amount-hint')} className="mo-tn-hint">
            {t('activate.amountHint', { amount: formatDh(planAmount) })}
            {setupFee > 0 && <> {t('activate.setupIncluded', { fee: formatDh(setupFee) })}</>}
          </span>
        )}
      </div>

      <div className="mo-tn-field" data-wide>
        <label htmlFor={f('ref')}>{t('activate.reference')}</label>
        <input id={f('ref')} autoComplete="off" maxLength={40} placeholder={t('activate.referencePlaceholder')} value={reference} onChange={(e) => setReference(e.target.value)} aria-invalid={!refOk || undefined} aria-describedby={f('ref-hint')} />
        {refShown !== null && (
          <span id={f('ref-hint')} className="mo-tn-hint">
            {t('activate.referenceHint', { ref: refShown })}
          </span>
        )}
      </div>

      <div className="mo-tn-field">
        <label htmlFor={f('start')}>{t('activate.start')}</label>
        <input id={f('start')} readOnly value={formatDay(start)} aria-describedby={f('start-hint')} />
        <span id={f('start-hint')} className="mo-tn-hint">
          {t('activate.startHint')}
        </span>
      </div>
      <div className="mo-tn-field">
        <label htmlFor={f('renewal')}>{t('activate.renewal')}</label>
        <input id={f('renewal')} readOnly value={formatDay(computedEnd)} aria-describedby={f('renewal-hint')} />
        <span id={f('renewal-hint')} className="mo-tn-hint">
          {t('activate.renewalHint')}
        </span>
      </div>

      <div className="mo-tn-field" data-wide>
        <label htmlFor={f('note')}>{t('activate.note')}</label>
        <textarea id={f('note')} rows={2} maxLength={300} placeholder={t('activate.notePlaceholder')} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>

      {discountDropped && (
        <div className="mo-tn-error" role="note">
          {t('activate.discountDropped')}
        </div>
      )}
      {failure && (
        <div className="mo-tn-error" role="alert">
          {failure}
        </div>
      )}
      {!valid && !overview.testCompany && overview.status !== 'suspended' && (
        <span className="mo-tn-hint mo-tn-wide">
          {t('activate.invalid')}
        </span>
      )}
      <div className="mo-tn-form__actions">
        <button type="submit" className="o-btn o-btn--primary" disabled={!valid || busy || mustCheck}>
          {busy ? t('activate.submitting') : t('activate.submit')}
        </button>
        <button type="button" className="o-btn o-btn--secondary" onClick={onCancel}>
          {t('activate.cancel')}
        </button>
      </div>
    </form>
  );
}
