import { PRICING_TIERS, TOPUP_PACKS, type AiCreditStatus } from '@erp/contract';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber0 } from '../i18n/format';
import { catalogueAmount, PlanContact } from './PlanControls';
import './credit-choices.css';

interface Choice {
  id: string;
  name: string;
  allowance: string;
  price: string;
}

/** Restrict the public catalogue to the packs available to this company. */
export function CreditPacks({ available }: { available: AiCreditStatus['topupPacks'] }) {
  const { t } = useTranslation('plan');
  const items = TOPUP_PACKS.filter((pack) => available.some(({ id }) => id === pack.id)).map((pack) => ({
    id: pack.id,
    name: t(`pricing.${pack.id}`),
    allowance: t('pricing.extra', { credits: `\u2066+${formatNumber0(pack.credits)}\u2069` }),
    price: t('pricing.packPrice', { price: catalogueAmount(pack.priceHtDh) }),
  }));
  return <CreditChoices title={t('pricing.packs')} items={items} />;
}

export function CreditUpgrades({ tiers }: { tiers: AiCreditStatus['upgradeOptions'] }) {
  const { t } = useTranslation('plan');
  const items = tiers.map((id) => ({
    id,
    name: id === 'basic' ? t('pricing.basic') : t(`offers.tier.${id}`),
    allowance: t('pricing.allowance', { credits: formatNumber0(PRICING_TIERS[id].baseCredits) }),
    price: `${catalogueAmount(PRICING_TIERS[id].monthlyHtDh)} ${t('pricing.monthUnit')}`,
  }));
  return <CreditChoices title={t('credits.upgrades')} items={items} />;
}

/** Both the subscription page and the refusal dialog show the options returned for this company. */
export function CreditChoices({ title, items }: { title: string; items: readonly Choice[] }) {
  const label = useId();
  if (!items.length) return null;
  return (
    <section className="mo-credit-choices" aria-labelledby={label}>
      <h2 id={label}>{title}</h2>
      <ul>
        {items.map(({ id, name, allowance, price }) => (
          <li key={id}>
            <div>
              <strong>{name}</strong>
              <span>{allowance}</span>
            </div>
            <b>{price}</b>
            <PlanContact name={name} />
          </li>
        ))}
      </ul>
    </section>
  );
}
