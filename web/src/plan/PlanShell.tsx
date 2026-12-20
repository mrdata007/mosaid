// The company's plan in the shell (plan 4b Brief T, web part): plan.status is read once with the session and
// again after any account_* refusal (session.onAccountRefused). Indigo bar (the site's announcement bar) = the owner's trial days; warning band = a paid plan's renewal; red strip
// = read-only, for everyone; lock page = blocked (replaces the shell; /abonnement stays reachable).
// Plain Mosaid wording; the read-only red is provisional (J01b screenshot, not measured).
import { planStatus } from '@erp/contract';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../api/query';
import { useSession } from '../auth/session';
import { readPref, writePref } from '../lib/prefs';
import { ArrowRightIcon } from '../views/icons-nav';
import { CloseIcon, LockIcon } from '../views/icons-shell';
import { Loading, useToast } from '../views/states/states';
import { contactHref } from './contact';
import { formatMoney } from '../i18n/format';
import { frDay, HIDE_ABOVE_DAYS, PlanContext, paidDaysUntilBlock, paidNotice, readOnlyKey, transferOptionLabel, trialKey, usePlan, type PlanStatus } from './context';

/** Loads plan.status; the shell waits for it (a blocked company must never flash the app). No answer = as today. */
export function PlanProvider({ children, fallback = <Loading /> }: { children: ReactNode; fallback?: ReactNode }) {
  const q = useOp(planStatus, {});
  if (q.isPending) return fallback;
  return (
    <PlanContext.Provider value={q.isError ? null : (q.data ?? null)}>
      <RefusalToast />
      {children}
    </PlanContext.Provider>
  );
}

/** A write refused because the account is read-only: the strip's sentence in a toast, never a code. */
function RefusalToast() {
  const { t } = useTranslation('plan');
  const session = useSession();
  const toast = useToast();
  const sentence = t(readOnlyKey(usePlan()));
  const { onAccountRefused } = session;
  useEffect(
    () =>
      onAccountRefused((code) => {
        if (code === 'account_read_only') toast.warning(sentence);
      }),
    [onAccountRefused, toast, sentence],
  );
  return null;
}

/** Today in this browser, yyyy-mm-dd (the key of "hidden for the day"). */
export function todayKey(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

const isString = (v: unknown): v is string => typeof v === 'string';

/** `arrow`: the trial bar's nudging arrow after "Voir les offres" (the site's announcement bar); hidden from readers. */
function Links({ offers, contact, arrow = false }: { offers: boolean; contact: boolean; arrow?: boolean }) {
  const { t } = useTranslation('plan');
  const href = contact ? contactHref() : null;
  return (
    <>
      {offers && (
        <Link className="o-plan-strip__link" to="/abonnement">
          {t('links.offers')}
          {arrow && <ArrowRightIcon className="o-plan-strip__arrow" />}
        </Link>
      )}
      {offers && href && <span className="o-plan-strip__dot o-plan-strip__more" aria-hidden="true" />}
      {href && (
        <a className="o-plan-strip__link o-plan-strip__more" href={href} target="_blank" rel="noopener noreferrer">
          {t('links.contact')}
        </a>
      )}
    </>
  );
}

/** An amount or a reference inside a sentence: kept left-to-right so it never mirrors in Arabic text. */
const ltr = (s: string) => `\u2066${s}\u2069`;

type TransferLabel = 'transfer.amountLine' | 'transfer.optionQuarterly' | 'transfer.optionSemiannual' | 'transfer.optionYearly';
type TransferFigures = Pick<NonNullable<PlanStatus['subscription']>, 'amountTtcCentimes' | 'amountHtCentimes' | 'setupHtCentimes'>;

/** The server supplies the amount due. Preserve the old setup breakdown on historical records. */
function TransferTotal({ figures, label }: { figures: TransferFigures; label: TransferLabel }) {
  const { t } = useTranslation('plan');
  const { amountTtcCentimes, amountHtCentimes, setupHtCentimes } = figures;
  if (amountTtcCentimes === null || amountHtCentimes === null) return null;
  const setup = setupHtCentimes ?? 0;
  return (
    <>
      {t(label, { ttc: ltr(formatMoney(amountTtcCentimes)), ht: ltr(formatMoney(amountHtCentimes + setup)) })}
      {setup > 0 && <> {t('transfer.setupLine', { ht: ltr(formatMoney(setup)) })}</>}
    </>
  );
}

function TransferInstructions() {
  const { t } = useTranslation('plan');
  const plan = usePlan();
  const href = contactHref();
  const sub = plan?.subscription ?? null;
  // trial (before the first payment), or a paying company (the plan chosen says what to pay and with which reference)
  if (!plan?.isOwner || !(plan.state === 'trial' || (plan.state === 'active' && sub))) return null;
  // A stored quarterly amount remains visible for reference only. Only show payment instructions
  // for periods returned by the server, never infer a transfer from the catalogue.
  const options = sub?.nextOptions ?? [];
  const payable = options.flatMap((option) => {
    const label = transferOptionLabel(option.period);
    return label ? [{ option, label }] : [];
  });
  const historical = options.find((option) => option.period === 'quarterly');
  const closed = sub?.period === 'quarterly' || sub?.period === 'monthly' || sub?.monthlyClosed;
  if (sub && closed && !payable.length) {
    return (
      <details className="o-plan-transfer">
        <summary>{t(sub.period === 'quarterly' ? 'transfer.history' : 'transfer.method')}</summary>
        {sub.period === 'quarterly' && <p><TransferTotal figures={sub} label="transfer.optionQuarterly" /></p>}
        <p>{t('transfer.historyRef', { ref: ltr(sub.paymentRef) })}</p>
        <p>{t('transfer.historyNote')}</p>
        {href && <a href={href} target="_blank" rel="noopener noreferrer">{t('links.contact')}</a>}
      </details>
    );
  }
  const instructions = (
    <details className="o-plan-transfer">
      <summary>{t('transfer.method')}</summary>
      {sub && closed ? (
        <>
          <p data-testid="plan-monthly-ended">{t(sub.period === 'quarterly' ? 'transfer.quarterlyEnded' : 'transfer.monthlyEnded')}</p>
          <ul className="o-plan-transfer__options">
            {payable.map(({ option, label }) => (
              <li key={option.period}>
                <TransferTotal figures={option} label={label} />
              </li>
            ))}
          </ul>
          <p>{t('transfer.referenceLine', { ref: ltr(sub.paymentRef) })}</p>
          <p>{t('transfer.optionProof')}</p>
        </>
      ) : sub && sub.amountTtcCentimes !== null && sub.amountHtCentimes !== null ? (
        <>
          <p><strong>{t(sub.period === 'semiannual' ? 'transfer.sixMonths' : 'transfer.twelveMonths')}</strong></p>
          <p><TransferTotal figures={sub} label="transfer.amountLine" /></p>
          <p>{t('transfer.referenceLine', { ref: ltr(sub.paymentRef) })}</p>
        </>
      ) : null}
      {plan.subscriptionPayment
        ? <>
            <p>{t('transfer.holder')} {plan.subscriptionPayment.holder}</p>
            {plan.subscriptionPayment.bank && <p>{t('transfer.bank')} {plan.subscriptionPayment.bank}</p>}
            <p>{t('transfer.rib')} <bdi dir="ltr">{plan.subscriptionPayment.rib}</bdi></p>
          </>
        : <p>{t('transfer.missing')}</p>}
      <p>{t('transfer.proof')}</p>
      {href && <a href={href} target="_blank" rel="noopener noreferrer">{t('transfer.send')}</a>}
    </details>
  );
  if (!closed || !historical) return instructions;
  // A legacy price can accompany the new options. Keep it outside the bank instructions.
  return (
    <>
      {instructions}
      <details className="o-plan-history">
        <summary>{t('transfer.history')}</summary>
        <p><strong>{t('transfer.closed')}</strong> <TransferTotal figures={historical} label="transfer.optionQuarterly" /></p>
      </details>
    </>
  );
}

/** The trial and read-only notices above the navbar. */
export function PlanStrip() {
  const { t } = useTranslation('plan');
  const plan = usePlan();
  const [hiddenOn, setHiddenOn] = useState(() => readPref(`trialStrip.hiddenOn`, '', isString));
  const [paidHiddenOn, setPaidHiddenOn] = useState(() => readPref(`renewalStrip.hiddenOn`, '', isString));
  if (!plan) return null;
  if (plan.access === 'read_only') {
    const untilBlock = plan.state === 'trial' && plan.isOwner && plan.daysLeft !== null ? 30 + plan.daysLeft : plan.isOwner ? paidDaysUntilBlock(plan) : null;
    return (
      <div className="o-plan-strip" data-tone="read-only" data-owner-warning={plan.isOwner || undefined} role="status">
        <span className="o-plan-strip__text">{t(readOnlyKey(plan))}</span>
        {untilBlock !== null && untilBlock >= 1 && untilBlock <= 7 &&
          <span className="o-plan-strip__text">{t(untilBlock === 1 ? 'warning.tomorrowBlock' : 'warning.beforeBlock', { count: untilBlock })}</span>}
        <TransferInstructions />
        {plan.isOwner && <Links offers contact={false} />}
      </div>
    );
  }
  const paid = paidNotice(plan);
  if (paid) {
    // renewal in 10 days or less (may be hidden for the day above 3), or overdue inside the grace (always shown)
    const hideable = paid.kind === 'renewal' && !paid.urgent;
    if (hideable && paidHiddenOn === todayKey()) return null;
    return (
      <div className="o-plan-strip" data-tone={paid.kind === 'overdue' ? 'read-only' : 'renewal'} data-owner-warning={!hideable || undefined} role="status">
        <span className="o-plan-strip__text">
          {paid.kind === 'overdue'
            ? t('overdue.text', { paidUntil: ltr(frDay(paid.paidUntil)), graceUntil: ltr(frDay(paid.graceUntil)) })
            : paid.days === 0
              ? t('renewal.today', { date: ltr(frDay(paid.paidUntil)) })
              : t('renewal.days', { count: paid.days, date: ltr(frDay(paid.paidUntil)) })}
        </span>
        <TransferInstructions />
        <Links offers={false} contact />
        {hideable && (
          <button
            type="button"
            className="o-plan-strip__close"
            aria-label={t('trial.hide')}
            title={t('trial.hide')}
            onClick={() => {
              const today = todayKey();
              writePref(`renewalStrip.hiddenOn`, today);
              setPaidHiddenOn(today);
            }}
          >
            <CloseIcon />
          </button>
        )}
      </div>
    );
  }
  const trial = trialKey(plan);
  if (!trial) return null;
  const mayHide = trial.n > HIDE_ABOVE_DAYS;
  if (mayHide && hiddenOn === todayKey()) return null;
  return (
    <div className="o-plan-strip" data-tone="trial" data-owner-warning={!mayHide || undefined} role="status">
      <span className="o-plan-strip__text" title={t(trial.key, { count: trial.n })}>{t(trial.key, { count: trial.n })}</span>
      {!mayHide && <TransferInstructions />}
      <Links offers contact arrow />
      {mayHide && (
        <button
          type="button"
          className="o-plan-strip__close"
          aria-label={t('trial.hide')}
          title={t('trial.hide')}
          onClick={() => {
            const today = todayKey();
            writePref(`trialStrip.hiddenOn`, today);
            setHiddenOn(today);
          }}
        >
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

/** Blocked: this page instead of the shell. Owner: offers, contact, sign out; others: "voyez le patron", sign out. */
export function LockPage({ guideLink }: { guideLink?: ReactNode }) {
  const { t } = useTranslation('plan');
  const plan = usePlan();
  const session = useSession();
  const href = contactHref();
  return (
    <main className="o-plan-lock">
      <div className="o-plan-lock__card" role="alert">
        <LockIcon className="o-plan-lock__icon" />
        <h1 className="o-plan-lock__title">{t(plan?.state === 'active' ? 'blockedPaid.title' : 'blocked.title')}</h1>
        {!plan?.isOwner && <p className="o-plan-lock__text">{t('blocked.other')}</p>}
        <div className="o-plan-lock__actions">
          {plan?.isOwner && (
            <Link className="o-btn o-btn--primary" to="/abonnement">
              {t('links.offers')}
            </Link>
          )}
          {plan?.isOwner && href && (
            <a className="o-btn o-btn--secondary" href={href} target="_blank" rel="noopener noreferrer">
              {t('links.contact')}
            </a>
          )}
          <TransferInstructions />
          {guideLink}
          <button type="button" className="o-btn o-btn--secondary" onClick={() => void session.logout()}>
            {t('links.logout')}
          </button>
        </div>
      </div>
    </main>
  );
}

const SubscriptionLayout = lazy(() => import('./SubscriptionLayout'));

export function SubscriptionPage() {
  return (
    <Suspense fallback={<Loading rows={6} />}>
      <SubscriptionLayout>
        <TransferInstructions />
      </SubscriptionLayout>
    </Suspense>
  );
}
