// "À voir aujourd'hui" at the top of the assistant's empty state (1634): the same short list as the morning alert, each line opens
// its screen. A part without the right, or at zero, has no line; nothing to see = no list.
import { assistantAlertsToday } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../api/query';
import { phoneState } from '../pwa/push';
import { ArrowRightIcon, ClockIcon, InvoiceIcon, LayersIcon, PaperclipIcon } from '../views/icons';
import { BellIcon } from '../views/icons-shell';
import { anyChoice } from './phone-alerts';
import { WarnIcon } from './UsageMeter';

/** The screens of the home tiles with the same figures (apps/accueil/logic.ts TARGETS; a test keeps them equal), and the
 *  finance agent's warnings (1636), first: they may be a mistake or a loss. */
export const TODAY = [
  ['warnings', '/a/comptabilite/alertes-finance', <WarnIcon key="i" />],
  ['late', '/a/comptabilite/factures?f=unpaid', <InvoiceIcon key="i" />],
  ['deadlines', '/a/marches/echeances', <ClockIcon key="i" />],
  ['stock', '/a/inventaire/reassort', <LayersIcon key="i" />],
  ['papers', '/a/documents/pieces?f=expiring,expired', <PaperclipIcon key="i" />],
] as const;

export function Today({ onLink }: { onLink: () => void }) {
  const { t } = useTranslation('assistant');
  const q = useOp(assistantAlertsToday, {}, { retry: false });
  const rows = TODAY.map(([part, to, icon]) => ({ part, to, icon, n: q.data?.[part] ?? 0 })).filter((r) => r.n > 0);
  if (!q.data || rows.length === 0) return null;
  return (
    <section className="mo-asst-today" aria-label={t('today.title')}>
      <h3 className="mo-asst-today__title">{t('today.title')}</h3>
      <ul>
        {rows.map((r) => (
          <li key={r.part}>
            <Link className="mo-asst-today__row" to={r.to} onClick={onLink}>
              {r.icon}
              <span>{t(`today.${r.part}`)}</span>
              <bdi dir="ltr" className="mo-asst-today__n">{r.n}</bdi>
              <ArrowRightIcon className="mo-asst-link__arrow" />
            </Link>
          </li>
        ))}
      </ul>
      {!anyChoice() && phoneState(false) !== 'none' && (
        <Link className="mo-asst-today__more" to="/profil" onClick={onLink}>
          <BellIcon />
          {t('today.alerts')}
        </Link>
      )}
    </section>
  );
}
