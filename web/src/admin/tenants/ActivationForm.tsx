// « Activer un virement » inside the drawer: plan, period, transfer date, amount TTC, reference, start (computed), renewal date, note.
// One POST (activate-virement): plan choice + payment + invoice + renewal date in one database transaction. The start of the
// period is decided by the database (a recorded payment is final); the form shows the same rule so nothing surprises.
import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { PAYMENT_REFERENCE_RE } from '@erp/contract';
import { useToast } from '../../views/states/states';
import { adminErrorKey, AdminFailure } from '../api';
import { formatDay, formatDh } from '../format';
import { useAdminSession } from '../session';
import { useTranslation } from 'react-i18next';
import { centimesField, dhToCentimes, gridTtc, periodEnd, periodStart, PLAN_TIERS, type TenantOverview } from './model';
import { useLabels, useTn } from './parts';

type Period = 'quarterly' | 'yearly';

/** Today in this browser, yyyy-mm-dd. */
export function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export function ActivationForm({ overview, onDone, onCancel }: { overview: TenantOverview; onDone: () => void; onCancel: () => void }) {
  const { t } = useTn();
  const { t: ta } = useTranslation('admin');
  const labels = useLabels();
  const s = useAdminSession();
  const toast = useToast();
  const id = useId();
  const sending = useRef(false);

  const [tier, setTier] = useState<string>(overview.subscription?.planTier ?? overview.planTier);
  const [period, setPeriod] = useState<Period>(overview.subscription?.period === 'yearly' ? 'yearly' : 'quarterly');
  const [receivedOn, setReceivedOn] = useState(todayIso());
  const [amount, setAmount] = useState<string | null>(null); // null = follow the plan's amount
  const [reference, setReference] = useState('');
  const [renewal, setRenewal] = useState<string | null>(null); // null = follow the computed end
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const planAmount = gridTtc(overview, tier, period);
  const amountShown = amount ?? (planAmount === null ? '' : centimesField(planAmount));
  const amountCentimes = dhToCentimes(amountShown);
  const start = useMemo(
    () => periodStart({ receivedOn, planState: overview.planState, paidUntil: overview.paidUntil, graceUntil: overview.graceUntil, trialEndsOn: overview.trialEndsOn }),
    [receivedOn, overview.planState, overview.paidUntil, overview.graceUntil, overview.trialEndsOn],
  );
  const computedEnd = periodEnd(start, period);
  const renewalShown = renewal ?? computedEnd;

  const today = todayIso();
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(receivedOn) && receivedOn <= today;
  const refTrim = reference.trim();
  const refOk = refTrim === '' || PAYMENT_REFERENCE_RE.test(refTrim);
  const renewalOk = /^\d{4}-\d{2}-\d{2}$/.test(renewalShown) && renewalShown >= receivedOn;
  const amountOk = amountCentimes !== null && amountCentimes > 0;
  const valid = dateOk && refOk && renewalOk && amountOk && !overview.testCompany && overview.status !== 'suspended';

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const answer = await s.api.post<{ data: { invoiceNumber: string; paidUntil: string } }>(`/tenants/${overview.id}/activate-virement`, {
        clientEventId: crypto.randomUUID(),
        tier,
        period,
        receivedOn,
        paidUntil: renewal !== null && renewal !== computedEnd ? renewal : null,
        amountTtcCentimes: amountCentimes,
        reference: refTrim === '' ? null : refTrim,
        note: note.trim() === '' ? null : note.trim(),
      });
      toast.success(`${t('activate.done', { date: formatDay(answer.data.paidUntil) })} ${t('activate.doneFacture', { invoice: answer.data.invoiceNumber })}`);
      onDone();
    } catch (err) {
      if (err instanceof AdminFailure && err.code === 'no_session') return;
      setFailure(ta(adminErrorKey(err)));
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
        <select id={f('tier')} value={tier} onChange={(e) => (setTier(e.target.value), setAmount(null))}>
          {PLAN_TIERS.map((p) => (
            <option key={p} value={p}>
              {labels.plan(p)}
            </option>
          ))}
        </select>
      </div>
      <div className="mo-tn-field">
        <label htmlFor={f('period')}>{t('activate.period')}</label>
        <select id={f('period')} value={period} onChange={(e) => (setPeriod(e.target.value as Period), setAmount(null), setRenewal(null))}>
          <option value="quarterly">{t('period.quarterly')}</option>
          <option value="yearly">{t('period.yearly')}</option>
        </select>
      </div>

      <div className="mo-tn-field">
        <label htmlFor={f('on')}>{t('activate.receivedOn')}</label>
        <input id={f('on')} type="date" max={today} value={receivedOn} onChange={(e) => (setReceivedOn(e.target.value), setRenewal(null))} aria-invalid={!dateOk || undefined} />
      </div>
      <div className="mo-tn-field">
        <label htmlFor={f('amount')}>{t('activate.amount')}</label>
        <input id={f('amount')} inputMode="decimal" autoComplete="off" value={amountShown} onChange={(e) => setAmount(e.target.value)} aria-invalid={!amountOk || undefined} aria-describedby={f('amount-hint')} />
        {planAmount !== null && (
          <span id={f('amount-hint')} className="mo-tn-hint">
            {t('activate.amountHint', { amount: formatDh(planAmount) })}
          </span>
        )}
      </div>

      <div className="mo-tn-field" data-wide>
        <label htmlFor={f('ref')}>{t('activate.reference')}</label>
        <input id={f('ref')} autoComplete="off" maxLength={40} placeholder={t('activate.referencePlaceholder')} value={reference} onChange={(e) => setReference(e.target.value)} aria-invalid={!refOk || undefined} aria-describedby={f('ref-hint')} />
        {overview.subscription && (
          <span id={f('ref-hint')} className="mo-tn-hint">
            {t('activate.referenceHint', { ref: overview.subscription.paymentRef })}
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
        <input id={f('renewal')} type="date" value={renewalShown} min={receivedOn} onChange={(e) => setRenewal(e.target.value)} aria-invalid={!renewalOk || undefined} aria-describedby={f('renewal-hint')} />
        <span id={f('renewal-hint')} className="mo-tn-hint">
          {t('activate.renewalHint')}
        </span>
      </div>

      <div className="mo-tn-field" data-wide>
        <label htmlFor={f('note')}>{t('activate.note')}</label>
        <textarea id={f('note')} rows={2} maxLength={300} placeholder={t('activate.notePlaceholder')} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>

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
        <button type="submit" className="o-btn o-btn--primary" disabled={!valid || busy}>
          {busy ? t('activate.submitting') : t('activate.submit')}
        </button>
        <button type="button" className="o-btn o-btn--secondary" onClick={onCancel}>
          {t('activate.cancel')}
        </button>
      </div>
    </form>
  );
}
