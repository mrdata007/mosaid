// Abonnements: the company directory with billing in view. Search (name, ICE, owner e-mail, city), facets (offre, statut, secteur, ville),
// sortable columns, a sticky header, quick actions in the rows. Filters, sort, page and the open company live in the URL query, so a link
// or the Back button restores the screen. A row opens the slide-over drawer ON TOP of this page: the list is not reloaded.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router';
import { Pager } from '../../views/Pager';
import { Empty, ErrorState } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatCount, formatDay } from '../format';
import { AdminPage } from '../Shell';
import { useAdminSession } from '../session';
import { useAdminGet } from '../useAdminGet';
import { useTranslation } from 'react-i18next';
import { TenantDrawer } from './TenantDrawer';
import { extraPills, PLAN_TIERS, SECTORS, SORTS, STATUS_FILTERS, type Sort, type TenantsAnswer } from './model';
import { TableSkeleton, TenantPill, useLabels, useTn, type PillKind } from './parts';

export const TENANTS_PAGE_SIZE = 50;
const pick = <T extends string>(v: string | null, allowed: readonly T[]): T | '' => (v !== null && (allowed as readonly string[]).includes(v) ? (v as T) : '');

/** The list's state, read from and written to the URL. `open` / `act` are the drawer, not part of the list's request. */
export function useTenantsUrl() {
  const [params, setParams] = useSearchParams();
  const state = useMemo(
    () => ({
      search: (params.get('q') ?? '').slice(0, 100),
      plan: pick(params.get('plan'), PLAN_TIERS),
      status: pick(params.get('status'), STATUS_FILTERS),
      sector: pick(params.get('sector'), SECTORS),
      city: (params.get('city') ?? '').slice(0, 100),
      sort: pick(params.get('sort'), SORTS) || ('created' as Sort),
      dir: params.get('dir') === 'asc' ? ('asc' as const) : ('desc' as const),
      page: Math.max(1, Math.min(10_000, Number.parseInt(params.get('page') ?? '1', 10) || 1)),
      open: /^[0-9a-f-]{36}$/i.test(params.get('open') ?? '') ? (params.get('open') as string) : null,
      act: params.get('act') === '1',
    }),
    [params],
  );
  const patch = useCallback(
    (changes: Record<string, string | null>, o: { replace?: boolean } = {}) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(changes)) {
            if (v === null || v === '') next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: o.replace ?? true },
      );
    },
    [setParams],
  );
  return { state, patch };
}

export function TenantsPage() {
  const { t } = useTn();
  const { t: ta } = useTranslation('admin');
  const labels = useLabels();
  const s = useAdminSession();
  const { state, patch } = useTenantsUrl();
  const [typed, setTyped] = useState(state.search);
  const scroller = useRef<HTMLDivElement>(null);

  // the list request: the drawer's params are left out, so opening or closing a company never refetches the list
  const listQuery = useMemo(
    () => ({
      search: state.search || undefined,
      plan: state.plan || undefined,
      status: state.status || undefined,
      sector: state.sector || undefined,
      city: state.city || undefined,
      sort: state.sort,
      dir: state.dir,
      page: state.page,
    }),
    [state.search, state.plan, state.status, state.sector, state.city, state.sort, state.dir, state.page],
  );
  const q = useAdminGet<TenantsAnswer>('/tenants', listQuery);
  const cities = useAdminGet<{ cities: string[] }>('/tenants/filters');

  // the box follows the URL (Back button, a link) and the URL follows the box after a short pause
  const [seen, setSeen] = useState(state.search);
  if (seen !== state.search) {
    setSeen(state.search);
    setTyped(state.search);
  }
  useEffect(() => {
    if (typed.trim() === state.search) return;
    const id = setTimeout(() => patch({ q: typed.trim().slice(0, 100), page: null }), 300);
    return () => clearTimeout(id);
  }, [typed, state.search, patch]);

  const total = q.data?.total ?? 0;
  const filtered = state.search !== '' || state.plan !== '' || state.status !== '' || state.sector !== '' || state.city !== '';
  const openRow = q.data?.rows.find((r) => r.id === state.open);

  function submit(e: FormEvent) {
    e.preventDefault();
    patch({ q: typed.trim().slice(0, 100), page: null });
  }
  function reset() {
    setTyped('');
    patch({ q: null, plan: null, status: null, sector: null, city: null, page: null });
  }
  function sortBy(col: Sort) {
    if (state.sort === col) patch({ dir: state.dir === 'asc' ? 'desc' : 'asc', page: null });
    else patch({ sort: col, dir: col === 'name' || col === 'plan' || col === 'status' ? 'asc' : 'desc', page: null });
  }
  const openDrawer = (id: string, act = false) => patch({ open: id, act: act ? '1' : null }, { replace: false });
  const closeDrawer = () => patch({ open: null, act: null }, { replace: true });

  const onRowKey = (e: KeyboardEvent, id: string) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openDrawer(id);
    }
  };

  const columns: { key: Sort | null; label: string; num?: boolean; sticky?: boolean }[] = [
    { key: 'name', label: t('tenants.colName'), sticky: true },
    { key: 'plan', label: t('tenants.colPlan') },
    { key: 'status', label: t('tenants.colStatus') },
    { key: 'paid_until', label: t('tenants.colPaidUntil') },
    { key: 'users', label: t('tenants.colSeats'), num: true },
    { key: 'activity', label: t('tenants.colActivity') },
    { key: null, label: t('tenants.colActions') },
  ];

  const search = (
    <form className="mo-adm-filters" role="search" onSubmit={submit}>
      <div className="o-searchview__box">
        <input
          className="o-searchview__input"
          type="search"
          aria-label={t('tenants.searchLabel')}
          placeholder={t('tenants.search')}
          maxLength={100}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </div>
    </form>
  );

  return (
    <AdminPage title={t('tenants.title')} middle={search} end={<Pager page={state.page} pageSize={TENANTS_PAGE_SIZE} total={total} onPage={(p) => patch({ page: p === 1 ? null : String(p) })} />}>
      <div className="mo-tn-facets" role="group" aria-label={t('tenants.filters')}>
        <select className="mo-adm-select" aria-label={t('tenants.plan')} value={state.plan} onChange={(e) => patch({ plan: e.target.value, page: null })}>
          <option value="">{t('tenants.allPlans')}</option>
          {PLAN_TIERS.map((p) => (
            <option key={p} value={p}>
              {labels.plan(p)}
            </option>
          ))}
        </select>
        <select className="mo-adm-select" aria-label={t('tenants.status')} value={state.status} onChange={(e) => patch({ status: e.target.value, page: null })}>
          <option value="">{t('tenants.allStatuses')}</option>
          {STATUS_FILTERS.map((p) => (
            <option key={p} value={p}>
              {t(`status.${p}`)}
            </option>
          ))}
        </select>
        <select className="mo-adm-select" aria-label={t('tenants.sector')} value={state.sector} onChange={(e) => patch({ sector: e.target.value, page: null })}>
          <option value="">{t('tenants.allSectors')}</option>
          {SECTORS.map((p) => (
            <option key={p} value={p}>
              {labels.sector(p)}
            </option>
          ))}
        </select>
        <select className="mo-adm-select" aria-label={t('tenants.city')} value={state.city} onChange={(e) => patch({ city: e.target.value, page: null })}>
          <option value="">{t('tenants.allCities')}</option>
          {(cities.data?.cities ?? []).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
          {state.city !== '' && !(cities.data?.cities ?? []).includes(state.city) && <option value={state.city}>{state.city}</option>}
        </select>
        {filtered && (
          <button type="button" className="o-btn o-btn--secondary" onClick={reset}>
            {t('tenants.reset')}
          </button>
        )}
        {q.data && <span className="mo-tn-count">{t('tenants.count', { count: total })}</span>}
      </div>

      {q.error ? (
        <ErrorState error={q.error} message={ta(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : q.loading && !q.data ? (
        <div className="mo-tn-scroll">
          <TableSkeleton columns={columns.length} label={t('tenants.loadingTable')} />
        </div>
      ) : !q.data || q.data.rows.length === 0 ? (
        <Empty
          title={filtered ? t('tenants.noMatch') : t('tenants.empty')}
          help={filtered ? t('tenants.noMatchHelp') : t('tenants.emptyHelp')}
          action={filtered ? { label: t('tenants.reset'), onClick: reset } : undefined}
        />
      ) : (
        <div ref={scroller} className="mo-tn-scroll" aria-busy={q.loading || undefined} tabIndex={0} role="region" aria-label={t('tenants.title')}>
          <table className="mo-tn-table">
            <thead>
              <tr>
                {columns.map((c) => (
                  <th
                    key={c.label}
                    scope="col"
                    className={c.sticky ? 'mo-tn-sticky' : undefined}
                    data-num={c.num || undefined}
                    aria-sort={c.key && state.sort === c.key ? (state.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    {c.key ? (
                      <button type="button" className="mo-tn-sort" data-active={state.sort === c.key || undefined} onClick={() => sortBy(c.key as Sort)} aria-label={t('tenants.sortBy', { column: c.label })}>
                        {c.label}
                        <span className="mo-tn-sort__arrow" aria-hidden="true">
                          {state.sort === c.key ? (state.dir === 'asc' ? '▲' : '▼') : ''}
                        </span>
                      </button>
                    ) : (
                      c.label
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((r) => (
                <tr
                  key={r.id}
                  className="mo-tn-row"
                  data-open={r.id === state.open || undefined}
                  tabIndex={0}
                  onClick={() => openDrawer(r.id)}
                  onKeyDown={(e) => onRowKey(e, r.id)}
                  aria-label={t('tenants.open', { name: r.name })}
                >
                  <td className="mo-tn-sticky">
                    <button type="button" className="mo-tn-name" tabIndex={-1} onClick={(e) => (e.stopPropagation(), openDrawer(r.id))}>
                      {r.name}
                    </button>
                    <span className="mo-tn-sub">{[r.city, r.ownerEmailMasked].filter(Boolean).join(' · ') || (r.testCompany ? t('tenants.test') : '')}</span>
                  </td>
                  <td>{labels.plan(r.planTier)}</td>
                  <td>
                    <span className="mo-tn-pills">
                      <TenantPill kind={r.status as PillKind} />
                      {extraPills(r).map((k) => (
                        <TenantPill key={k} kind={k} />
                      ))}
                    </span>
                  </td>
                  <td className="mo-tn-num">{r.paidUntil ? formatDay(r.paidUntil) : r.status === 'trial' && r.trialEndsOn ? formatDay(r.trialEndsOn) : ''}</td>
                  <td data-num>{t('tenants.seatsValue', { used: formatCount(r.activeLogins), max: r.maxLogins === null ? '∞' : formatCount(r.maxLogins) })}</td>
                  <td className="mo-tn-num">{r.lastActivityDay ? formatDay(r.lastActivityDay) : t('common.never')}</td>
                  <td>
                    <span className="mo-tn-actions">
                      {s.isAdmin && !r.testCompany && r.status !== 'suspended' && (
                        <button type="button" className="o-btn o-btn--secondary" aria-label={t('tenants.activateFor', { name: r.name })} onClick={(e) => (e.stopPropagation(), openDrawer(r.id, true))}>
                          {t('tenants.activate')}
                        </button>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {state.open && (
        <TenantDrawer
          id={state.open}
          name={openRow?.name ?? ''}
          activate={state.act}
          onActivate={(on) => patch({ act: on ? '1' : null }, { replace: true })}
          onClose={closeDrawer}
          onChanged={q.reload}
        />
      )}
    </AdminPage>
  );
}
