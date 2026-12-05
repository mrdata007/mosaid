// Accueil tiles of the Calculateur de devis (architecture 2026-12-05 v2, 9.2 « Accueil / dashboards », phase 2d): the
// calculations still open, the quotes waiting for an answer and the win rate (won / decided, by count and, for the person
// who may see prices, by amount). One read (calc.stats), computed by the database at read time: nothing is stored twice.
// Counts for calc.use; amounts only when the server sends them (calc.price): a null amount is never drawn, never a 0.
// Margins come later (phase 3); « à chiffrer » is left out (no such field exists). These figures are never handed to
// Mosaid IA (the page context names the screen only). Nothing at all while the company has no calculation.
import { calcStats } from '@erp/contract';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { formatNumber0 } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { usePermissions, useShellConfig } from '../../shell/context';
import { ClockIcon, LayersIcon, StarIcon } from '../../views/icons';
import { FitText } from './Fit';
import { targetUrl } from './logic';

/** 6667 -> « 67 % »: the rate in whole percent. */
export const percent = (bp: number) => `${formatNumber0(Math.round(bp / 100))} %`;

export function CalcTiles() {
  const { t } = useTranslation('accueil');
  const granted = usePermissions();
  const { apps } = useShellConfig();
  const allowed = granted.has('calc.use');
  const stats = useOp(calcStats, {}, { enabled: allowed, retry: false });
  if (!allowed || !stats.data || stats.data.total === 0) return null;
  const s = stats.data;
  const to = targetUrl(apps, granted, { app: 'calculateur', action: 'calculs' });
  const cell = (id: string, icon: ReactNode, title: string, big: string, lines: ReactNode[]) => {
    const inner = (
      <>
        <span className="o-accueil__head">
          <span className="o-accueil__icon" aria-hidden="true">
            {icon}
          </span>
          <span className="o-accueil__title">{title}</span>
        </span>
        <span className="o-accueil__big">
          <FitText text={big} />
        </span>
        {lines.length > 0 && <ul className="o-accueil__lines">{lines}</ul>}
      </>
    );
    return (
      <li key={id} className="o-accueil__cell" data-tile={id}>
        {to ? (
          <Link className="o-accueil__tile" to={to}>
            {inner}
          </Link>
        ) : (
          <div className="o-accueil__tile" data-static="">
            {inner}
          </div>
        )}
      </li>
    );
  };
  const lineOf = (key: string, text: string, amount?: number | null) => (
    <li key={key} className="o-accueil__line" data-line={key}>
      <span>{text}</span>
      {amount !== undefined && amount !== null && (
        <span className="o-accueil__amount">
          <Money centimes={amount} />
        </span>
      )}
    </li>
  );
  return (
    <ul className="o-accueil__grid" data-calc-tiles="" aria-label={t('calcTiles.title')}>
      {cell('calcOpen', <LayersIcon />, t('calcTiles.open'), formatNumber0(s.openCount), [])}
      {cell('calcWaiting', <ClockIcon />, t('calcTiles.waiting'), formatNumber0(s.waitingCount), s.waitingCentimes !== null ? [lineOf('waitingAmount', t('calcTiles.waitingAmount'), s.waitingCentimes)] : [])}
      {s.winRateBp !== null &&
        cell('calcWinRate', <StarIcon />, t('calcTiles.winRate'), percent(s.winRateBp), [
          lineOf('winWindow', t('calcTiles.winWindow', { months: s.windowMonths })),
          lineOf('winCount', t('calcTiles.winCount', { won: s.wonCount, decided: s.decidedCount })),
          ...(s.winRateAmountBp !== null ? [lineOf('winAmount', t('calcTiles.winAmount', { rate: percent(s.winRateAmountBp) }), s.wonCentimes)] : []),
        ])}
    </ul>
  );
}
