// Renouvellements: accounts that end within 7 / 14 / 30 days or are already overdue, oldest first. A row goes to the company's
// drawer; an admin can open it straight on « Activer un virement ».
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Empty, ErrorState } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatDay, formatDh } from '../format';
import { AdminPage } from '../Shell';
import { useAdminSession } from '../session';
import { useAdminGet } from '../useAdminGet';
import type { RenewalsAnswer } from './model';
import { TableSkeleton, TenantPill, useLabels, useTn, type PillKind } from './parts';

export function RenewalsPage() {
  const { t } = useTn();
  const { t: ta } = useTranslation('admin');
  const labels = useLabels();
  const nav = useNavigate();
  const s = useAdminSession();
  const [days, setDays] = useState(14);
  const q = useAdminGet<RenewalsAnswer>('/renewals', { days });

  const when = (n: number) => (n === 0 ? t('renewals.today') : n > 0 ? t('renewals.in', { count: n }) : t('renewals.late', { count: -n }));
  const go = (id: string, act: boolean) => void nav(`/abonnements?open=${id}${act ? '&act=1' : ''}`);

  const filters = (
    <div className="mo-adm-filters">
      <select className="mo-adm-select" aria-label={t('renewals.window')} value={days} onChange={(e) => setDays(Number(e.target.value))}>
        {[7, 14, 30].map((d) => (
          <option key={d} value={d}>
            {t('renewals.days', { count: d })}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <AdminPage title={t('renewals.title')} middle={filters}>
      {q.error ? (
        <ErrorState error={q.error} message={ta(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : q.loading && !q.data ? (
        <div className="mo-tn-scroll">
          <TableSkeleton columns={7} rows={6} label={t('renewals.title')} />
        </div>
      ) : !q.data || q.data.rows.length === 0 ? (
        <Empty title={t('renewals.empty')} help={t('renewals.emptyHelp')} action={{ label: t('renewals.emptyAction'), onClick: () => void nav('/abonnements') }} />
      ) : (
        <div className="mo-tn-scroll" aria-busy={q.loading || undefined} tabIndex={0} role="region" aria-label={t('renewals.title')}>
          <table className="mo-tn-table">
            <thead>
              <tr>
                <th scope="col" className="mo-tn-sticky">
                  {t('renewals.colName')}
                </th>
                <th scope="col">{t('renewals.colKind')}</th>
                <th scope="col">{t('renewals.colDue')}</th>
                <th scope="col">{t('renewals.colPlan')}</th>
                <th scope="col" data-num>
                  {t('renewals.colAmount')}
                </th>
                <th scope="col">{t('renewals.colLast')}</th>
                <th scope="col">{t('tenants.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((r) => (
                <tr key={r.companyId} className="mo-tn-row" tabIndex={0} onClick={() => go(r.companyId, false)} onKeyDown={(e) => e.target === e.currentTarget && e.key === 'Enter' && go(r.companyId, false)} aria-label={t('tenants.open', { name: r.name })}>
                  <td className="mo-tn-sticky">
                    <button type="button" className="mo-tn-name" tabIndex={-1} onClick={(e) => (e.stopPropagation(), go(r.companyId, false))}>
                      {r.name}
                    </button>
                    <span className="mo-tn-sub">{[r.city, r.ownerName, r.ownerEmailMasked].filter(Boolean).join(' · ')}</span>
                  </td>
                  <td>{t(`renewals.kind_${r.kind}`)}</td>
                  <td>
                    <span className="mo-tn-num">{formatDay(r.dueOn)}</span>
                    <span className="mo-tn-sub">
                      {r.daysLeft < 0 && <TenantPill kind={'overdue' as PillKind} />}
                      <span className="mo-tn-when">{when(r.daysLeft)}</span>
                    </span>
                  </td>
                  <td>{labels.plan(r.planTier)}</td>
                  <td data-num>
                    {r.monthlyClosed && r.amountTtcCentimes !== null && typeof r.yearlyTtcCentimes === 'number' ? (
                      // review C of #646: an old monthly row: the quarter and the year of its tier, never the monthly amount
                      <>
                        {t('renewals.amountMonthlyClosed', { quarter: formatDh(r.amountTtcCentimes), year: formatDh(r.yearlyTtcCentimes) })}
                        <span className="mo-tn-sub">{t('renewals.monthlyClosed')}</span>
                      </>
                    ) : r.amountTtcCentimes === null ? (
                      ''
                    ) : (
                      formatDh(r.amountTtcCentimes)
                    )}
                  </td>
                  <td className="mo-tn-num">{r.lastPaymentOn ? formatDay(r.lastPaymentOn) : t('common.never')}</td>
                  <td>
                    {s.isAdmin && r.status !== 'suspended' && (
                      <button type="button" className="o-btn o-btn--secondary" aria-label={t('tenants.activateFor', { name: r.name })} onClick={(e) => (e.stopPropagation(), go(r.companyId, true))}>
                        {t('tenants.activate')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </AdminPage>
  );
}
