// Équipe (plan D1): the staff list (GET /admin/v1/staff). Staff are created and reset by the server CLI only;
// here an admin can disable one (with a written reason). Role lecture sees no write button,
// exploitation neither (the server answers forbidden_role: disabling staff is an admin action).
import type { AdminStaffAnswer, z } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatDateTime } from '../i18n';
import { SafeReasonDialog } from '../SafeReasonDialog';
import { usePinGate } from '../security/PinGate';
import { PinSettings } from '../security/PinSettings';
import { useAdminSession } from '../session';
import { AdminPage } from '../Shell';
import { useAdminGet } from '../useAdminGet';
import { useSafeWrite } from '../useSafeWrite';

type Answer = z.output<typeof AdminStaffAnswer>;
type Row = Answer['rows'][number];

export function StaffPage() {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const { withPin } = usePinGate();
  const toast = useToast();
  const q = useAdminGet<Answer>('/staff');
  const [disabling, setDisabling] = useState<Row | null>(null);
  const safe = useSafeWrite(q.data, q.reload, t('staff.checkFirst'));

  function startDisable(row: Row) {
    if (safe.busy) return;
    safe.begin(row.id);
    setDisabling(row);
  }

  async function disable(row: Row, reason: string) {
    const done = await safe.run(row.id, (clientEventId) => withPin(() => s.api.write(`/staff/${encodeURIComponent(row.id)}/disable`, {}, { reason, clientEventId })));
    if (!done) return;
    setDisabling(null);
    toast.success(t('staff.disabledToast', { name: row.displayName }));
    q.reload();
  }

  const state = (r: Row) => (!r.active ? t('staff.disabled') : r.locked ? t('staff.locked') : r.mustChangePassword ? t('staff.mustChange') : t('staff.active'));
  const tone = (r: Row) => (!r.active ? 'neutral' : r.locked ? 'danger' : r.mustChangePassword ? 'warning' : 'success');

  return (
    <AdminPage title={t('menu.staff')}>
      {safe.error && !disabling && (
        <p className="mo-adm-alert" role="alert">
          {safe.error}
        </p>
      )}
      {q.loading && !q.data ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} message={t(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : !q.data || q.data.rows.length === 0 ? (
        <Empty title={t('staff.empty')} />
      ) : (
        <div className="o-list__scroll" aria-busy={q.loading || undefined}>
          <table className="o-list">
            <thead>
              <tr>
                <th>{t('staff.email')}</th>
                <th className="mo-adm-grow">{t('staff.name')}</th>
                <th>{t('staff.role')}</th>
                <th>{t('staff.state')}</th>
                <th>{t('staff.lastLogin')}</th>
                {s.isAdmin && <th aria-hidden="true" />}
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((r) => (
                <tr key={r.id} className="mo-adm-row">
                  <td data-strong>{r.email}</td>
                  <td>{r.id === s.session?.staffId ? t('staff.you', { name: r.displayName }) : r.displayName}</td>
                  <td>{t(`role.${r.role}`)}</td>
                  <td>
                    <span className="o-badge" data-tone={tone(r)}>
                      {state(r)}
                    </span>
                  </td>
                  <td>{r.lastLoginAt ? formatDateTime(r.lastLoginAt) : t('staff.never')}</td>
                  {s.isAdmin && (
                    <td data-num>
                      {r.active && r.id !== s.session?.staffId && (
                        <button type="button" className="o-btn o-btn--secondary" onClick={() => startDisable(r)}>
                          {t('staff.disable')}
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
      <PinSettings />
      {disabling && (
        <SafeReasonDialog safe={safe} title={t('staff.disableTitle', { name: disabling.displayName })} onClose={() => setDisabling(null)} onConfirm={(reason) => void disable(disabling, reason)} />
      )}
    </AdminPage>
  );
}
