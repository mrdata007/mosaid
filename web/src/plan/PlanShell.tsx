// The company's plan in the shell (plan 4b Brief T, web part): plan.status is read once with the session and
// again after any account_* refusal (session.onAccountRefused). Gold strip = the owner's trial days; red strip
// = read-only, for everyone; lock page = blocked (replaces the shell; /abonnement stays reachable).
// Plain Mosaid wording; colours provisional (J01-06 / J01b screenshots, not measured).
import { PlanInvoicePdfAnswer, planStatus } from '@erp/contract';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { request } from '../api/client';
import { useOp } from '../api/query';
import { useSession } from '../auth/session';
import { readPref, writePref } from '../lib/prefs';
import { CloseIcon, LockIcon } from '../views/icons-shell';
import { Loading, useToast } from '../views/states/states';
import { contactHref } from './contact';
import { formatMoney } from '../i18n/format';
import { frDay, HIDE_ABOVE_DAYS, PlanContext, paidDaysUntilBlock, paidNotice, readOnlyKey, trialKey, usePlan } from './context';

/** Loads plan.status; the shell waits for it (a blocked company must never flash the app). No answer = as today. */
export function PlanProvider({ children }: { children: ReactNode }) {
  const q = useOp(planStatus, {});
  if (q.isPending) return <Loading />;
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

function Links({ offers, contact }: { offers: boolean; contact: boolean }) {
  const { t } = useTranslation('plan');
  const href = contact ? contactHref() : null;
  return (
    <>
      {offers && (
        <Link className="o-plan-strip__link" to="/abonnement">
          {t('links.offers')}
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

function TransferInstructions() {
  const { t } = useTranslation('plan');
  const plan = usePlan();
  const href = contactHref();
  const sub = plan?.subscription ?? null;
  // trial (before the first payment), or a paying company (the plan chosen says what to pay and with which reference)
  if (!plan?.isOwner || !(plan.state === 'trial' || (plan.state === 'active' && sub))) return null;
  return (
    <details className="o-plan-transfer">
      <summary>{t('transfer.method')}</summary>
      {sub && sub.monthlyClosed && sub.nextOptions && sub.nextOptions.length > 0 ? (
        // review C of #646: an old monthly choice takes no payment. Never its monthly amount: the next payment, semiannual or
        // yearly, with the database's figures (the very amounts staff can record), and the reference a new choice gets.
        <>
          <p data-testid="plan-monthly-ended">{t('transfer.monthlyEnded')}</p>
          <ul className="o-plan-transfer__options">
            {sub.nextOptions.filter(o => o.period === 'semiannual' || o.period === 'yearly').map((o) => (
              <li key={o.period}>
                {t(o.period === 'yearly' ? 'transfer.optionYearly' : 'transfer.optionSemiannual', {
                  ttc: ltr(formatMoney(o.amountTtcCentimes)),
                  ht: ltr(formatMoney(o.amountHtCentimes + o.setupHtCentimes)),
                })}
                {o.setupHtCentimes > 0 && <> {t('transfer.setupLine', { ht: ltr(formatMoney(o.setupHtCentimes)) })}</>}
              </li>
            ))}
          </ul>
          <p>{t('transfer.referenceLine', { ref: ltr(sub.paymentRef) })}</p>
          <p>{t('transfer.optionProof')}</p>
        </>
      ) : sub && sub.amountTtcCentimes !== null && sub.amountHtCentimes !== null ? (
        <>
          <p>{t('transfer.amountLine', { ttc: ltr(formatMoney(sub.amountTtcCentimes)), ht: ltr(formatMoney(sub.amountHtCentimes + (sub.setupHtCentimes ?? 0))) })}</p>
          {(sub.setupHtCentimes ?? 0) > 0 && <p>{t('transfer.setupLine', { ht: ltr(formatMoney(sub.setupHtCentimes ?? 0)) })}</p>}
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
      <div className="o-plan-strip" data-tone={paid.kind === 'overdue' ? 'read-only' : 'trial'} data-owner-warning={!hideable || undefined} role="status">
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
      <Links offers contact />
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

/** Saves the PDF the server sent ("FAC-2026-0001.pdf"). A download is not a popup. */
function savePdf(answer: { fileName: string; pdfBase64: string }): void {
  const raw = atob(answer.pdfBase64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = answer.fileName;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The owner's RISMA invoices (1455): one line each, one button to download the PDF. Owner only (the list is empty for others). */
function InvoicesList() {
  const { t } = useTranslation('plan');
  const plan = usePlan();
  const session = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  if (!plan?.isOwner) return null;
  const invoices = plan.invoices ?? [];
  async function download(id: string) {
    if (busy) return;
    setBusy(id);
    setFailed(false);
    try {
      savePdf(await request(() => session.transport.post(`/v1/plan/invoices/${id}/pdf`, {}), PlanInvoicePdfAnswer, false));
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  }
  return (
    <section className="o-invoices" aria-labelledby="o-invoices-title">
      <h2 className="o-invoices__title" id="o-invoices-title">{t('invoices.title')}</h2>
      {invoices.length === 0 ? (
        <p className="o-invoices__empty">{t('invoices.empty')}</p>
      ) : (
        <ul className="o-invoices__list">
          {invoices.map((inv) => (
            <li key={inv.id} className="o-invoices__row">
              <span className="o-invoices__number">{ltr(inv.invoiceNumber)}</span>
              <span>{t('invoices.period', { from: ltr(frDay(inv.periodStart)), to: ltr(frDay(inv.periodEnd)) })}</span>
              <span>{t('invoices.total', { ttc: ltr(formatMoney(inv.ttcCentimes)) })}</span>
              <button
                type="button"
                className="o-btn o-btn--secondary"
                disabled={busy !== null}
                aria-label={t('invoices.downloadFor', { number: inv.invoiceNumber })}
                onClick={() => void download(inv.id)}
              >
                {t('invoices.download')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {failed && <p className="o-invoices__error" role="alert">{t('invoices.error')}</p>}
    </section>
  );
}

/**
 * /abonnement: one card per plan of the price grid (plan.status offers: the grid's own names and prices). The TTC price is the
 * big figure (the amount to pay: RISMA invoices at 20 % VAT), HT and VAT under it; per six months, and per year (12 months for the
 * price of 10), the one-time setup fee (1518: first quarterly invoice only, waived with a yearly one; shown while the company has
 * never paid), and the terms (semiannual or yearly in advance, bank transfer only). "Nous contacter" opens the WhatsApp link of the build config (hidden when not configured). The owner also sees
 * the RISMA invoices to download. Mosaid layer: no reference, no gate.
 */
export function SubscriptionPage() {
  const { t, i18n } = useTranslation('plan');
  const plan = usePlan();
  const href = contactHref();
  const availability = useOp(planStatus, {}, { enabled: false });
  const offers = plan?.offers;
  const arabic = i18n.language.startsWith('ar');
  return (
    <main className="o-offers">
      <div className="o-offers__head">
        <h1 className="o-offers__title">{t('offers.title')}</h1>
        <Link className="o-offers__back" to="/">
          {t('offers.back')}
        </Link>
      </div>
      <TransferInstructions />
      {offers && offers.tiers.length > 0 ? (
        <div className="o-offers__cards">
          {offers.tiers.map((o) => {
            const vat = ltr(`${offers.vatBp / 100} %`);
            const isCurrent = plan?.tier === o.tier;
            return (
              <article key={o.tier} className="o-offer" data-card={o.tier} data-current={isCurrent || undefined} aria-labelledby={`offer-${o.tier}`}>
                <h2 className="o-offer__name" id={`offer-${o.tier}`}>
                  {arabic ? t(`offers.tier.${o.tier}`) : o.label}
                </h2>
                {isCurrent && <p className="o-offer__current">{t('offers.current')}</p>}
                <p className="o-offer__price">
                  <strong>{ltr(formatMoney(o.quarterlyTtcCentimes * 2))}</strong> {t('offers.perSixMonthsTtc')}
                </p>
                <p className="o-offer__ht">{t('offers.htLine', { ht: ltr(formatMoney(o.quarterlyHtCentimes * 2)), vat })}</p>
                <p className="o-offer__year">
                  {t('offers.yearLine', { ttc: ltr(formatMoney(o.yearlyTtcCentimes)), ht: ltr(formatMoney(o.yearlyHtCentimes)) })}
                </p>
                {(o.setupHtCentimes ?? 0) > 0 && (
                  <p className="o-offer__setup">
                    {offers.setupDue
                      ? t('offers.setupLine', { ht: ltr(formatMoney(o.setupHtCentimes)), ttc: ltr(formatMoney(o.setupTtcCentimes)) })
                      : t('offers.setupDone')}
                  </p>
                )}
                <ul className="o-offer__included">
                  {o.maxLogins !== null && <li>{t('offers.logins', { count: o.maxLogins })}</li>}
                  <li>{t('offers.aiDocs', { count: o.monthlyAiDocs })}</li>
                </ul>
                {href && (
                  <a className={`o-btn ${isCurrent ? 'o-btn--secondary' : 'o-btn--primary'} o-offer__button`} href={href} target="_blank" rel="noopener noreferrer">
                    {t('links.contact')}
                  </a>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        <section className="o-offers__empty">
          <p>{t('offers.unavailable')}</p>
          {href && <a className="o-btn o-btn--primary" href={href} target="_blank" rel="noopener noreferrer">{t('links.contact')}</a>}
          <button className="o-btn o-btn--secondary" type="button" disabled={availability.isFetching} onClick={() => void availability.refetch()}>{t('retryOffers')}</button>
        </section>
      )}
      {offers && offers.tiers.length > 0 && (
        <ul className="o-offers__terms">
          <li>{t('offers.terms.periods')}</li>
          <li>{t('offers.terms.transfer')}</li>
          {offers.setupDue && <li>{t('offers.terms.setup')}</li>}
        </ul>
      )}
      <InvoicesList />
    </main>
  );
}
