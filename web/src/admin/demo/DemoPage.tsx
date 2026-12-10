// Demandes de démo (plan §5, slice A6, 0208): the "Parlez à notre équipe" requests from the public site, newest
// first, 50 a page, filtered by follow-up status (with the count of each). Personal data of prospects (law 09-08).
// - Change a status (exploitation and up): the reason dialog with the new status; the reason is the note shown in
//   the list (300 characters) and is written to the journal (the journal keeps the status only).
// - Export CSV (admin only): the reason dialog with an optional "since" day; the server answers the file (the
//   CLI's format, formulas neutralised) and journals the count only.
// - Create the company of a request (slice A8, admin + PIN_PEPPER): the create form; the request becomes
//   "converted" with its company in the same transaction; the set-up person's sheet is shown once.
// - 1360: a "complet / incomplet" badge per request and "Dossier" (every field, read-only, every role); the
//   convert dialog is the review screen, everything prefilled from the file ("Créer le compte").
import { DEMO_STATUSES, type AdminDemoAnswer, type z } from '@erp/contract';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pager } from '../../views/Pager';
import { DateInput } from '../../views/form/DateInput';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatCount } from '../format';
import { formatDateTime } from '../i18n';
import { SafeReasonDialog } from '../SafeReasonDialog';
import { useAdminSession } from '../session';
import { AdminPage } from '../Shell';
import { useAdminGet } from '../useAdminGet';
import { useSafeWrite } from '../useSafeWrite';
import { CreateCompanyDialog, type DemoSource } from '../companies/CreateCompany';
import { ActivationCell, useActivation } from '../companies/Activation';
import { DemoCompleteBadge, DemoFileDialog } from './DemoFile';
import { saveCsv } from './download';

type Answer = z.output<typeof AdminDemoAnswer>;
type Row = Answer['rows'][number];
type Status = Row['status'];

export const DEMO_PAGE_SIZE = 50;
const TONE: Record<Status, string> = { new: 'info', contacted: 'warning', converted: 'success', rejected: 'neutral' };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function DemoStatusBadge({ status }: { status: Status }) {
  const { t } = useTranslation('admin');
  return (
    <span className="o-badge" data-tone={TONE[status]}>
      {t(`demo.status_${status}`)}
    </span>
  );
}

/** 'demandes-demo-2026-11-20.csv' (the browser's Casablanca day). */
export function csvFileName(now = new Date()): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return `demandes-demo-${day}.csv`;
}

export function DemoPage() {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<Status | ''>('');
  const q = useAdminGet<Answer>('/demo-requests', { status: status || undefined, page });
  const [changing, setChanging] = useState<Row | null>(null);
  const [next, setNext] = useState<Status>('contacted');
  const [exporting, setExporting] = useState(false);
  const [since, setSince] = useState('');
  const changeSafe = useSafeWrite(q.data, q.reload, t('demo.checkFirst'));
  const exportSafe = useSafeWrite(null, q.reload, t('demo.checkFirst'));
  const [converting, setConverting] = useState<DemoSource | null>(null);
  const [viewing, setViewing] = useState<Row | null>(null);
  const statusId = useId();
  const sinceId = useId();
  const total = q.data?.total ?? 0;
  const counts = q.data?.counts;
  // 1380: the activation link of each converted request's company (one read for the page)
  const activation = useActivation((q.data?.rows ?? []).flatMap((r) => (r.companyId ? [r.companyId] : [])));

  function startChange(r: Row) {
    if (changeSafe.busy) return;
    changeSafe.begin(r.id);
    setNext(r.status === 'new' ? 'contacted' : r.status);
    setChanging(r);
  }

  async function change(r: Row, reason: string) {
    const done = await changeSafe.run(r.id, (clientEventId) =>
      s.api.write(`/demo-requests/${encodeURIComponent(r.id)}/status`, { status: next }, { reason, clientEventId }),
    );
    if (!done) return;
    setChanging(null);
    toast.success(t('demo.statusDone'));
    q.reload();
  }

  async function exportCsv(reason: string) {
    const done = await exportSafe.run('export', async (clientEventId) => {
      const csv = await s.api.writeText('/demo-requests/export', { since: since || null }, { reason, clientEventId });
      saveCsv(csv, csvFileName());
    });
    if (!done) return;
    setExporting(false);
    toast.success(t('demo.exportDone'));
  }

  const filters = (
    <div className="mo-adm-filters">
      <select
        className="mo-adm-select"
        aria-label={t('demo.statusFilter')}
        value={status}
        onChange={(e) => {
          setStatus(e.target.value as Status | '');
          setPage(1);
        }}
      >
        <option value="">{t('demo.allStatuses')}</option>
        {DEMO_STATUSES.map((x) => (
          <option key={x} value={x}>
            {counts ? t('demo.statusCount', { label: t(`demo.status_${x}`), n: formatCount(counts[x]) }) : t(`demo.status_${x}`)}
          </option>
        ))}
      </select>
    </div>
  );

  const end = (
    <>
      {s.isAdmin && (
        <button
          type="button"
          className="o-btn o-btn--secondary"
          onClick={() => {
            if (exportSafe.busy) return;
            exportSafe.begin('export');
            setSince('');
            setExporting(true);
          }}
        >
          {t('demo.export')}
        </button>
      )}
      <Pager page={page} pageSize={DEMO_PAGE_SIZE} total={total} onPage={setPage} />
    </>
  );

  return (
    <AdminPage title={t('menu.demo')} middle={filters} end={end}>
      {(changeSafe.error && !changing ? changeSafe.error : exportSafe.error && !exporting ? exportSafe.error : null) && (
        <p className="mo-adm-alert" role="alert">
          {changeSafe.error && !changing ? changeSafe.error : exportSafe.error}
        </p>
      )}
      {q.loading && !q.data ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} message={t(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : !q.data || q.data.rows.length === 0 ? (
        <Empty title={status ? t('demo.noMatch') : t('demo.empty')} help={status ? undefined : t('demo.emptyHelp')} />
      ) : (
        <div className="o-list__scroll" aria-busy={q.loading || undefined}>
          <table className="o-list mo-adm-demo-list">
            <thead>
              <tr>
                <th>{t('demo.receivedAt')}</th>
                <th>{t('demo.name')}</th>
                <th>{t('demo.email')}</th>
                <th>{t('demo.company')}</th>
                <th>{t('demo.ice')}</th>
                <th>{t('demo.size')}</th>
                <th>{t('demo.role')}</th>
                <th>{t('demo.source')}</th>
                <th>{t('demo.status')}</th>
                <th>{t('demo.followUp')}</th>
                <th>{t('demo.fileState')}</th>
                {s.canWrite && <th aria-hidden="true" />}
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((r) => (
                <tr key={r.id} className="mo-adm-row">
                  <td>{formatDateTime(r.createdAt)}</td>
                  <td data-strong>
                    {r.firstName} {r.lastName}
                  </td>
                  <td>{r.email}</td>
                  <td>{r.companyName}</td>
                  <td>{r.ice}</td>
                  <td>{r.companySize}</td>
                  <td>{r.jobRole ?? ''}</td>
                  <td>{r.heardFrom ?? ''}</td>
                  <td>
                    <DemoStatusBadge status={r.status} />
                  </td>
                  <td>
                    {r.statusAt && (
                      <span className="mo-adm-muted">
                        {t('demo.byOn', { name: r.statusByName ?? '?', at: formatDateTime(r.statusAt) })}
                        {r.statusNote ? ` — ${r.statusNote}` : ''}
                      </span>
                    )}
                    {r.companyId && <ActivationCell rows={activation.rows.filter((a) => a.companyId === r.companyId)} onChanged={activation.reload} />}
                  </td>
                  <td className="mo-adm-inline">
                    <DemoCompleteBadge row={r} />
                    <button
                      type="button"
                      className="o-btn o-btn--secondary"
                      aria-label={t('demo.fileFor', { name: `${r.firstName} ${r.lastName}` })}
                      onClick={() => setViewing(r)}
                    >
                      {t('demo.file')}
                    </button>
                  </td>
                  {s.canWrite && (
                    <td>
                      <button
                        type="button"
                        className="o-btn o-btn--secondary"
                        aria-label={t('demo.changeFor', { name: `${r.firstName} ${r.lastName}` })}
                        onClick={() => startChange(r)}
                      >
                        {t('demo.change')}
                      </button>
                      {s.canOnboard && r.companyId === null && (
                        <button
                          type="button"
                          className="o-btn o-btn--secondary"
                          aria-label={t('onboarding.convertFor', { name: `${r.firstName} ${r.lastName}` })}
                          onClick={() => setConverting(r)}
                        >
                          {t('onboarding.convert')}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {changing && (
        <SafeReasonDialog
          safe={changeSafe}
          title={t('demo.changeTitle', { name: `${changing.firstName} ${changing.lastName}` })}
          onClose={() => setChanging(null)}
          onConfirm={(reason) => void change(changing, reason)}
        >
          <div className="mo-auth__field">
            <label htmlFor={statusId}>{t('demo.newStatus')}</label>
            <select id={statusId} className="mo-adm-input" value={next} onChange={(e) => setNext(e.target.value as Status)}>
              {DEMO_STATUSES.map((x) => (
                <option key={x} value={x}>
                  {t(`demo.status_${x}`)}
                </option>
              ))}
            </select>
          </div>
        </SafeReasonDialog>
      )}
      {viewing && <DemoFileDialog row={viewing} onClose={() => setViewing(null)} />}
      {converting && <CreateCompanyDialog demo={converting} onClose={() => setConverting(null)} onCreated={() => { q.reload(); activation.reload(); }} />}
      {exporting && (
        <SafeReasonDialog safe={exportSafe} title={t('demo.exportTitle')} ready={since === '' || DAY_RE.test(since)} onClose={() => setExporting(false)} onConfirm={(reason) => void exportCsv(reason)}>
          <p className="mo-adm-reason__help">{t('demo.exportHelp')}</p>
          <div className="mo-auth__field">
            <label htmlFor={sinceId}>{t('demo.since')}</label>
            <DateInput id={sinceId} value={since || null} formatHint onChange={(iso) => setSince(iso ?? '')} />
          </div>
        </SafeReasonDialog>
      )}
    </AdminPage>
  );
}
