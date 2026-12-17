import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { CURRENCY_LABEL, formatNumber0 } from '../i18n/format';
import { ChatIcon } from '../views/icons-shell';
import { contactHref } from './contact';

/** Catalogue amounts already arrive in whole dirhams. No invoice or tax arithmetic on this screen. */
export const catalogueAmount = (amount: number) => `\u2066${formatNumber0(amount)}\u00a0${CURRENCY_LABEL}\u2069`;

export function PlanContact({ name, offer = false }: { name: string; offer?: boolean }) {
  const { t } = useTranslation('plan');
  const href = contactHref();
  if (!href) return null;
  return (
    <a
      className={offer ? 'o-btn o-btn--primary o-offer__button' : 'o-btn o-btn--secondary o-credit-contact'}
      href={href}
      aria-label={t('pricing.contactFor', { name })}
      target="_blank"
      rel="noopener noreferrer"
    >
      <ChatIcon />{t('links.contact')}
    </a>
  );
}

export type BillingTerm = 'monthly' | 'semiannual' | 'yearly';

/** This choice only changes which catalogue figures are visible. */
export function BillingPeriod({ period, onChange, freeMonths }: {
  period: BillingTerm;
  onChange: (period: BillingTerm) => void;
  freeMonths: number;
}) {
  const { t } = useTranslation('plan');
  return (
    <div className="o-offers__period" role="group" aria-label={t('pricing.period')}>
      <button type="button" aria-pressed={period === 'monthly'} onClick={() => onChange('monthly')}>{t('pricing.monthly')}</button>
      <button type="button" aria-pressed={period === 'semiannual'} onClick={() => onChange('semiannual')}>{t('pricing.semiannual')}</button>
      <button type="button" aria-pressed={period === 'yearly'} onClick={() => onChange('yearly')}>
        {t('pricing.annual')}
        <span>{t('pricing.free', { months: freeMonths })}</span>
      </button>
    </div>
  );
}

/** Credit links also work on a direct visit, when the lazy route mounts after the browser resolves the hash. */
export function OfferAnchor({ id, className, children }: {
  id: 'recharges' | 'formules';
  className: string;
  children: ReactNode;
}) {
  const target = useRef<HTMLDivElement>(null);
  const { hash, key } = useLocation();
  useEffect(() => {
    if (hash !== '#' + id) return;
    target.current?.focus({ preventScroll: true });
    target.current?.scrollIntoView?.({ block: 'start' });
  }, [hash, key, id]);
  return <div id={id} ref={target} className={className} tabIndex={-1}>{children}</div>;
}
