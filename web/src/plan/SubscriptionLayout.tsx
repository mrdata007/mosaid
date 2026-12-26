import {
  AI_ACTION_CREDITS, FEATURED_TIER, PaidPricingTier, PRICING_TERMS, PRICING_TIERS, PlanInvoicePdfAnswer,
  aiCreditsStatus, planStatus, type AiCreditStatus,
} from '@erp/contract';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { request } from '../api/client';
import { useOp } from '../api/query';
import { useSession } from '../auth/session';
import { formatMoney, formatNumber0 } from '../i18n/format';
import { ArrowStartIcon, CheckIcon, DownloadIcon } from '../views/icons';
import { contactHref } from './contact';
import { Loading } from '../views/states/states';
import { CreditBalance } from './CreditMeter';
import { CreditPacks } from './CreditChoices';
import { LockedFeature } from './LockedFeature';
import { BillingPeriod, OfferAnchor, PlanContact, catalogueAmount, type BillingTerm } from './PlanControls';
import { frDay, usePlan } from './context';
import '../views/bureau/bureau.css';
import './subscription.css';

/** An amount or a reference inside a sentence: kept left-to-right so it never mirrors in Arabic text. */
const ltr = (s: string) => `\u2066${s}\u2069`;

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
              <div className="o-invoices__reference">
                <bdi className="o-invoices__number" dir="ltr">{ltr(inv.invoiceNumber)}</bdi>
                <span>{t('invoices.issued', { date: ltr(frDay(inv.invoiceDate)) })}</span>
              </div>
              <span>{t('invoices.period', { from: ltr(frDay(inv.periodStart)), to: ltr(frDay(inv.periodEnd)) })}</span>
              <strong className="o-invoices__total">{t('invoices.total', { ttc: ltr(formatMoney(inv.ttcCentimes)) })}</strong>
              <button
                type="button"
                className="o-btn o-btn--secondary"
                disabled={busy !== null}
                aria-busy={busy === inv.id}
                aria-label={t('invoices.downloadFor', { number: inv.invoiceNumber })}
                onClick={() => void download(inv.id)}
              >
                <DownloadIcon /> {t('invoices.download')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {failed && <p className="o-invoices__error" role="alert">{t('invoices.error')}</p>}
    </section>
  );
}

type PaidTier = AiCreditStatus['upgradeOptions'][number];

function useTierName() {
  const { t } = useTranslation('plan');
  return (tier: AiCreditStatus['currentTier']) => {
    if (tier === 'trial') return t('pricing.trialName');
    if (tier === 'basic') return t('pricing.basic');
    return t(`offers.tier.${tier}`);
  };
}

function OfferCard({ tier, current, period }: { tier: PaidTier; current: boolean; period: BillingTerm }) {
  const { t } = useTranslation('plan');
  const name = useTierName()(tier);
  const offer = PRICING_TIERS[tier];
  const price = period === 'yearly' ? offer.effectiveMonthlyHtDh : offer.monthlyHtDh;
  const users = offer.maxLogins === null
    ? t('pricing.unlimited')
    : t(tier === 'basic' ? 'pricing.usersBasic' : 'pricing.usersPro', { max: offer.maxLogins });
  return (
    <article className="o-offer" data-card={tier} data-current={current || undefined} aria-labelledby={`offer-${tier}`}>
      <div className="o-offer__head">
        <h2 className="o-offer__name" id={`offer-${tier}`}>{name}</h2>
        {tier === FEATURED_TIER && <span className="o-offer__featured">{t('pricing.featured')}</span>}
        {current && <p className="o-offer__current"><CheckIcon /> {t('offers.current')}</p>}
      </div>
      <div className="o-offer__rate">
        <p className="o-offer__price">
          <strong dir="ltr">{catalogueAmount(price)}</strong> <span>{t('pricing.monthUnit')}</span>
        </p>
        <p className="o-offer__ht">
          {period === 'semiannual'
            ? t('pricing.semiannualNote')
            : t(period === 'yearly' ? 'pricing.annualTotal' : 'pricing.annualAlternative', { price: catalogueAmount(offer.annualHtDh) })}
        </p>
      </div>
      <PlanContact offer name={name} />
      <ul className="o-offer__included">
        <li><CheckIcon /> {users}</li>
        <li><CheckIcon /> {t('pricing.allowance', { credits: formatNumber0(offer.baseCredits) })}</li>
        <li><CheckIcon /> {t('pricing.standard')}</li>
        <li>{offer.multiUserRolesAllowed ? <><CheckIcon /> {t('pricing.roles')}</> : <LockedFeature label={t('pricing.roles')} />}</li>
        <li>{offer.xhighAllowed ? <><CheckIcon /> {t('pricing.deep')}</> : <LockedFeature label={t('pricing.deep')} />}</li>
        {tier === 'marches' && <li><CheckIcon /> {t('pricing.markets')}</li>}
      </ul>
    </article>
  );
}

/** Keep the comparison layout and its styles off the first load of every other page. */
export default function SubscriptionLayout({ children, standalone }: { children: ReactNode; standalone?: boolean }) {
  // inside the shell the shell's <main> is the page's one main region; a blocked company has no shell
  const Root = standalone ? 'main' : 'div';
  const { t } = useTranslation('plan');
  const plan = usePlan();
  const href = contactHref();
  const tierName = useTierName();
  const [period, setPeriod] = useState<BillingTerm>('monthly');
  const availability = useOp(planStatus, {}, { enabled: false });
  const showCredits = !!plan?.isOwner && plan.access !== 'blocked';
  const credits = useOp(aiCreditsStatus, {}, { enabled: showCredits, retry: false });
  const status = showCredits ? credits.data : undefined;
  const hasOffers = !!plan?.offers?.tiers.length;
  const current = plan?.state === 'active' ? status?.currentTier : undefined;
  return (
    <Root className="o-offers" data-bureau="offers">
      <div className="o-offers__head">
        <h1 className="o-offers__title">{t('offers.title')}</h1>
        <Link className="o-offers__back" to="/">
          <ArrowStartIcon /> {t('offers.back')}
        </Link>
      </div>
      {hasOffers && (
        <div className="o-offers__overview">
          <div className="o-offers__context">
            <strong>
              {plan?.state === 'trial'
                ? t('pricing.trial', { days: PRICING_TERMS.trialDays, credits: formatNumber0(PRICING_TIERS.trial.baseCredits) })
                : current ? t('pricing.current', { name: tierName(current) }) : t('pricing.account')}
            </strong>
            <p>{t('pricing.transfer')}</p>
          </div>
          {showCredits && (status ? (
            <CreditBalance status={status} canManage />
          ) : (
            <div className="o-offers__usage" aria-busy={credits.isFetching}>
              {credits.isPending ? <Loading rows={1} /> : (
                <>
                  <span role="status">{t('credits.unavailable')}</span>
                  <button className="o-btn o-btn--secondary" type="button" disabled={credits.isFetching} onClick={() => void credits.refetch()}>
                    {t('retryOffers')}
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {hasOffers ? (
        <>
          <OfferAnchor id="formules" className="o-offers__toolbar">
            <h2>{t('pricing.compare')}</h2>
            <BillingPeriod period={period} onChange={setPeriod} freeMonths={PRICING_TERMS.annualFreeMonths} />
          </OfferAnchor>
          <div className="o-offers__cards">
            {PaidPricingTier.options.map((tier) => (
              <OfferCard key={tier} tier={tier} current={current === tier} period={period} />
            ))}
          </div>
          <ul className="o-offers__terms">
            <li>{t('pricing.vat', { percent: PRICING_TERMS.vatPercent })}</li>
            <li>{t('pricing.freeSetup')}</li>
            <li>{t('pricing.deepCost', { credits: AI_ACTION_CREDITS.xhigh })}</li>
          </ul>
        </>
      ) : (
        <section className="o-offers__empty" aria-busy={availability.isFetching}>
          <p role="status">{t('offers.unavailable')}</p>
          {href && <a className="o-btn o-btn--primary" href={href} target="_blank" rel="noopener noreferrer">{t('links.contact')}</a>}
          <button className="o-btn o-btn--secondary" type="button" disabled={availability.isFetching} onClick={() => void availability.refetch()}>{t('retryOffers')}</button>
        </section>
      )}
      {children}
      {status && status.topupPacks.length > 0 && (
        <OfferAnchor id="recharges" className="o-offers__packs">
          <CreditPacks available={status.topupPacks} />
        </OfferAnchor>
      )}
      <InvoicesList />
    </Root>
  );
}
