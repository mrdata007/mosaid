// Infrastructure (GET /admin/v1/diagnostics/infra): nightly off-site backup (red when older than 26 h or failed), the
// backup check, the database (size, last migration, server time) and the background jobs. Honest by design: a job or a
// backup that never reported is « Inconnu », never green.
import type { z } from '@erp/contract';
import { BACKUP_STALE_HOURS, type AdminInfraAnswer } from '../../../../contract/src/admin-diagnostics';
import { ErrorState } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatBytes } from '../format';
import { formatDateTime } from '../i18n';
import { AdminPage } from '../Shell';
import { useAdminGet } from '../useAdminGet';
import { CardSkeleton, formatAge, Pill, useDx, type Tone } from './shared';

type Infra = z.output<typeof AdminInfraAnswer>;
type State = 'ok' | 'failed' | 'stale' | 'unknown' | 'late';

const TONE: Record<State, Tone> = { ok: 'success', failed: 'danger', stale: 'danger', late: 'warning', unknown: 'neutral' };
const when = (iso: string | null, never: string) => (iso ? <time dateTime={iso}>{formatDateTime(iso)}</time> : never);

export function InfraView({ d }: { d: Infra }) {
  const { t } = useDx();
  const b = d.backup;
  const bad = b !== null && (b.state === 'failed' || b.state === 'stale');
  return (
    <div className="mo-dx">
      <div className="mo-dx-cards">
        <section className="mo-dx-card" data-tone={bad ? 'danger' : undefined} aria-labelledby="mo-dx-backup">
          <h2 id="mo-dx-backup">{t('infra.backup')}</h2>
          {b === null ? (
            // TODO(backup-status): nothing exposes the backup yet (the server has sent no heartbeat route); wire it here.
            <p className="mo-dx-note">{t('infra.notWired')}</p>
          ) : (
            <>
              <div>
                <Pill tone={TONE[b.state]}>{t(`infra.state_${b.state}`)}</Pill>
              </div>
              <div className="mo-dx-big">{b.at ? formatDateTime(b.at) : t('common.never')}</div>
              <dl className="mo-dx-kv">
                <dt>{t('infra.age')}</dt>
                <dd>{b.ageSeconds === null ? t('common.none') : formatAge(t, b.ageSeconds)}</dd>
                <dt>{t('infra.lastOk')}</dt>
                <dd>{when(b.lastOkAt, t('common.never'))}</dd>
                <dt>{t('infra.size')}</dt>
                <dd>{b.sizeBytes === null ? t('common.none') : formatBytes(b.sizeBytes)}</dd>
                <dt>{t('infra.checksum')}</dt>
                <dd dir="ltr">{b.checksum ? `${b.checksum.slice(0, 16)}…` : t('common.none')}</dd>
              </dl>
              {b.state === 'unknown' && <p className="mo-dx-note">{t('infra.neverReported')}</p>}
              <p className="mo-dx-note">{t('infra.staleHint', { hours: BACKUP_STALE_HOURS })}</p>
              <p className="mo-dx-note">{t('infra.source')}</p>
            </>
          )}
        </section>

        <section className="mo-dx-card" aria-labelledby="mo-dx-check">
          <h2 id="mo-dx-check">{t('infra.backupCheck')}</h2>
          {d.backupCheck === null ? (
            <p className="mo-dx-note">{t('infra.notWired')}</p>
          ) : (
            <>
              <div>
                <Pill tone={TONE[d.backupCheck.state]}>{t(`infra.state_${d.backupCheck.state}`)}</Pill>
              </div>
              <dl className="mo-dx-kv">
                <dt>{t('infra.lastBeat')}</dt>
                <dd>{when(d.backupCheck.at, t('common.never'))}</dd>
                <dt>{t('infra.lastOk')}</dt>
                <dd>{when(d.backupCheck.lastOkAt, t('common.never'))}</dd>
              </dl>
            </>
          )}
        </section>

        <section className="mo-dx-card" aria-labelledby="mo-dx-db">
          <h2 id="mo-dx-db">{t('infra.database')}</h2>
          <div className="mo-dx-big">{formatBytes(d.databaseBytes)}</div>
          <dl className="mo-dx-kv">
            <dt>{t('infra.migration')}</dt>
            <dd dir="ltr">
              <code>{d.lastMigration ?? t('common.none')}</code>
            </dd>
            <dt>{t('infra.serverTime')}</dt>
            <dd>{when(d.serverTime, t('common.none'))}</dd>
          </dl>
        </section>
      </div>

      <section aria-labelledby="mo-dx-jobs">
        <h2 id="mo-dx-jobs">{t('infra.jobs')}</h2>
        <div className="mo-dx-scroll">
          <table className="mo-dx-table">
            <thead>
              <tr>
                <th>{t('infra.job')}</th>
                <th>{t('infra.state')}</th>
                <th>{t('infra.lastBeat')}</th>
                <th>{t('infra.lastOk')}</th>
                <th>{t('infra.detail')}</th>
              </tr>
            </thead>
            <tbody>
              {d.jobs.map((j) => (
                <tr key={j.job}>
                  <td>{t(`infra.job_${j.job}`)}</td>
                  <td>
                    <Pill tone={TONE[j.state]}>{j.state === 'ok' ? t('infra.job_state_ok') : t(`infra.state_${j.state}`)}</Pill>
                  </td>
                  <td>{when(j.at, t('common.never'))}</td>
                  <td>{when(j.lastOkAt, t('common.never'))}</td>
                  <td dir="ltr">{j.detail ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function InfraPage() {
  const { t } = useDx();
  const q = useAdminGet<Infra>('/diagnostics/infra');
  const reload = (
    <button type="button" className="o-btn o-btn--secondary" onClick={q.reload} disabled={q.loading}>
      {t('common.reload')}
    </button>
  );
  return (
    <AdminPage title={t('infra.title')} end={reload}>
      {q.loading && !q.data ? (
        <div className="mo-dx">
          <div className="mo-dx-cards">
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
          </div>
        </div>
      ) : q.error && !q.data ? (
        <ErrorState error={q.error} message={t(adminErrorKey(q.error), { ns: 'admin' })} onRetry={q.reload} />
      ) : q.data ? (
        <div aria-busy={q.loading || undefined}>
          <InfraView d={q.data} />
        </div>
      ) : null}
    </AdminPage>
  );
}
