// Accueil figures of the Calculateur de devis (architecture 2026-12-05 v2, 9.2 « Accueil / dashboards », phase 2d): the
// calculations still open, the quotes waiting for an answer and the win rate (won / decided, by count and, for the person
// who may see prices, by amount). One read (calc.stats), computed by the database at read time: nothing is stored twice.
// Counts for calc.use; amounts only when the server sends them (calc.price): a null amount is never drawn, never a 0.
// Margins come later (phase 3); « à chiffrer » is left out (no such field exists). These figures are never handed to
// Mosaid IA (the page context names the screen only). Nothing at all while the company has no calculation.
// 2026-12-17 (option A): one card with three numbers under « Calculateur de devis »; each number opens the calculator,
// its detail lines (amount, window, won / decided) sit behind its "i".
import { calcStats } from '@erp/contract';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { formatNumber0, isolated } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { usePermissions, useShellConfig } from '../../shell/context';
import { Hint } from './Hint';
import { targetUrl } from './logic';

/** 6667 -> « 67 % »: the rate in whole percent. */
export const percent = (bp: number) => isolated(`${formatNumber0(Math.round(bp / 100))} %`);

export function CalcTiles() {
  const { t } = useTranslation('accueil');
  const granted = usePermissions();
  const { apps } = useShellConfig();
  const allowed = granted.has('calc.use');
  const stats = useOp(calcStats, {}, { enabled: allowed, retry: false });
  if (!allowed || !stats.data || stats.data.total === 0) return null;
  const s = stats.data;
  const to = targetUrl(apps, granted, { app: 'calculateur', action: 'calculs' });
  const cell = (id: string, title: string, big: string, lines: ReactNode[]) => {
    const inner = (
      <>
        <strong className="o-accueil__big">{big}</strong>
        <span className="o-home-stat__label">{title}</span>
      </>
    );
    return (
      <li key={id} className="o-home-stat" data-tile={id}>
        {to ? (
          <Link className="o-home-stat__link" to={to}>
            {inner}
          </Link>
        ) : (
          <div className="o-home-stat__link">{inner}</div>
        )}
        {lines.length > 0 && <Hint label={title}>{lines}</Hint>}
      </li>
    );
  };
  const lineOf = (key: string, text: string, amount?: number | null) => (
    <p key={key} className="o-home-hint__line" data-line={key}>
      <span>{text}</span>
      {amount !== undefined && amount !== null && <Money centimes={amount} />}
    </p>
  );
  return (
    <section className="o-home-panel o-home-calc" data-calc-tiles="" aria-label={t('calcTiles.title')}>
      <h3>{t('calcTiles.title')}</h3>
      <ul>
        {cell('calcOpen', t('calcTiles.open'), formatNumber0(s.openCount), [])}
        {cell('calcWaiting', t('calcTiles.waiting'), formatNumber0(s.waitingCount), s.waitingCentimes !== null ? [lineOf('waitingAmount', t('calcTiles.waitingAmount'), s.waitingCentimes)] : [])}
        {s.winRateBp !== null &&
          cell('calcWinRate', t('calcTiles.winRate'), percent(s.winRateBp), [
            lineOf('winWindow', t('calcTiles.winWindow', { months: s.windowMonths })),
            lineOf('winCount', t('calcTiles.winCount', { won: t('calcTiles.won', { count: s.wonCount }), decided: t('calcTiles.decided', { count: s.decidedCount }) })),
            ...(s.winRateAmountBp !== null ? [lineOf('winAmount', t('calcTiles.winAmount', { rate: percent(s.winRateAmountBp) }), s.wonCentimes)] : []),
          ])}
      </ul>
    </section>
  );
}
