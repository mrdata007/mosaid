// "Planifier une activité" (catalogue V-03-chatter, V-03-dialog-planifier-activite.jpg): type (default
// "À faire"), résumé, due date (default today + the type's days), assignee (the person by default), note.
// Footer: Planifier · Planifier & Marquer comme fait · Fait & Planifier suivant · Annuler. Every write is
// an op (activities.plan / activities.done); the database checks the type, the assignee and the date.
import { activitiesDone, activitiesPlan, activityTypesList, membersPick, type RecordType, type z } from '@erp/contract';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { Dialog } from '../dialog/Dialog';
import { CaretDownIcon } from '../icons';
import { DateInput } from '../form/DateInput';
import { ErrorState, Loading } from '../states/states';
import { activityTypeLabel } from './activity-type-label';
import { isoDatePlus } from './time';

type Ref = { recordType: z.infer<typeof RecordType>; recordId: string };

export function ActivityDialog({ record, me, now, onClose, onSaved }: { record: Ref; me: string | undefined; now: Date; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation('views');
  const types = useOp(activityTypesList, {});
  const members = useOp(membersPick, { q: null });
  if (types.isPending || members.isPending)
    return (
      <Dialog title={t('chatter.plan.title')} onClose={onClose} buttons={[{ label: t('chatter.plan.cancel'), onClick: onClose }]}>
        <Loading rows={3} />
      </Dialog>
    );
  if (types.isError || members.isError)
    return (
      <Dialog title={t('chatter.plan.title')} onClose={onClose} buttons={[{ label: t('chatter.plan.cancel'), onClick: onClose }]}>
        <ErrorState error={types.error ?? members.error} onRetry={() => void (types.isError ? types.refetch() : members.refetch())} />
      </Dialog>
    );
  const active = types.data.filter((x) => x.active).sort((a, b) => a.sort - b.sort);
  const meId = members.data.find((m) => m.displayName === me)?.userId ?? members.data[0]?.userId ?? '';
  return <ActivityForm record={record} types={active} members={members.data} meId={meId} now={now} onClose={onClose} onSaved={onSaved} />;
}

type Types = z.infer<typeof activityTypesList.output>;
type Members = z.infer<typeof membersPick.output>;

function ActivityForm({ record, types, members, meId, now, onClose, onSaved }: { record: Ref; types: Types; members: Members; meId: string; now: Date; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const id = useId();
  const firstType = types.find((x) => x.key === 'todo') ?? types[0];
  const blank = useMemo(
    () => ({ typeId: firstType?.id ?? '', summary: '', note: '', due: isoDatePlus(now, firstType?.defaultDays ?? 0), dueTouched: false, assignee: meId, eventId: crypto.randomUUID() }),
    [firstType, meId, now],
  );
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const phone = useMediaQuery('(width < 48em)');
  const [more, setMore] = useState(false);

  const setType = (typeId: string) => {
    const ty = types.find((x) => x.id === typeId);
    setF({ ...f, typeId, due: f.dueTouched || !ty ? f.due : isoDatePlus(now, ty.defaultDays) });
  };

  /** then: 'close' | 'done' (mark it done at once) | 'next' (done, then a fresh dialog). */
  const submit = async (then: 'close' | 'done' | 'next') => {
    if (busy || !f.typeId || !f.assignee) return;
    setBusy(true);
    setFailure(null);
    try {
      const planned = await client.callOp(activitiesPlan, {
        recordType: record.recordType,
        recordId: record.recordId,
        activityTypeId: f.typeId,
        summary: f.summary,
        note: f.note,
        dueDate: f.due,
        assignedUserId: f.assignee,
        clientEventId: f.eventId,
      });
      if (then !== 'close') await client.callOp(activitiesDone, { activityId: planned.id, feedback: null });
      onSaved();
      if (then === 'next') setF({ ...blank, eventId: crypto.randomUUID() });
      else onClose();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  };

  const ready = !busy && f.typeId !== '' && f.assignee !== '' && f.due !== '';
  const others = [
    { label: t('chatter.plan.scheduleDone'), saves: true, disabled: !ready, onClick: () => void submit('done') },
    { label: t('chatter.plan.doneNext'), saves: true, disabled: !ready, onClick: () => void submit('next') },
  ];
  const schedule = { label: t('chatter.plan.schedule'), primary: true, disabled: !ready, onClick: () => void submit('close') };
  const cancel = { label: t('chatter.plan.cancel'), onClick: onClose };
  // Phone: one main choice; the two "also mark done" actions wait under "Plus".
  const buttons = phone
    ? [schedule, cancel, { label: t('chatter.plan.more'), onClick: () => setMore(!more) }, ...(more ? others : [])]
    : [schedule, ...others, cancel];
  return (
    <Dialog
      title={t('chatter.plan.title')}
      centered
      onClose={onClose}
      buttons={buttons}
    >
      <div className="o-activity-form">
        <div className="o-activity-form__group">
          <label className="o-activity-form__label" htmlFor={`${id}-type`}>
            {t('chatter.plan.type')}
          </label>
          <span className="o-activity-form__select">
            <select id={`${id}-type`} className="o-activity-form__input" value={f.typeId} onChange={(e) => setType(e.target.value)}>
              {types.map((x) => (
                <option key={x.id} value={x.id}>
                  {activityTypeLabel(x.name, x.key)}
                </option>
              ))}
            </select>
            <CaretDownIcon className="o-activity-form__caret" />
          </span>
          <label className="o-activity-form__label" htmlFor={`${id}-summary`}>
            {t('chatter.plan.summary')}
          </label>
          <input
            id={`${id}-summary`}
            className="o-activity-form__input"
            maxLength={200}
            placeholder={t('chatter.plan.summaryPlaceholder')}
            value={f.summary}
            onChange={(e) => setF({ ...f, summary: e.target.value })}
          />
        </div>
        <div className="o-activity-form__group">
          <label className="o-activity-form__label" htmlFor={`${id}-due`}>
            {t('chatter.plan.due')}
          </label>
          <DateInput id={`${id}-due`} value={f.due} required invalid={false} onChange={(v) => setF({ ...f, due: v ?? '', dueTouched: true })} />
          <label className="o-activity-form__label" htmlFor={`${id}-assignee`}>
            {t('chatter.plan.assignee')}
          </label>
          <span className="o-activity-form__select">
            <select id={`${id}-assignee`} className="o-activity-form__input" value={f.assignee} onChange={(e) => setF({ ...f, assignee: e.target.value })}>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName}
                </option>
              ))}
            </select>
            <CaretDownIcon className="o-activity-form__caret" />
          </span>
        </div>
        <textarea
          className="o-activity-form__note"
          aria-label={t('chatter.plan.notePlaceholder')}
          placeholder={t('chatter.plan.notePlaceholder')}
          maxLength={2000}
          value={f.note}
          onChange={(e) => setF({ ...f, note: e.target.value })}
        />
      </div>
      {failure !== null && <ErrorState error={failure} />}
    </Dialog>
  );
}
