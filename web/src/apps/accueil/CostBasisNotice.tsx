// 0727 (GA-01 phase 1): the owner of a company whose stock is valued TTC while it charges VAT on its sales is
// told so on Accueil (me.company: costBasis 'ttc' + costBasisStatus.vatOnSales). It probably recovers VAT, so its
// stock value, costs and margins carry that VAT. Owner only (the one who can act); a link to the "TVA sur les
// achats" block of Comptabilité > Paramètres. "J'ai compris" hides it in this browser for 30 days (lib/prefs.ts
// keeps the day only), then it comes back while the cause stays. The same warning stays in the block itself.
import type { meCompany, OpOutput } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { readPref, writePref } from '../../lib/prefs';

/** The screen preference key (lib/prefs.ts; written out at each call, as no-token-storage.test.ts reads them). */
export const COST_BASIS_PREF = 'owner.costBasis.hiddenOn';
/** Days the notice stays hidden after "J'ai compris". */
export const COST_BASIS_HIDE_DAYS = 30;

const isString = (v: unknown): v is string => typeof v === 'string';
/** Today in Casablanca, YYYY-MM-DD. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(new Date());

/** Whole days from `from` to `to` (both YYYY-MM-DD); NaN on a broken value. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Pure: is the notice due? Owner, TTC basis, VAT on sales, and not hidden in the last 30 days. */
export function costBasisNoticeDue(c: OpOutput<typeof meCompany> | undefined, hiddenOn: string, day: string): boolean {
  if (!c || !c.isOwner || c.costBasis !== 'ttc' || !c.costBasisStatus.vatOnSales) return false;
  if (!hiddenOn) return true;
  const gap = daysBetween(hiddenOn, day);
  return Number.isNaN(gap) || gap < 0 || gap >= COST_BASIS_HIDE_DAYS;
}

export function CostBasisNotice({ company, settingsPath }: { company: OpOutput<typeof meCompany> | undefined; settingsPath: string | null }) {
  const { t } = useTranslation('accueil');
  const [hiddenOn, setHiddenOn] = useState(() => readPref(`owner.costBasis.hiddenOn`, '', isString));
  if (!costBasisNoticeDue(company, hiddenOn, today())) return null;
  return (
    <section className="design-strip o-accueil__cost-basis" data-warn="" aria-labelledby="o-accueil-cost-basis">
      <div>
        <h2 id="o-accueil-cost-basis" className="o-accueil__cost-basis-title">
          {t('costBasisNotice.title')}
        </h2>
        <p className="o-accueil__cost-basis-text">{t('costBasisNotice.text')}</p>
      </div>
      <div className="o-accueil__cost-basis-actions">
        {settingsPath && (
          <Link className="o-btn o-btn--primary" to={settingsPath}>
            {t('costBasisNotice.open')}
          </Link>
        )}
        <button
          type="button"
          className="o-btn o-btn--secondary"
          onClick={() => {
            const day = today();
            writePref(`owner.costBasis.hiddenOn`, day);
            setHiddenOn(day);
          }}
        >
          {t('costBasisNotice.dismiss')}
        </button>
      </div>
    </section>
  );
}
