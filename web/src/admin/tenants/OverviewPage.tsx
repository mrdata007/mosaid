// Aperçu: the executive strip. Five figures (MRR, payantes, essais, échéances sous 14 jours, activité sur 7 jours), each with its change
// against the previous period (previous month for MRR and paying, previous 7 days for the rest), and three shortcuts to what needs doing.
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Shape } from '../../mosaid/Shape';
import { ErrorState } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatCount, formatDh } from '../format';
import { AdminPage } from '../Shell';
import { useAdminSession } from '../session';
import { useAdminGet } from '../useAdminGet';
import { direction, percentChange, type ExecutiveAnswer } from './model';
import { useTn } from './parts';

const pct = (tenths: number) => new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(tenths / 10);
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${formatCount(Math.abs(n))}`;

interface Card {
  key: 'mrr' | 'paying' | 'trials' | 'expiring' | 'weekly';
  value: string;
  delta: string;
  dir: 'up' | 'down' | 'flat';
  /** More is worse (échéances). */
  inverse?: boolean;
  vs: 'vsMonth' | 'vsWeek';
  hint?: string;
}

export function OverviewPage() {
  const { t } = useTn();
  const { t: ta } = useTranslation('admin');
  const nav = useNavigate();
  const s = useAdminSession();
  const q = useAdminGet<ExecutiveAnswer>('/executive');

  function cards(k: ExecutiveAnswer): Card[] {
    const mrrPct = percentChange(k.mrr.value, k.mrr.previous);
    const mrrDelta = `${k.mrr.value - k.mrr.previous >= 0 ? '+' : '-'}${formatDh(Math.abs(k.mrr.value - k.mrr.previous))}${mrrPct === null ? '' : ` (${mrrPct > 0 ? '+' : ''}${mrrPct} %)`}`;
    const wd = k.weeklyActive.value - k.weeklyActive.previous;
    return [
      { key: 'mrr', value: formatDh(k.mrr.value), delta: mrrDelta, dir: direction(k.mrr.value, k.mrr.previous), vs: 'vsMonth', hint: t('overview.mrrHint') },
      { key: 'paying', value: formatCount(k.paying.value), delta: signed(k.paying.value - k.paying.previous), dir: direction(k.paying.value, k.paying.previous), vs: 'vsMonth' },
      { key: 'trials', value: formatCount(k.trials.value), delta: signed(k.trials.value - k.trials.previous), dir: direction(k.trials.value, k.trials.previous), vs: 'vsWeek' },
      { key: 'expiring', value: formatCount(k.expiring.value), delta: signed(k.expiring.value - k.expiring.previous), dir: direction(k.expiring.value, k.expiring.previous), inverse: true, vs: 'vsWeek' },
      {
        key: 'weekly',
        value: `${pct(k.weeklyActive.value)} %`,
        delta: wd === 0 ? t('overview.same') : wd > 0 ? t('overview.upPoints', { value: pct(wd) }) : t('overview.downPoints', { value: pct(-wd) }),
        dir: direction(k.weeklyActive.value, k.weeklyActive.previous),
        vs: 'vsWeek',
        hint: t('overview.weeklyHint'),
      },
    ];
  }

  return (
    <AdminPage title={t('overview.title')}>
      {q.error ? (
        <ErrorState error={q.error} message={ta(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : (
        <section aria-label={t('overview.kpis')}>
          <ul className="mo-tn-kpis" aria-busy={q.loading || undefined}>
            {q.data
              ? cards(q.data).map((c) => {
                  const good = c.dir === 'flat' ? null : (c.dir === 'up') !== !!c.inverse;
                  return (
                    <li key={c.key} className="mo-tn-kpi" data-kpi={c.key}>
                      <span className="mo-tn-kpi__label">{t(`overview.${c.key}`)}</span>
                      <span className="mo-tn-kpi__value">{c.value}</span>
                      <span className="mo-tn-kpi__delta" data-tone={good === null ? 'flat' : good ? 'good' : 'bad'}>
                        <Shape s={good === null ? 'draft' : good ? 'ok' : 'danger'} />
                        {c.delta} {t(`overview.${c.vs}`)}
                      </span>
                      {c.hint && <span className="mo-tn-kpi__hint">{c.hint}</span>}
                    </li>
                  );
                })
              : Array.from({ length: 5 }, (_, i) => (
                  <li key={i} className="mo-tn-kpi" aria-hidden="true">
                    <span className="mo-tn-skel" data-w="lg" />
                    <span className="mo-tn-skel" data-h="kpi" />
                    <span className="mo-tn-skel" data-w="md" />
                  </li>
                ))}
          </ul>
        </section>
      )}

      <h2 className="mo-adm-h2" style={{ marginBlockStart: 24 }}>
        {t('overview.next')}
      </h2>
      <div className="mo-tn-next">
        <a
          href="/renouvellements"
          onClick={(e) => (e.preventDefault(), void nav('/renouvellements'))}
        >
          <strong>{t('overview.toRenewals')}</strong>
          {t('overview.toRenewalsHelp')}
        </a>
        <a
          href="/abonnements?status=dormant"
          onClick={(e) => (e.preventDefault(), void nav('/abonnements?status=dormant'))}
        >
          <strong>{t('overview.toDormant')}</strong>
          {t('overview.toDormantHelp')}
        </a>
        {s.isAdmin && (
          <a href="/abonnements" onClick={(e) => (e.preventDefault(), void nav('/abonnements'))}>
            <strong>{t('overview.toActivate')}</strong>
            {t('overview.toActivateHelp')}
          </a>
        )}
      </div>
    </AdminPage>
  );
}
