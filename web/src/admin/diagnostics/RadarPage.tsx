// Activité des entreprises (GET /admin/v1/diagnostics/companies): per company the last login, the invoices / quotes /
// stock movements of the last 7 days, an activity score and the flags « À risque » / « Dormant > 7 j ».
// Counts and dates only, never a document. Tabs with counts, sortable columns, paged; every filter lives in the address.
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Pager } from '../../views/Pager';
import { ErrorState } from '../../views/states/states';
import { RADAR_PAGE_SIZE, RADAR_SORTS, RADAR_TABS, type AdminRadarAnswer } from '../../../../contract/src/admin-diagnostics';
import type { z } from '@erp/contract';
import { adminErrorKey } from '../api';
import { formatCount, formatDay } from '../format';
import { formatDateTime } from '../i18n';
import { AdminPage } from '../Shell';
import { useAdminGet } from '../useAdminGet';
import { EmptyState, Pill, TableSkeleton, useDx, useUrlFilters, type Tone } from './shared';

type Answer = z.output<typeof AdminRadarAnswer>;
type Flag = Answer['rows'][number]['flag'];
type Sort = (typeof RADAR_SORTS)[number];

const FLAG_TONE: Record<Flag, Tone> = { active: 'success', at_risk: 'warning', dormant: 'danger' };
const TAB_COUNT = { all: 'all', active: 'active', at_risk: 'atRisk', dormant: 'dormant' } as const;
const scoreText = (n: number) => `${formatCount(n)} / 100`;
const DEFAULTS = { tab: 'all', sort: 'created', dir: 'desc', q: '' };

export function RadarPage() {
  const { t } = useDx();
  const f = useUrlFilters(DEFAULTS);
  const [typed, setTyped] = useState(f.values.q);
  const tab = (RADAR_TABS as readonly string[]).includes(f.values.tab) ? f.values.tab : 'all';
  const sort = ((RADAR_SORTS as readonly string[]).includes(f.values.sort) ? f.values.sort : 'created') as Sort;
  const dir = f.values.dir === 'asc' ? 'asc' : 'desc';
  const q = useAdminGet<Answer>('/diagnostics/companies', { search: f.values.q || undefined, tab, sort, dir, page: f.page });
  const days = q.data?.windowDays ?? 7;

  function submit(e: FormEvent) {
    e.preventDefault();
    f.set({ q: typed.trim().slice(0, 100) });
  }
  function sortBy(s: Sort) {
    f.set(sort === s ? { dir: dir === 'asc' ? 'desc' : 'asc' } : { sort: s, dir: s === 'name' ? 'asc' : 'desc' });
  }
  const head = (s: Sort, label: string, num = false) => (
    <th data-num={num || undefined} aria-sort={sort === s ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="mo-dx-sort" aria-label={t('radar.sortBy', { col: label })} onClick={() => sortBy(s)}>
        {label}
        <span aria-hidden="true">{sort === s ? (dir === 'asc' ? '↑' : '↓') : ''}</span>
      </button>
    </th>
  );

  const reload = (
    <button type="button" className="o-btn o-btn--secondary" onClick={q.reload} disabled={q.loading}>
      {t('common.reload')}
    </button>
  );
  const total = q.data?.total ?? 0;

  return (
    <AdminPage title={t('radar.title')} end={reload}>
      <div className="mo-dx">
        <form className="mo-dx-filters" role="search" onSubmit={submit}>
          <label className="mo-dx-grow">
            {t('radar.search')}
            <input type="search" maxLength={100} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
        </form>

        <div className="mo-dx-tabs" role="tablist" aria-label={t('radar.tabs')}>
          {RADAR_TABS.map((k) => (
            <button key={k} type="button" role="tab" className="mo-dx-tab" aria-selected={tab === k} onClick={() => f.set({ tab: k })}>
              {t(`radar.tab_${k}`)}
              <span className="mo-dx-tab__count">{q.data ? formatCount(q.data.counts[TAB_COUNT[k]]) : '–'}</span>
            </button>
          ))}
        </div>

        {q.loading && !q.data ? (
          <TableSkeleton cols={8} />
        ) : q.error && !q.data ? (
          <ErrorState error={q.error} message={t(adminErrorKey(q.error), { ns: 'admin' })} onRetry={q.reload} />
        ) : q.data && q.data.rows.length === 0 ? (
          f.filtered ? (
            <EmptyState title={t('radar.empty')} help={t('radar.emptyHelp')} action={{ label: t('common.reset'), onClick: () => { setTyped(''); f.reset(); } }} />
          ) : (
            <EmptyState title={t('radar.emptyAll')} help={t('radar.emptyAllHelp')} />
          )
        ) : q.data ? (
          <div className="mo-dx-scroll" aria-busy={q.loading || undefined}>
            <table className="mo-dx-table">
              <thead>
                <tr>
                  {head('name', t('radar.col_name'))}
                  <th>{t('radar.col_flag')}</th>
                  {head('score', t('radar.col_score'), true)}
                  {head('last_login', t('radar.col_last_login'))}
                  {head('invoices', t('radar.col_invoices', { days }), true)}
                  {head('quotes', t('radar.col_quotes', { days }), true)}
                  {head('stock', t('radar.col_stock', { days }), true)}
                  {head('created', t('radar.col_created'))}
                </tr>
              </thead>
              <tbody>
                {q.data.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link to={`/entreprises/${r.id}`}>{r.name}</Link>
                    </td>
                    <td>
                      <Pill tone={FLAG_TONE[r.flag]}>{t(`radar.flag_${r.flag}`, { days })}</Pill>
                    </td>
                    <td data-num>{scoreText(r.score)}</td>
                    <td>{r.lastLoginAt ? <time dateTime={r.lastLoginAt}>{formatDateTime(r.lastLoginAt)}</time> : t('common.never')}</td>
                    <td data-num>{formatCount(r.invoices7d)}</td>
                    <td data-num>{formatCount(r.quotes7d)}</td>
                    <td data-num>{formatCount(r.stock7d)}</td>
                    <td>
                      <time dateTime={r.createdAt}>{formatDay(r.createdAt.slice(0, 10))}</time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        <Pager page={f.page} pageSize={RADAR_PAGE_SIZE} total={total} onPage={(p) => f.set({ page: String(p) })} />

        <details className="mo-dx-how">
          <summary>{t('radar.howTitle')}</summary>
          <p>{t('radar.howIntro', { days })}</p>
          <ul>
            <li>{t('radar.howLogin', { days })}</li>
            <li>{t('radar.howInvoices')}</li>
            <li>{t('radar.howQuotes')}</li>
            <li>{t('radar.howStock')}</li>
            <li>{t('radar.howDormant', { days })}</li>
            <li>{t('radar.howRisk')}</li>
          </ul>
        </details>
        <p className="mo-dx-note">{t('radar.countsOnly')}</p>
      </div>
    </AdminPage>
  );
}
