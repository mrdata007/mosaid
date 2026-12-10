// One company's AI usage for a month (GET /admin/v1/ai/usage/:companyId): spend against the budget, then per task +
// model and per day. Numbers only. "Régler l'IA de l'entreprise" opens the company page, where the slice A5 actions
// change the document switches and the budget (exploitation and up, with a reason).
import type { AdminAiUsageCompanyAnswer, z } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatCount, formatDay, formatUsd } from '../format';
import { useAdminSession } from '../session';
import { AdminPage } from '../Shell';
import { useAdminGet } from '../useAdminGet';
import { MonthPicker, PctBadge } from './AiUsagePage';

type Usage = z.output<typeof AdminAiUsageCompanyAnswer>;

const MONTH_RE = /^2\d{3}-(0[1-9]|1[0-2])$/;

export function useTaskLabel(): (task: string) => string {
  const { t } = useTranslation('admin');
  return (task) => (task === 'tender_read' || task === 'tender_go' ? t(`ai.task_${task}`) : task);
}

function UsageView({ u }: { u: Usage }) {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const taskLabel = useTaskLabel();
  const pct = u.limitMicroUsd > 0 ? Math.round((u.costMicroUsd * 1000) / u.limitMicroUsd) / 10 : null;
  return (
    <div className="o-form-bg">
      <div className="o-sheet">
        <h1 className="o-sheet__title">{u.companyName}</h1>
        <div className="o-sheet__groups">
          <div className="o-field">
            <span className="o-field__label">{t('ai.monthSpend', { month: u.month })}</span>
            <span className="o-field__value o-field__text">
              {t('ai.spendValue', { cost: formatUsd(u.costMicroUsd), limit: formatUsd(u.limitMicroUsd) })} <PctBadge pct={pct} />
            </span>
          </div>
        </div>
        <p>
          <Link to={`/entreprises/${u.companyId}`}>{s.canWrite ? t('ai.settings') : t('ai.companyPage')}</Link>
        </p>

        <section className="mo-adm-section" aria-labelledby="mo-adm-ai-tm">
          <h2 id="mo-adm-ai-tm" className="mo-adm-h2">
            {t('ai.byTaskModel')}
          </h2>
          {u.byTaskModel.length === 0 ? (
            <Empty title={t('ai.noCall')} />
          ) : (
            <table className="o-list">
              <thead>
                <tr>
                  <th>{t('ai.task')}</th>
                  <th className="mo-adm-grow">{t('ai.model')}</th>
                  <th data-num>{t('ai.calls')}</th>
                  <th data-num>{t('ai.ok')}</th>
                  <th data-num>{t('ai.failed')}</th>
                  <th data-num>{t('ai.inputTokens')}</th>
                  <th data-num>{t('ai.outputTokens')}</th>
                  <th data-num>{t('ai.cacheTokens')}</th>
                  <th data-num>{t('ai.cost')}</th>
                </tr>
              </thead>
              <tbody>
                {u.byTaskModel.map((g) => (
                  <tr key={`${g.task}|${g.model}`} className="mo-adm-row">
                    <td>{taskLabel(g.task)}</td>
                    <td>{g.model}</td>
                    <td data-num>{formatCount(g.calls)}</td>
                    <td data-num>{formatCount(g.okCalls)}</td>
                    <td data-num>{formatCount(g.failedCalls)}</td>
                    <td data-num>{formatCount(g.inputTokens)}</td>
                    <td data-num>{formatCount(g.outputTokens)}</td>
                    <td data-num>{formatCount(g.cacheWriteTokens + g.cacheReadTokens)}</td>
                    <td data-num>{formatUsd(g.costMicroUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="mo-adm-section" aria-labelledby="mo-adm-ai-day">
          <h2 id="mo-adm-ai-day" className="mo-adm-h2">
            {t('ai.byDay')}
          </h2>
          {u.byDay.length === 0 ? (
            <Empty title={t('ai.noCall')} />
          ) : (
            <table className="o-list">
              <thead>
                <tr>
                  <th>{t('ai.day')}</th>
                  <th>{t('ai.task')}</th>
                  <th className="mo-adm-grow">{t('ai.model')}</th>
                  <th data-num>{t('ai.calls')}</th>
                  <th data-num>{t('ai.failed')}</th>
                  <th data-num>{t('ai.tokens')}</th>
                  <th data-num>{t('ai.cost')}</th>
                </tr>
              </thead>
              <tbody>
                {u.byDay.map((g) => (
                  <tr key={`${g.day}|${g.task}|${g.model}`} className="mo-adm-row">
                    <td>{formatDay(g.day)}</td>
                    <td>{taskLabel(g.task)}</td>
                    <td>{g.model}</td>
                    <td data-num>{formatCount(g.calls)}</td>
                    <td data-num>{formatCount(g.failedCalls)}</td>
                    <td data-num>{formatCount(g.inputTokens + g.outputTokens)}</td>
                    <td data-num>{formatUsd(g.costMicroUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  );
}

export function AiCompanyPage() {
  const { t } = useTranslation('admin');
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const asked = params.get('mois') ?? '';
  const [month, setMonth] = useState(MONTH_RE.test(asked) ? asked : '');
  const q = useAdminGet<Usage>(`/ai/usage/${encodeURIComponent(id)}`, { month: month || undefined });
  return (
    <AdminPage title={q.data?.companyName ?? t('ai.detail')} plainTitle={!!q.data} parent={{ label: t('menu.ai'), to: '/ia' }} middle={<MonthPicker value={month} onChange={setMonth} />}>
      {q.loading && !q.data ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} message={t(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : q.data ? (
        <div aria-busy={q.loading || undefined}>
          <UsageView u={q.data} />
        </div>
      ) : (
        <Empty />
      )}
    </AdminPage>
  );
}
