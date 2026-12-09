// Santé du système (GET /admin/v1/health): migration level, server time, database size, what the customer API
// runs with (yes / no only), the server jobs' last beats, inbox failures, the demo requests still new (0208),
// the last notice import nights.
// Honest by design (plan R7): a job never reported is "Inconnu", a beat older than twice its period is
// "En retard"; only a recent good beat is green. A flag never reported is "Inconnu", never "Oui".
import type { AdminHealthAnswer, z } from '@erp/contract';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatBytes, formatCount } from '../format';
import { formatDateTime } from '../i18n';
import { AdminPage } from '../Shell';
import { useAdminGet } from '../useAdminGet';

type Health = z.output<typeof AdminHealthAnswer>;
type JobState = Health['jobs'][number]['state'];
type Flag = Health['flags']['sms'];

const JOB_TONE: Record<JobState, string> = { ok: 'success', failed: 'danger', late: 'warning', unknown: 'neutral' };

function FlagBadge({ value }: { value: Flag }) {
  const { t } = useTranslation('admin');
  if (value === null) {
    return (
      <span className="o-badge" data-tone="neutral">
        {t('health.unknown')}
      </span>
    );
  }
  return (
    <span className="o-badge" data-tone={value === 'yes' ? 'success' : 'warning'}>
      {value === 'yes' ? t('common.yes') : t('common.no')}
    </span>
  );
}

function CountBadge({ n }: { n: number }) {
  return (
    <span className="o-badge" data-tone={n > 0 ? 'danger' : 'neutral'}>
      {formatCount(n)}
    </span>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="o-field">
      <span className="o-field__label">{label}</span>
      <span className="o-field__value o-field__text">{children}</span>
    </div>
  );
}

export function HealthView({ h }: { h: Health }) {
  const { t } = useTranslation('admin');
  return (
    <div className="o-form-bg">
      <div className="o-sheet">
        <h1 className="o-sheet__title">{t('menu.health')}</h1>
        <div className="o-sheet__groups">
          <div>
            <Row label={t('health.migration')}>
              <code dir="ltr">{h.lastMigration ?? t('health.unknown')}</code>
            </Row>
            <Row label={t('health.serverTime')}>{formatDateTime(h.serverTime)}</Row>
            <Row label={t('health.databaseSize')}>{formatBytes(h.databaseBytes)}</Row>
          </div>
          <div>
            <Row label={t('health.flag_sms')}>
              <FlagBadge value={h.flags.sms} />
            </Row>
            <Row label={t('health.flag_email')}>
              <FlagBadge value={h.flags.email} />
            </Row>
            <Row label={t('health.flag_aiClient')}>
              <FlagBadge value={h.flags.aiClient} />
            </Row>
            <Row label={t('health.flag_inboxReader')}>
              <FlagBadge value={h.flags.inboxReader} />
            </Row>
            <Row label={t('health.flagsAt')}>{h.flagsAt ? formatDateTime(h.flagsAt) : t('health.neverReported')}</Row>
          </div>
        </div>

        <section className="mo-adm-section" aria-labelledby="mo-adm-jobs">
          <h2 id="mo-adm-jobs" className="mo-adm-h2">
            {t('health.jobs')}
          </h2>
          <table className="o-list">
            <thead>
              <tr>
                <th className="mo-adm-grow">{t('health.job')}</th>
                <th>{t('health.state')}</th>
                <th>{t('health.lastBeat')}</th>
                <th>{t('health.lastOk')}</th>
                <th>{t('health.detail')}</th>
              </tr>
            </thead>
            <tbody>
              {h.jobs.map((j) => (
                <tr key={j.job} className="mo-adm-row" data-state={j.state}>
                  <td data-strong>{t(`health.job_${j.job}`)}</td>
                  <td>
                    <span className="o-badge" data-tone={JOB_TONE[j.state]}>
                      {t(`health.state_${j.state}`)}
                    </span>
                  </td>
                  <td>{j.at ? formatDateTime(j.at) : t('health.never')}</td>
                  <td>{j.lastOkAt ? formatDateTime(j.lastOkAt) : t('health.never')}</td>
                  <td dir="ltr">{j.detail ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="mo-adm-section" aria-labelledby="mo-adm-inbox">
          <h2 id="mo-adm-inbox" className="mo-adm-h2">
            {t('health.inbox')}
          </h2>
          <Row label={t('health.inboxFailed')}>
            <CountBadge n={h.inbox.failed} />
          </Row>
          <Row label={t('health.inboxStuck')}>
            <CountBadge n={h.inbox.stuckReading} />
          </Row>
        </section>

        <section className="mo-adm-section" aria-labelledby="mo-adm-demo">
          <h2 id="mo-adm-demo" className="mo-adm-h2">
            {t('health.demo')}
          </h2>
          <Row label={t('health.demoNew')}>
            <span className="mo-adm-inline">
              <span className="o-badge" data-tone={h.demoRequestsNew > 0 ? 'info' : 'neutral'}>
                {formatCount(h.demoRequestsNew)}
              </span>
              <Link to="/demandes">{t('health.demoOpen')}</Link>
            </span>
          </Row>
        </section>

        <section className="mo-adm-section" aria-labelledby="mo-adm-notices">
          <h2 id="mo-adm-notices" className="mo-adm-h2">
            {t('health.notices')}
          </h2>
          {h.noticeRuns.length === 0 ? (
            <Empty title={t('health.noRun')} />
          ) : (
            <table className="o-list">
              <thead>
                <tr>
                  <th>{t('health.startedAt')}</th>
                  <th>{t('health.endedAt')}</th>
                  <th data-num>{t('health.requests')}</th>
                  <th data-num>{t('health.newNotices')}</th>
                  <th data-num>{t('health.knownNotices')}</th>
                  <th data-num>{t('health.unreadable')}</th>
                  <th className="mo-adm-grow">{t('health.stopped')}</th>
                </tr>
              </thead>
              <tbody>
                {h.noticeRuns.map((n) => (
                  <tr key={n.startedAt} className="mo-adm-row">
                    <td>{formatDateTime(n.startedAt)}</td>
                    <td>{n.endedAt ? formatDateTime(n.endedAt) : t('health.running')}</td>
                    <td data-num>{formatCount(n.requests)}</td>
                    <td data-num>{formatCount(n.newNotices)}</td>
                    <td data-num>{formatCount(n.knownNotices)}</td>
                    <td data-num>{formatCount(n.unreadable)}</td>
                    <td>{n.stoppedReason ?? ''}</td>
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

export function HealthPage() {
  const { t } = useTranslation('admin');
  const q = useAdminGet<Health>('/health');
  const reload = (
    <button type="button" className="o-btn o-btn--secondary" onClick={q.reload} disabled={q.loading}>
      {t('health.reload')}
    </button>
  );
  return (
    <AdminPage title={t('menu.health')} plainTitle={!!q.data} end={reload}>
      {q.loading && !q.data ? (
        <Loading />
      ) : q.error && !q.data ? (
        <ErrorState error={q.error} message={t(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : q.data ? (
        <div aria-busy={q.loading || undefined}>
          <HealthView h={q.data} />
        </div>
      ) : null}
    </AdminPage>
  );
}
