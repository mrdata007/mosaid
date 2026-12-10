// Modules par société: every company x the five modules (GET /admin/v1/modules), searchable by name, 50 a page.
// Each cell is a switch (same change as on the company page: reason, optimistic, PIN when turning OFF) for roles
// that may write, a pill with its text for the others. Phone: the table scrolls sideways inside its box.
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { useAdminSession } from '../session';
import { AdminPage } from '../Shell';
import { useT } from '../security/t';
import '../security/security.css';
import { ModuleSwitch } from './CompanyFlags';
import { MODULE_KEYS, useModuleChange, type ModuleKey, type Modules } from './useModuleChange';
import { useStaffGet } from './useStaffGet';

interface Row {
  id: string;
  name: string;
  modules: Modules;
}
interface Answer {
  total: number;
  rows: Row[];
}
const PAGE_SIZE = 50;

export function FlagsMatrixPage() {
  const t = useT();
  const { canWrite } = useAdminSession();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const qs = new URLSearchParams({ page: String(page) });
  if (debounced) qs.set('search', debounced);
  const q = useStaffGet<Answer>(`/modules?${qs.toString()}`);
  const change = useModuleChange();
  const data = q.data;
  const { update } = q;

  useEffect(() => {
    const id = setTimeout(() => {
      setDebounced(search.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(id);
  }, [search]);

  const setCell = (id: string, m: ModuleKey) => (enabled: boolean) =>
    update((cur) => ({ ...cur, rows: cur.rows.map((r) => (r.id === id ? { ...r, modules: { ...r.modules, [m]: enabled } } : r)) }));
  const loading = q.loading;
  const error = q.error;

  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <AdminPage title={t('matrix.title')}>
      <div className="mo-flags-matrix__bar">
        <input type="search" aria-label={t('matrix.searchLabel')} placeholder={t('matrix.search')} value={search} onChange={(e) => setSearch(e.target.value)} maxLength={100} />
        {data && <span className="mo-flags-matrix__count">{t('matrix.total', { count: data.total })}</span>}
      </div>
      {error && !data ? (
        <ErrorState error={error} message={t('flags.loadError')} onRetry={q.reload} />
      ) : !data ? (
        <Loading rows={6} />
      ) : data.rows.length === 0 ? (
        <Empty title={t('matrix.empty')} help={t('matrix.emptyHelp')} action={debounced ? { label: t('matrix.clear'), onClick: () => setSearch('') } : undefined} />
      ) : (
        <div className="o-list__scroll" aria-busy={loading || undefined}>
          <table className="o-list">
            <thead>
              <tr>
                <th>{t('matrix.company')}</th>
                {MODULE_KEYS.map((m) => (
                  <th key={m} className="mo-flags-matrix__cell">
                    {t(`flags.modules.${m}.name`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id} className="mo-adm-row">
                  <td data-strong>
                    <Link to={`/entreprises/${r.id}`} aria-label={`${t('matrix.open')} : ${r.name}`}>
                      {r.name}
                    </Link>
                  </td>
                  {MODULE_KEYS.map((m) => {
                    const on = r.modules[m];
                    const label = t(`flags.modules.${m}.name`);
                    return (
                      <td key={m} className="mo-flags-matrix__cell">
                        {canWrite ? (
                          <ModuleSwitch
                            label={`${r.name} : ${label}`}
                            on={on}
                            busy={change.isPending(r.id, m)}
                            onToggle={() => change.request({ id: r.id, name: r.name }, m, !on, setCell(r.id, m))}
                          />
                        ) : (
                          <span className="o-badge" data-tone={on ? 'success' : 'neutral'}>
                            {on ? t('flags.on') : t('flags.off')}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && pages > 1 && (
        <div className="mo-flags-matrix__pager">
          <button type="button" className="o-btn o-btn--secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            {t('matrix.previous')}
          </button>
          <span>{t('matrix.page', { page, pages })}</span>
          <button type="button" className="o-btn o-btn--secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            {t('matrix.next')}
          </button>
        </div>
      )}
      {change.dialog}
    </AdminPage>
  );
}
