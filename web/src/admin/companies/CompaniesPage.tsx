// Entreprises (plan §5, slice A4): every company with its status, trial end, sectors, construction pack, active
// users, last activity day and storage (GET /admin/v1/companies, 50 a page, newest first). Metadata only (D5).
// Search by name (Enter) and a status filter; a row opens the company page. "Créer une entreprise" (slice A8):
// admin, when the program holds PIN_PEPPER (session.onboarding).
import { COMPANY_BILLING_FILTERS, COMPANY_STATUSES, type AdminCompaniesAnswer, type z } from '@erp/contract';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Pager } from '../../views/Pager';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatBytes, formatCount, formatDay, percentUsed } from '../format';
import { formatDateTime } from '../i18n';
import { AdminPage } from '../Shell';
import { useAdminSession } from '../session';
import { useAdminGet } from '../useAdminGet';
import { CreateCompanyDialog } from './CreateCompany';
import { StatusBadge, useSectorLabel } from './status';

type Answer = z.output<typeof AdminCompaniesAnswer>;
export const COMPANIES_PAGE_SIZE = 50;

export function CompaniesPage() {
  const { t } = useTranslation('admin');
  const navigate = useNavigate();
  const sectorLabel = useSectorLabel();
  const [page, setPage] = useState(1);
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const s = useAdminSession();
  const q = useAdminGet<Answer>('/companies', { search: search || undefined, status: status || undefined, page });
  const total = q.data?.total ?? 0;
  const filtered = search !== '' || status !== '';

  function submit(e: FormEvent) {
    e.preventDefault();
    setSearch(typed.trim().slice(0, 100));
    setPage(1);
  }

  const filters = (
    <form className="mo-adm-filters" role="search" onSubmit={submit}>
      <div className="o-searchview__box">
        <input
          className="o-searchview__input"
          type="search"
          aria-label={t('companies.search')}
          placeholder={t('companies.search')}
          maxLength={100}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </div>
      <select
        className="mo-adm-select"
        aria-label={t('companies.statusFilter')}
        value={status}
        onChange={(e) => {
          setStatus(e.target.value);
          setPage(1);
        }}
      >
        <option value="">{t('companies.allStatuses')}</option>
        {COMPANY_STATUSES.map((s) => (
          <option key={s} value={s}>
            {t(`status.${s}`)}
          </option>
        ))}
        {COMPANY_BILLING_FILTERS.map((b) => (
          <option key={b} value={b}>
            {t(`companies.billing_${b}`)}
          </option>
        ))}
      </select>
    </form>
  );

  return (
    <AdminPage
      title={t('menu.companies')}
      middle={filters}
      end={
        <>
          {s.canOnboard && (
            <button type="button" className="o-btn o-btn--primary" onClick={() => setCreating(true)}>
              {t('onboarding.create')}
            </button>
          )}
          <Pager page={page} pageSize={COMPANIES_PAGE_SIZE} total={total} onPage={setPage} />
        </>
      }
    >
      {creating && <CreateCompanyDialog onClose={() => setCreating(false)} onCreated={q.reload} />}
      {q.loading && !q.data ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} message={t(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : !q.data || q.data.rows.length === 0 ? (
        <Empty title={filtered ? t('companies.noMatch') : t('companies.empty')} />
      ) : (
        <div className="o-list__scroll" aria-busy={q.loading || undefined}>
          <table className="o-list">
            <thead>
              <tr>
                <th className="mo-adm-grow">{t('companies.name')}</th>
                <th>{t('companies.status')}</th>
                <th>{t('companies.trialEnd')}</th>
                <th>{t('companies.paidUntil')}</th>
                <th>{t('companies.sectors')}</th>
                <th>{t('companies.pack')}</th>
                <th data-num>{t('companies.users')}</th>
                <th>{t('companies.lastActivity')}</th>
                <th data-num>{t('companies.storage')}</th>
                <th>{t('companies.createdAt')}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((r) => (
                <tr key={r.id} className="mo-adm-row mo-adm-click" onClick={() => void navigate(`/entreprises/${r.id}`)}>
                  <td data-strong>
                    <Link to={`/entreprises/${r.id}`} onClick={(e) => e.stopPropagation()}>
                      {r.name}
                    </Link>
                  </td>
                  <td>
                    <StatusBadge status={r.status} />
                  </td>
                  <td>{r.planState === 'trial' ? formatDay(r.trialEndsOn) : ''}</td>
                  <td>
                    {formatDay(r.paidUntil)}
                    {r.billing && (
                      <span className="o-badge mo-adm-badge-gap" data-tone={r.billing === 'overdue' ? 'danger' : 'warning'}>
                        {t(`companies.billing_${r.billing}`)}
                      </span>
                    )}
                  </td>
                  <td>{r.sectors.map(sectorLabel).join(', ')}</td>
                  <td>{r.constructionPack ? t('common.yes') : t('common.no')}</td>
                  <td data-num>{formatCount(r.activeUsers)}</td>
                  <td>{r.lastActivityDay ? formatDay(r.lastActivityDay) : t('companies.never')}</td>
                  <td data-num title={`${percentUsed(r.bytesUsed, r.quotaBytes)} %`}>
                    {t('companies.storageValue', { used: formatBytes(r.bytesUsed), quota: formatBytes(r.quotaBytes) })}
                  </td>
                  <td>{formatDateTime(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </AdminPage>
  );
}
