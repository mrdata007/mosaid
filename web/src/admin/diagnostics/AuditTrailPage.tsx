// Journal des actions (GET /admin/v1/diagnostics/audit): the staff journal as a table or a timeline, filtered by text,
// action type, staff member, company and date range, 50 a page. A row opens a slide-over with the full line: who, what,
// company, time, IP and the before / after metadata diff. What the write function did not record shows as « — ».
import { useCallback, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Pager } from '../../views/Pager';
import { ErrorState } from '../../views/states/states';
import type { z } from '@erp/contract';
import type { AdminAuditFacetsAnswer, AdminAuditSearchAnswer } from '@erp/contract';
import { adminErrorKey } from '../api';
import { useActionLabel } from '../auditAction';
import { formatDateTime } from '../i18n';
import { AdminPage } from '../Shell';
import { useAdminGet } from '../useAdminGet';
import { Drawer, EmptyState, TableSkeleton, useDx, useUrlFilters } from './shared';

type Answer = z.output<typeof AdminAuditSearchAnswer>;
type Row = Answer['rows'][number];
type Facets = z.output<typeof AdminAuditFacetsAnswer>;
export const AUDIT_SEARCH_PAGE_SIZE = 50;
const DEFAULTS = { q: '', action: '', staff: '', company: '', since: '', until: '', vue: 'table' };
const DASH = '—';

const casaDay = (iso: string) => new Intl.DateTimeFormat('fr-MA', { dateStyle: 'full', timeZone: 'Africa/Casablanca' }).format(new Date(iso));
const casaTime = (iso: string) => new Intl.DateTimeFormat('fr-MA', { timeStyle: 'short', timeZone: 'Africa/Casablanca' }).format(new Date(iso));
const casaKey = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(new Date(iso));

const show = (v: unknown): string => (v === null || v === undefined ? DASH : typeof v === 'string' ? v : JSON.stringify(v));

/** Changed fields first. Both sides null = nothing recorded. */
export function diffOf(before: unknown, after: unknown): { key: string; before: unknown; after: unknown; changed: boolean }[] {
  const o = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : v === null || v === undefined ? {} : { valeur: v });
  const b = o(before);
  const a = o(after);
  const keys = Array.from(new Set([...Object.keys(b), ...Object.keys(a)]));
  return keys
    .map((key) => ({ key, before: b[key], after: a[key], changed: JSON.stringify(b[key]) !== JSON.stringify(a[key]) }))
    .sort((x, y) => Number(y.changed) - Number(x.changed));
}

function Detail({ r }: { r: Row }) {
  const { t } = useDx();
  const actionLabel = useActionLabel();
  const diff = diffOf(r.before, r.after);
  const nothing = r.before === null && r.after === null;
  return (
    <>
      <dl className="mo-dx-kv">
        <dt>{t('audit.col_action')}</dt>
        <dd>{actionLabel(r.action)}</dd>
        <dt>{t('audit.col_at')}</dt>
        <dd>
          <time dateTime={r.at}>{formatDateTime(r.at)}</time>
        </dd>
        <dt>{t('audit.col_who')}</dt>
        <dd>{r.actor === 'cli' ? t('audit.cli') : (r.staffEmail ?? DASH)}</dd>
        <dt>{t('audit.col_company')}</dt>
        <dd>{r.companyId ? <Link to={`/entreprises/${r.companyId}`}>{r.companyName ?? r.companyId}</Link> : DASH}</dd>
        <dt>{t('audit.target')}</dt>
        <dd>{r.target ?? DASH}</dd>
        <dt>{t('audit.col_ip')}</dt>
        <dd dir="ltr">{r.ip ?? DASH}</dd>
        <dt>{t('audit.col_reason')}</dt>
        <dd>{r.reason}</dd>
        <dt>{t('audit.result')}</dt>
        <dd>{r.result}</dd>
      </dl>
      <section aria-label={t('audit.changes')}>
        <h3>{t('audit.changes')}</h3>
        {nothing ? (
          <p className="mo-dx-note">{t('audit.noDiff')}</p>
        ) : diff.length === 0 ? (
          <p className="mo-dx-note">{t('audit.noChange')}</p>
        ) : (
          <table className="mo-dx-diff">
            <thead>
              <tr>
                <th>{t('audit.field')}</th>
                <th>{t('audit.before')}</th>
                <th>{t('audit.after')}</th>
              </tr>
            </thead>
            <tbody>
              {diff.map((d) => (
                <tr key={d.key} data-changed={d.changed || undefined}>
                  <td>{d.key}</td>
                  <td>{show(d.before)}</td>
                  <td>{show(d.after)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

export function AuditTrailPage() {
  const { t } = useDx();
  const actionLabel = useActionLabel();
  const f = useUrlFilters(DEFAULTS);
  const [typed, setTyped] = useState(f.values.q);
  const [open, setOpen] = useState<Row | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const view = f.values.vue === 'timeline' ? 'timeline' : 'table';
  const facets = useAdminGet<Facets>('/diagnostics/audit/facets');
  const q = useAdminGet<Answer>('/diagnostics/audit', {
    q: f.values.q || undefined,
    action: f.values.action || undefined,
    staffId: f.values.staff || undefined,
    companyId: f.values.company || undefined,
    since: f.values.since || undefined,
    until: f.values.until || undefined,
    page: f.page,
  });
  const total = q.data?.total ?? 0;

  function submit(e: FormEvent) {
    e.preventDefault();
    f.set({ q: typed.trim().slice(0, 100) });
  }

  const reload = (
    <button type="button" className="o-btn o-btn--secondary" onClick={q.reload} disabled={q.loading}>
      {t('common.reload')}
    </button>
  );

  const openBtn = (r: Row, label: string) => (
    <button type="button" className="mo-dx-link" aria-label={`${t('audit.open')} : ${actionLabel(r.action)}`} onClick={() => setOpen(r)}>
      {label}
    </button>
  );

  const meta = (r: Row) => `${r.actor === 'cli' ? t('audit.cli') : (r.staffEmail ?? DASH)} · ${r.companyName ?? DASH}`;
  const days: { key: string; label: string; rows: Row[] }[] = [];
  for (const r of q.data?.rows ?? []) {
    const k = casaKey(r.at);
    const last = days[days.length - 1];
    if (last && last.key === k) last.rows.push(r);
    else days.push({ key: k, label: casaDay(r.at), rows: [r] });
  }

  return (
    <AdminPage title={t('audit.title')} end={reload}>
      <div className="mo-dx">
        <form className="mo-dx-filters" role="search" onSubmit={submit}>
          <label className="mo-dx-grow">
            {t('audit.search')}
            <input type="search" maxLength={100} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <label>
            {t('audit.action')}
            <select value={f.values.action} onChange={(e) => f.set({ action: e.target.value })}>
              <option value="">{t('audit.allActions')}</option>
              {(facets.data?.actions ?? []).map((a) => (
                <option key={a} value={a}>
                  {actionLabel(a)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('audit.staff')}
            <select value={f.values.staff} onChange={(e) => f.set({ staff: e.target.value })}>
              <option value="">{t('audit.allStaff')}</option>
              {(facets.data?.staff ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.email}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('audit.company')}
            <select value={f.values.company} onChange={(e) => f.set({ company: e.target.value })}>
              <option value="">{t('audit.allCompanies')}</option>
              {(facets.data?.companies ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('audit.since')}
            <input type="date" value={f.values.since} max={f.values.until || undefined} onChange={(e) => f.set({ since: e.target.value })} />
          </label>
          <label>
            {t('audit.until')}
            <input type="date" value={f.values.until} min={f.values.since || undefined} onChange={(e) => f.set({ until: e.target.value })} />
          </label>
        </form>

        <div className="mo-dx-tabs" role="tablist" aria-label={t('audit.views')}>
          {(['table', 'timeline'] as const).map((v) => (
            <button key={v} type="button" role="tab" className="mo-dx-tab" aria-selected={view === v} onClick={() => f.set({ vue: v })}>
              {t(v === 'table' ? 'audit.viewTable' : 'audit.viewTimeline')}
            </button>
          ))}
        </div>

        {q.loading && !q.data ? (
          <TableSkeleton cols={6} />
        ) : q.error && !q.data ? (
          <ErrorState error={q.error} message={t(adminErrorKey(q.error), { ns: 'admin' })} onRetry={q.reload} />
        ) : q.data && q.data.rows.length === 0 ? (
          f.filtered ? (
            <EmptyState title={t('audit.empty')} help={t('audit.emptyHelp')} action={{ label: t('common.reset'), onClick: () => { setTyped(''); f.reset(); } }} />
          ) : (
            <EmptyState title={t('audit.emptyAll')} help={t('audit.emptyAllHelp')} />
          )
        ) : q.data && view === 'table' ? (
          <div className="mo-dx-scroll" aria-busy={q.loading || undefined}>
            <table className="mo-dx-table">
              <thead>
                <tr>
                  <th>{t('audit.col_at')}</th>
                  <th>{t('audit.col_who')}</th>
                  <th>{t('audit.col_action')}</th>
                  <th>{t('audit.col_company')}</th>
                  <th>{t('audit.col_ip')}</th>
                  <th>{t('audit.col_reason')}</th>
                </tr>
              </thead>
              <tbody>
                {q.data.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <time dateTime={r.at}>{formatDateTime(r.at)}</time>
                    </td>
                    <td>{r.actor === 'cli' ? t('audit.cli') : (r.staffEmail ?? DASH)}</td>
                    <td>{openBtn(r, actionLabel(r.action))}</td>
                    <td>{r.companyName ?? DASH}</td>
                    <td dir="ltr">{r.ip ?? DASH}</td>
                    <td title={r.reason}>{r.reason.length > 60 ? `${r.reason.slice(0, 60)}…` : r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : q.data ? (
          <div aria-busy={q.loading || undefined}>
            {days.map((d) => (
              <section key={d.key}>
                <h3>{d.label}</h3>
                <ol className="mo-dx-timeline">
                  {d.rows.map((r) => (
                    <li key={r.id}>
                      <button type="button" className="mo-dx-event" aria-label={`${t('audit.open')} : ${actionLabel(r.action)}`} onClick={() => setOpen(r)}>
                        <time dateTime={r.at}>{casaTime(r.at)}</time>
                        <span>
                          <strong>{actionLabel(r.action)}</strong>
                          <span className="mo-dx-event__meta">
                            <br />
                            {meta(r)}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        ) : null}

        <Pager page={f.page} pageSize={AUDIT_SEARCH_PAGE_SIZE} total={total} onPage={(p) => f.set({ page: String(p) })} />
      </div>
      {open && (
        <Drawer title={t('audit.drawerTitle')} onClose={close}>
          <Detail r={open} />
        </Drawer>
      )}
    </AdminPage>
  );
}
