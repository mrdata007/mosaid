// IA (plan §5, slice A6, 0208): AI usage per company for one month (Casablanca), numbers only — calls, ok / failed,
// tokens, cost, the budget in force and the share used (80 % warns, 100 % blocks the runs). A row opens the
// company's detail (per task / model / day). Switches and budgets are changed on the company page (slice A5
// actions, linked from the detail). Never a proposal or a user.
import type { AdminAiUsageAnswer, z } from '@erp/contract';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatCount, formatUsd } from '../format';
import { ADMIN_LOCALE } from '../i18n';
import { AdminPage } from '../Shell';
import { useAdminGet } from '../useAdminGet';

type Answer = z.output<typeof AdminAiUsageAnswer>;

const MONTH_RE = /^2\d{3}-(0[1-9]|1[0-2])$/;

/** The budget share's badge tone: 100 % and more danger, 80 % warning, else neutral; no limit -> neutral. */
export function pctTone(pct: number | null): string {
  if (pct === null) return 'neutral';
  if (pct >= 100) return 'danger';
  if (pct >= 80) return 'warning';
  return 'neutral';
}

export function PctBadge({ pct }: { pct: number | null }) {
  const { t } = useTranslation('admin');
  return (
    <span className="o-badge" data-tone={pctTone(pct)}>
      {pct === null ? t('ai.noLimit') : t('ai.pct', { pct: new Intl.NumberFormat(ADMIN_LOCALE, { maximumFractionDigits: 1 }).format(pct) })}
    </span>
  );
}

/** The month picker shared by the two AI screens ('' = this month). */
export function MonthPicker({ value, onChange }: { value: string; onChange: (m: string) => void }) {
  const { t } = useTranslation('admin');
  const id = useId();
  return (
    <div className="mo-adm-filters">
      <label htmlFor={id} className="mo-adm-muted">
        {t('ai.month')}
      </label>
      <input
        id={id}
        className="mo-adm-select"
        type="month"
        value={value}
        onChange={(e) => {
          const v = e.target.value;
          if (v === '' || MONTH_RE.test(v)) onChange(v);
        }}
      />
    </div>
  );
}

export function AiUsagePage() {
  const { t } = useTranslation('admin');
  const navigate = useNavigate();
  const [month, setMonth] = useState('');
  const q = useAdminGet<Answer>('/ai/usage', { month: month || undefined });
  const detail = (id: string) => `/ia/${id}${month ? `?mois=${month}` : ''}`;

  return (
    <AdminPage title={t('menu.ai')} middle={<MonthPicker value={month} onChange={setMonth} />}>
      {q.loading && !q.data ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} message={t(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : !q.data || q.data.rows.length === 0 ? (
        <Empty title={t('ai.empty')} help={t('ai.emptyHelp')} />
      ) : (
        <div className="o-list__scroll" aria-busy={q.loading || undefined}>
          <table className="o-list">
            <caption className="mo-adm-muted">{t('ai.caption', { month: q.data.month })}</caption>
            <thead>
              <tr>
                <th className="mo-adm-grow">{t('ai.company')}</th>
                <th data-num>{t('ai.calls')}</th>
                <th data-num>{t('ai.ok')}</th>
                <th data-num>{t('ai.failed')}</th>
                <th data-num>{t('ai.tokens')}</th>
                <th data-num>{t('ai.cost')}</th>
                <th data-num>{t('ai.limit')}</th>
                <th>{t('ai.used')}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((r) => (
                <tr key={r.companyId} className="mo-adm-row mo-adm-click" onClick={() => void navigate(detail(r.companyId))}>
                  <td data-strong>
                    <Link to={detail(r.companyId)} onClick={(e) => e.stopPropagation()}>
                      {r.companyName}
                    </Link>
                  </td>
                  <td data-num>{formatCount(r.calls)}</td>
                  <td data-num>{formatCount(r.okCalls)}</td>
                  <td data-num>{formatCount(r.failedCalls)}</td>
                  <td data-num>{formatCount(r.inputTokens + r.outputTokens)}</td>
                  <td data-num>{formatUsd(r.costMicroUsd)}</td>
                  <td data-num>{formatUsd(r.limitMicroUsd)}</td>
                  <td>
                    <PctBadge pct={r.pctUsed} />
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
