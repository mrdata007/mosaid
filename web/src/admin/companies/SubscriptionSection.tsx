// Paid subscription of one company (1390 / 1391): where it stands (paid until, last day of full access, phase), the plan
// chosen and what to pay with which reference, the payments received with their RISMA invoice (PDF), and three
// actions for role admin, each with a written reason like every staff write: record the plan choice, « Paiement reçu »
// (amount TTC, date, reference: extends paid_until by the period and issues the invoice), « Prolonger la grâce » and
// « Corriger la date payé jusqu'au ». A price below the grid is a discount with its reason (printed on the invoice).
// No payment while RISMA's RC / ICE / IF are not set, nor on a test company; a warning when the client has no ICE.
// Any staff member reads it. A failed read shows one quiet line (the rest of the page still works).
import { PLAN_TIERS, SUBSCRIPTION_PERIODS, type AdminSubscriptionAnswer, type z } from '@erp/contract';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { normalizeNumberText } from '../../views/form/parse';
import { Empty, Loading, useToast } from '../../views/states/states';
import { AdminFailure, adminErrorKey } from '../api';
import { formatDay, formatDh } from '../format';
import { ReasonDialog } from '../ReasonDialog';
import { useAdminSession } from '../session';
import { useAdminGet } from '../useAdminGet';

type Sub = z.output<typeof AdminSubscriptionAnswer>;
type Kind = 'choice' | 'pay' | 'grace' | 'fix';
type Tier = (typeof PLAN_TIERS)[number];
type Period = (typeof SUBSCRIPTION_PERIODS)[number];

const AMOUNT_RE = /^\d{1,7}([.,]\d{1,2})?$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,39}$/;

/** '896,40' or '896.4' -> 89 640 centimes; null when not an amount. */
export function dhToCentimes(raw: string): number | null {
  const v = normalizeNumberText(raw).replace(/\s/g, '');
  if (!AMOUNT_RE.test(v)) return null;
  const [whole = '0', frac = ''] = v.replace(',', '.').split('.');
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
}

/** Centimes -> '896,40' for a field (no currency, no group). */
const dhField = (centimes: number) => `${Math.floor(centimes / 100)},${String(centimes % 100).padStart(2, '0')}`;

/** Today in this browser, yyyy-mm-dd. */
function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

const TONE: Record<Sub['phase'], string> = { none: 'neutral', pending: 'info', paid: 'success', grace: 'warning', read_only: 'warning', blocked: 'danger' };

function Field({ id, label, children, hint }: { id: string; label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="mo-auth__field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <p className="mo-adm-reason__help">{hint}</p>}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="o-field">
      <span className="o-field__label">{label}</span>
      <span className="o-field__value o-field__text">{children}</span>
    </div>
  );
}

/** A write may have gone through even though no answer came back: these failures send the person to check the payments first. */
const AMBIGUOUS = new Set(['invalid_event', 'network', 'internal', 'busy', 'unknown_code', 'bad_answer']);

export function SubscriptionSection({ companyId, currentTier, onChanged }: { companyId: string; currentTier: Tier; onChanged?: () => void }) {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const toast = useToast();
  const q = useAdminGet<Sub>(`/companies/${encodeURIComponent(companyId)}/subscription`);
  const [open, setOpen] = useState<Kind | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [tier, setTier] = useState<Tier>(currentTier);
  const [period, setPeriod] = useState<Period>('semiannual');
  const [amount, setAmount] = useState('');
  const [receivedOn, setReceivedOn] = useState(todayIso());
  const [reference, setReference] = useState('');
  const [days, setDays] = useState('10');
  const [agreed, setAgreed] = useState('');
  const [discountWhy, setDiscountWhy] = useState('');
  const [fixDate, setFixDate] = useState('');
  const sending = useRef(false);
  // ONE event id per open form: a retry of the same form after an unclear failure sends the same id (never a second payment).
  const eventId = useRef<{ kind: Kind; id: string } | null>(null);
  // after a failure whose outcome is unknown, the actions wait for a fresh read of the subscription (a new object)
  const [blockedOn, setBlockedOn] = useState<Sub | null>(null);

  const d = q.data;
  const mustCheck = d !== null && blockedOn === d;
  const path = (p: string) => `/companies/${encodeURIComponent(companyId)}/${p}`;

  function start(k: Kind) {
    if (eventId.current?.kind !== k) eventId.current = { kind: k, id: crypto.randomUUID() };
    setFailure(null);
    setTier(d?.subscription?.planTier ?? currentTier);
    setPeriod(d?.subscription?.period === 'yearly' ? 'yearly' : 'semiannual'); // an old monthly row is never offered again
    setAmount(d?.subscription ? dhField(d.subscription.amountTtcCentimes) : '');
    setReceivedOn(todayIso());
    setReference('');
    setDays('10');
    setAgreed(d?.subscription && d.subscription.discountReason ? dhField(d.subscription.amountHtCentimes) : '');
    setDiscountWhy(d?.subscription?.discountReason ?? '');
    setFixDate(d?.paidUntil ?? todayIso());
    setOpen(k);
  }

  async function send(k: Kind, reason: string) {
    if (sending.current) return; // one write per click
    sending.current = true;
    setOpen(null);
    const clientEventId = (eventId.current?.kind === k ? eventId.current : (eventId.current = { kind: k, id: crypto.randomUUID() })).id;
    try {
      if (k === 'choice') await s.api.write(path('plan-choice'), { tier, period, amountHtCentimes: discount ? agreedCentimes : null, discountReason: discount ? discountWhy.trim() : null }, { reason, clientEventId });
      else if (k === 'fix') await s.api.write(path('paid-until'), { paidUntil: fixDate }, { reason, clientEventId });
      else if (k === 'pay') await s.api.write(path('payment'), { receivedOn, amountTtcCentimes: dhToCentimes(amount), reference: reference.trim() === '' ? null : reference.trim() }, { reason, clientEventId });
      else await s.api.write(path('grace'), { days: Number(normalizeNumberText(days)) }, { reason, clientEventId });
      eventId.current = null;
      toast.success(t('subscription.done'));
      q.reload();
      onChanged?.();
    } catch (e) {
      if (e instanceof AdminFailure && e.code === 'no_session') return;
      if (e instanceof AdminFailure && AMBIGUOUS.has(e.code)) {
        // it may have gone through: keep the id, read the payments again, and only then let the person send once more
        setBlockedOn(d ?? null);
        q.reload();
        setFailure(t('subscription.checkFirst'));
      } else {
        eventId.current = null; // refused for sure: the next try is a new action
        setFailure(t(adminErrorKey(e)));
      }
    } finally {
      sending.current = false;
    }
  }

  async function download(paymentId: string, number: string) {
    setFailure(null);
    try {
      const blob = await s.api.postBlob(path(`payments/${encodeURIComponent(paymentId)}/invoice`));
      const url = URL.createObjectURL(blob);
      try {
        const a = document.createElement('a');
        a.href = url;
        a.download = `${number}.pdf`;
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      if (e instanceof AdminFailure && e.code === 'no_session') return;
      setFailure(t(adminErrorKey(e)));
    }
  }

  const amountOk = dhToCentimes(amount) !== null && dhToCentimes(amount)! > 0;
  const refOk = reference.trim() === '' || REF_RE.test(reference.trim());
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(receivedOn) && receivedOn <= todayIso();
  const daysN = Number(normalizeNumberText(days));
  const daysOk = /^\d{1,2}$/.test(normalizeNumberText(days)) && daysN >= 1 && daysN <= 30;
  const canGrace = d !== null && d.planState === 'active' && d.paidUntil !== null;
  const canFix = canGrace; // a correction needs a first payment (paid_until set)
  // the grid price of the tier and period being chosen, and a price below it (a discount, with its reason)
  const gridRow = d?.priceGrid.find((g) => g.planTier === tier);
  const gridPrice = gridRow ? (period === 'yearly' ? gridRow.yearlyHtCentimes : gridRow.quarterlyHtCentimes * 2) : null;
  const agreedCentimes = agreed.trim() === '' ? null : dhToCentimes(agreed);
  const discount = agreedCentimes !== null && gridPrice !== null && agreedCentimes < gridPrice;
  const choiceOk = agreed.trim() === '' || (agreedCentimes !== null && agreedCentimes > 0 && (gridPrice === null || agreedCentimes <= gridPrice) && (!discount || discountWhy.trim().length >= 3));
  // 1518 review B: an old monthly choice never takes a new payment (the database refuses it: monthly_closed); staff record a
  // semiannual or yearly choice first, at the next renewal. Its old invoices stay listed and printable below.
  const monthlyClosed = d?.subscription?.period === 'monthly' || d?.subscription?.period === 'quarterly';
  const mayPay = d !== null && d.invoiceIdentityComplete && !d.testCompany && !monthlyClosed;
  const fixOk = /^\d{4}-\d{2}-\d{2}$/.test(fixDate);

  return (
    <section className="mo-adm-section" aria-labelledby="mo-adm-subscription">
      <h2 id="mo-adm-subscription" className="mo-adm-h2">
        {t('subscription.title')}
      </h2>
      {q.loading && !d ? (
        <Loading />
      ) : q.error && !d ? (
        <p className="mo-adm-reason__help">{t('subscription.loadError')}</p>
      ) : d ? (
        <div aria-busy={q.loading || undefined}>
          {d.testCompany && s.isAdmin && (
            <p className="mo-adm-alert" role="note">
              {t('subscription.testCompany')}
            </p>
          )}
          {!d.invoiceIdentityComplete && s.isAdmin && (
            <p className="mo-adm-alert" role="note">
              {t('subscription.identityIncomplete')}
            </p>
          )}
          <div className="o-sheet__groups">
            <div>
              <Row label={t('subscription.phase')}>
                <span className="o-badge" data-tone={TONE[d.phase]}>
                  {t(`subscription.phase_${d.phase}`)}
                </span>
              </Row>
              <Row label={t('subscription.paidUntil')}>{formatDay(d.paidUntil) || '—'}</Row>
              <Row label={t('subscription.graceUntil')}>{formatDay(d.graceUntil) || '—'}</Row>
            </div>
            <div>
              {d.subscription ? (
                <>
                  <Row label={t('subscription.plan')}>
                    {t('subscription.planValue', { plan: d.subscription.planLabel, period: t(`subscription.period_${d.subscription.period}`) })}
                  </Row>
                  {monthlyClosed && d.subscription.nextOptions && d.subscription.nextOptions.length === 2 ? (
                    // review C of #646: never the old monthly amount as « à payer »: the next payment, from the database
                    <Row label={t('subscription.nextPayment')}>
                      {t('subscription.nextPaymentValue', { quarter: formatDh(d.subscription.nextOptions[0]!.amountTtcCentimes), year: formatDh(d.subscription.nextOptions[1]!.amountTtcCentimes) })}
                    </Row>
                  ) : (
                    <Row label={t('subscription.amount')}>
                      {t('subscription.amountValue', { ht: formatDh(d.subscription.amountHtCentimes + (d.subscription.setupHtCentimes ?? 0)), ttc: formatDh(d.subscription.amountTtcCentimes) })}
                    </Row>
                  )}
                  {!monthlyClosed && (d.subscription.setupHtCentimes ?? 0) > 0 && (
                    <Row label={t('subscription.setup')}>{t('subscription.setupValue', { fee: formatDh(d.subscription.setupHtCentimes) })}</Row>
                  )}
                  {d.subscription.discountReason && (
                    <Row label={t('subscription.discount')}>
                      {t('subscription.discountValue', { reason: d.subscription.discountReason, list: formatDh(d.subscription.listHtCentimes) })}
                    </Row>
                  )}
                  <Row label={t('subscription.reference')}>
                    <bdi dir="ltr">{d.subscription.paymentRef}</bdi>
                  </Row>
                  {monthlyClosed && (
                    <p className="mo-adm-alert" role="note">
                      {t('subscription.monthlyClosed')}
                    </p>
                  )}
                </>
              ) : (
                <Row label={t('subscription.plan')}>{t('subscription.noPlan')}</Row>
              )}
            </div>
          </div>

          {s.isAdmin && (
            <div className="mo-adm-actions" role="toolbar" aria-label={t('subscription.title')}>
              <button type="button" className="o-btn o-btn--secondary" disabled={mustCheck} onClick={() => start('choice')}>
                {t('subscription.choose')}
              </button>
              {d.subscription && !monthlyClosed && (
                <button type="button" className="o-btn o-btn--primary" disabled={!mayPay || mustCheck} onClick={() => start('pay')}>
                  {t('subscription.pay')}
                </button>
              )}
              {canGrace && (
                <button type="button" className="o-btn o-btn--secondary" disabled={mustCheck} onClick={() => start('grace')}>
                  {t('subscription.grace')}
                </button>
              )}
              {canFix && (
                <button type="button" className="o-btn o-btn--secondary" disabled={mustCheck} onClick={() => start('fix')}>
                  {t('subscription.fixPaidUntil')}
                </button>
              )}
            </div>
          )}
          {failure && (
            <p className="mo-adm-alert" role="alert">
              {failure}
            </p>
          )}

          <h3 className="mo-adm-h3">{t('subscription.payments')}</h3>
          {d.payments.length === 0 ? (
            <Empty title={t('subscription.noPayments')} />
          ) : (
            <table className="o-list">
              <thead>
                <tr>
                  <th>{t('subscription.receivedOn')}</th>
                  <th>{t('subscription.ref')}</th>
                  <th>{t('subscription.covered')}</th>
                  <th data-num>{t('subscription.ttc')}</th>
                  <th>{t('subscription.invoice')}</th>
                </tr>
              </thead>
              <tbody>
                {d.payments.map((p) => (
                  <tr key={p.id} className="mo-adm-row">
                    <td>{formatDay(p.receivedOn)}</td>
                    <td dir="ltr">{p.reference}</td>
                    <td>{t('subscription.coveredValue', { from: formatDay(p.periodStart), to: formatDay(p.periodEnd) })}</td>
                    <td data-num dir="ltr">
                      {formatDh(p.ttcCentimes)}
                    </td>
                    <td>
                      {s.isAdmin ? (
                        <button type="button" className="o-btn o-btn--secondary" aria-label={`${t('subscription.download')} ${p.invoiceNumber}`} onClick={() => void download(p.id, p.invoiceNumber)}>
                          {p.invoiceNumber}
                        </button>
                      ) : (
                        p.invoiceNumber
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}

      {open === 'choice' && (
        <ReasonDialog title={t('subscription.chooseTitle')} ready={choiceOk} onClose={() => setOpen(null)} onConfirm={(r) => void send('choice', r)}>
          <p className="mo-adm-reason__help">{t('subscription.chooseHelp')}</p>
          <Field id="mo-adm-sub-tier" label={t('subscription.tier')}>
            <select id="mo-adm-sub-tier" className="mo-adm-input" value={tier} onChange={(e) => setTier(e.target.value as Tier)}>
              {PLAN_TIERS.map((x) => (
                <option key={x} value={x}>
                  {t(`tier.${x}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field id="mo-adm-sub-period" label={t('subscription.periodLabel')}>
            <select id="mo-adm-sub-period" className="mo-adm-input" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
              {SUBSCRIPTION_PERIODS.map((x) => (
                <option key={x} value={x}>
                  {t(`subscription.period_${x}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field id="mo-adm-sub-agreed" label={t('subscription.agreedPrice')} hint={gridPrice !== null ? t('subscription.gridHint', { price: formatDh(gridPrice) }) : undefined}>
            <input id="mo-adm-sub-agreed" className="mo-adm-input" inputMode="decimal" aria-invalid={!choiceOk || undefined} value={agreed} onChange={(e) => setAgreed(e.target.value)} />
          </Field>
          {discount && (
            <Field id="mo-adm-sub-why" label={t('subscription.discountReason')} hint={t('subscription.discountHelp')}>
              <input id="mo-adm-sub-why" className="mo-adm-input" maxLength={120} value={discountWhy} onChange={(e) => setDiscountWhy(e.target.value)} />
            </Field>
          )}
        </ReasonDialog>
      )}
      {open === 'pay' && (
        <ReasonDialog title={t('subscription.payTitle')} ready={amountOk && refOk && dateOk} onClose={() => setOpen(null)} onConfirm={(r) => void send('pay', r)}>
          <p className="mo-adm-reason__help">{t('subscription.payHelp')}</p>
          {d && !d.buyerHasIce && (
            <p className="mo-adm-alert" role="note">
              {t('subscription.buyerNoIce')}
            </p>
          )}
          <Field id="mo-adm-pay-amount" label={t('subscription.payAmount')}>
            <input id="mo-adm-pay-amount" className="mo-adm-input" inputMode="decimal" aria-invalid={!amountOk || undefined} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field id="mo-adm-pay-date" label={t('subscription.payDate')}>
            <input id="mo-adm-pay-date" className="mo-adm-input" type="date" max={todayIso()} aria-invalid={!dateOk || undefined} value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} />
          </Field>
          <Field id="mo-adm-pay-ref" label={t('subscription.payRef')} hint={t('subscription.payRefHelp')}>
            <input id="mo-adm-pay-ref" className="mo-adm-input" maxLength={40} aria-invalid={!refOk || undefined} value={reference} onChange={(e) => setReference(e.target.value)} />
          </Field>
        </ReasonDialog>
      )}
      {open === 'fix' && (
        <ReasonDialog title={t('subscription.fixPaidUntilTitle')} ready={fixOk} onClose={() => setOpen(null)} onConfirm={(r) => void send('fix', r)}>
          <Field id="mo-adm-fix-date" label={t('subscription.fixPaidUntilLabel')} hint={t('subscription.fixPaidUntilHelp')}>
            <input id="mo-adm-fix-date" className="mo-adm-input" type="date" value={fixDate} onChange={(e) => setFixDate(e.target.value)} />
          </Field>
        </ReasonDialog>
      )}
      {open === 'grace' && (
        <ReasonDialog title={t('subscription.graceTitle')} ready={daysOk} onClose={() => setOpen(null)} onConfirm={(r) => void send('grace', r)}>
          <Field id="mo-adm-grace-days" label={t('subscription.graceDays')} hint={t('subscription.graceHelp')}>
            <input id="mo-adm-grace-days" className="mo-adm-input" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
          </Field>
        </ReasonDialog>
      )}
    </section>
  );
}
