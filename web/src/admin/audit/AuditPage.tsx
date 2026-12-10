// Journal (plan D6): every admin action, newest first, 50 a page (GET /admin/v1/audit). Read only.
// Filters (action, company, dates) arrive with slice A5.
import type { AdminAuditAnswer, z } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pager } from '../../views/Pager';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { useActionLabel } from '../auditAction';
import { formatDateTime } from '../i18n';
import { AdminPage } from '../Shell';
import { useAdminGet } from '../useAdminGet';

type Answer = z.output<typeof AdminAuditAnswer>;
export const AUDIT_PAGE_SIZE = 50;

export function AuditPage() {
  const { t } = useTranslation('admin');
  const actionLabel = useActionLabel();
  const [page, setPage] = useState(1);
  const q = useAdminGet<Answer>('/audit', { page });
  const total = q.data?.total ?? 0;

  return (
    <AdminPage title={t('menu.audit')} end={<Pager page={page} pageSize={AUDIT_PAGE_SIZE} total={total} onPage={setPage} />}>
      {q.loading && !q.data ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} message={t(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : !q.data || q.data.rows.length === 0 ? (
        <Empty title={t('audit.empty')} />
      ) : (
        <div className="o-list__scroll" aria-busy={q.loading || undefined}>
          <table className="o-list">
            <thead>
              <tr>
                <th>{t('audit.at')}</th>
                <th>{t('audit.who')}</th>
                <th>{t('audit.action')}</th>
                <th>{t('audit.company')}</th>
                <th>{t('audit.target')}</th>
                <th className="mo-adm-grow">{t('audit.reason')}</th>
                <th>{t('audit.result')}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((r) => (
                <tr key={r.id} className="mo-adm-row">
                  <td>{formatDateTime(r.at)}</td>
                  <td>{r.actor === 'cli' ? t('audit.cli') : (r.staffEmail ?? '')}</td>
                  <td data-strong>{actionLabel(r.action)}</td>
                  <td>{r.companyId ?? ''}</td>
                  <td>{r.target ?? ''}</td>
                  <td title={r.reason}>{r.reason}</td>
                  <td>{r.result}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </AdminPage>
  );
}
