// Paramètres généraux › Types d'activités (audit S5): the company's activity types (activity_types.list: the six
// seeded ones and those added), each with its default delay, active or not; "Ajouter un type" and "Modifier"
// (rename, delay, active) through activity_types.save (company.edit; the database refuses anyone else). A type
// is never deleted: it is switched off (an activity already planned keeps it).
import { activityTypesList, activityTypesSave, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { Dialog } from '../../views/dialog/Dialog';
import { activityTypeLabel } from '../../views/chatter/activity-type-label';
import { ErrorState, Loading } from '../../views/states/states';
import { activityTypeKey, nextSort } from './logic';

type ActivityType = OpOutput<typeof activityTypesList>[number];

function TypeDialog({ type, all, onClose }: { type: ActivityType | null; all: readonly ActivityType[]; onClose: () => void }) {
  const { t } = useTranslation('parametres');
  const { t: tv } = useTranslation('views');
  const client = useApiClient();
  const qc = useQueryClient();
  const id = useId();
  const [name, setName] = useState(type?.name ?? '');
  const [days, setDays] = useState(String(type?.defaultDays ?? 0));
  const [active, setActive] = useState(type?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const n = Number(days);
  const daysOk = days !== '' && Number.isInteger(n) && n >= 0 && n <= 365;
  const ready = !busy && name.trim() !== '' && daysOk;

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setFailure(null);
    try {
      await client.callOp(activityTypesSave, {
        id: type?.id ?? null,
        // a new type needs its key (letters and _), made from the name; an existing one keeps its own
        key: type ? null : activityTypeKey(name, all.map((x) => x.key)),
        name: name.trim(),
        icon: type?.icon ?? null,
        defaultDays: n,
        sort: type?.sort ?? nextSort(all),
        active,
      });
      await qc.invalidateQueries({ queryKey: [activityTypesList.name] });
      onClose();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t(type ? 'activityTypes.editTitle' : 'activityTypes.addTitle')}
      onClose={onClose}
      buttons={[
        { label: t('activityTypes.save'), primary: true, disabled: !ready, onClick: () => void save() },
        { label: tv('dialog.cancel'), onClick: onClose },
      ]}
    >
      <div className="mo-activity-types__form">
        <label className="mo-activity-types__label" htmlFor={`${id}-name`}>
          {t('activityTypes.name')}
        </label>
        <input id={`${id}-name`} className="mo-activity-types__input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        <label className="mo-activity-types__label" htmlFor={`${id}-days`}>
          {t('activityTypes.defaultDays')}
        </label>
        <input id={`${id}-days`} className="mo-activity-types__input" inputMode="numeric" value={days} aria-invalid={!daysOk} onChange={(e) => setDays(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))} />
        {type && (
          <label className="o-settings__desc mo-activity-types__check">
            <input type="checkbox" className="o-check" checked={active} onChange={(e) => setActive(e.target.checked)} /> {t('activityTypes.active')}
          </label>
        )}
      </div>
      {!daysOk && (
        <div className="o-field__error" role="alert">
          {t('activityTypes.daysBad')}
        </div>
      )}
      {failure !== null && <ErrorState error={failure} />}
    </Dialog>
  );
}

/** The list and its two buttons (inside a settings box of Paramètres généraux). */
export function ActivityTypesBox() {
  const { t } = useTranslation('parametres');
  const q = useOp(activityTypesList, {});
  const [editing, setEditing] = useState<ActivityType | 'new' | null>(null);
  if (q.isPending) return <Loading rows={2} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const rows = [...q.data].sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  return (
    <>
      {rows.length === 0 ? (
        <div className="o-settings__desc">{t('activityTypes.empty')}</div>
      ) : (
        <table className="mo-activity-types" aria-label={t('activityTypes.title')}>
          <thead>
            <tr>
              <th scope="col">{t('activityTypes.name')}</th>
              <th scope="col">{t('activityTypes.defaultDays')}</th>
              <th scope="col">{t('activityTypes.state')}</th>
              <th scope="col" aria-label={t('activityTypes.edit')} />
            </tr>
          </thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.id} data-active={x.active || undefined}>
                <td>{activityTypeLabel(x.name, x.key)}</td>
                <td>{t('activityTypes.days', { count: x.defaultDays })}</td>
                <td className={x.active ? undefined : 'mo-activity-types__off'}>{t(x.active ? 'activityTypes.on' : 'activityTypes.off')}</td>
                <td>
                  <button type="button" className="mo-activity-types__edit" aria-label={t('activityTypes.editOne', { name: activityTypeLabel(x.name, x.key) })} onClick={() => setEditing(x)}>
                    {t('activityTypes.edit')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button type="button" className="o-btn o-btn--secondary mo-activity-types__add" onClick={() => setEditing('new')}>
        {t('activityTypes.add')}
      </button>
      {editing !== null && <TypeDialog type={editing === 'new' ? null : editing} all={q.data} onClose={() => setEditing(null)} />}
    </>
  );
}
