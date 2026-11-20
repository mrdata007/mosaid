// Pointage › a day corrected on a VALIDATED sheet (audit C4; attendance.day_correct, attendance.approve + a fresh PIN):
// the server adds a reversal row and, unless the day is cancelled, the corrected row; the validated sheet itself
// never changes. A reason is required. Event id: one per dialog AND content (events.ts rule): the same correction
// sent again after a lost answer or a cancelled PIN goes with the same id (the server answers the first result);
// another content is another write. The PIN is asked by the API client's step-up.
import { attendanceDayCorrect } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../api/query';
import { Dialog } from '../../views/dialog/Dialog';
import { useToast } from '../../views/states/states';
import { withEvent } from './events';
import { correctDraftOf, correctionChanges, dayCorrectContent, formatMinutes, NOTHING_WRITTEN, refusalOf, type CorrectDraft, type CorrectState, type DayRow, type Refusal } from './logic';
import { RefusalLine } from './ui';

const STATES: readonly CorrectState[] = ['present', 'demi', 'absent', 'cancel'];
const OT_STEP = 30;
const OT_MAX = 480;
const STEPS = Array.from({ length: OT_MAX / OT_STEP + 1 }, (_, i) => i * OT_STEP);
/** The usual steps, plus the row's own value when it is another one (the server takes up to 1440). */
export const overtimeChoices = (current: number) => [...new Set([...STEPS, current])].sort((a, b) => a - b);

/** The key of one correction: the dialog and its content (a changed correction is a new write). */
export const correctKey = (dialog: string, content: unknown) => `day.correct:${dialog}:${JSON.stringify(content)}`;

export function DayCorrectDialog({ day, onClose }: { day: DayRow; onClose: () => void }) {
  const { t } = useTranslation('pointage');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const reasonId = useId();
  const otId = useId();
  const stateName = useId();
  const [dialog] = useState(() => crypto.randomUUID());
  const [d, setD] = useState<CorrectDraft>(() => correctDraftOf(day));
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const sending = useRef(false);
  const set = (patch: Partial<CorrectDraft>) => (setD((x) => ({ ...x, ...patch })), setMissing(false));

  async function send() {
    const content = dayCorrectContent(day.id, d);
    if (content === 'reason') {
      setMissing(true);
      return;
    }
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await withEvent(correctKey(dialog, content), (clientEventId) => client.callOp(attendanceDayCorrect, { clientEventId, ...content }));
      await queryClient.invalidateQueries();
      toast.success(t('correct.done'));
      onClose();
    } catch (e) {
      const r = refusalOf(e);
      setRefusal(r);
      if (NOTHING_WRITTEN.includes(r) || r === 'other') await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const noOvertime = d.state === 'absent' || d.state === 'cancel';
  // nothing changed from the row as it is: nothing to send
  const changed = correctionChanges(day, d);
  return (
    <Dialog
      title={t('correct.title', { name: day.displayName })}
      onClose={onClose}
      buttons={[
        { label: t('correct.send'), primary: true, disabled: busy || !changed, onClick: () => void send() },
        { label: t('add.cancel'), disabled: busy, onClick: onClose },
      ]}
    >
      <p className="o-pt-muted">{t('correct.help')}</p>
      <fieldset className="o-pt-cin-choice">
        <legend className="o-field__label">{t('correct.state')}</legend>
        {STATES.map((s) => (
          <label key={s} className="o-pt-radio">
            <input type="radio" name={stateName} checked={d.state === s} onChange={() => set({ state: s })} />
            {s === 'cancel' ? t('correct.cancelDay') : t(`state.${s}`)}
          </label>
        ))}
      </fieldset>
      <div className="o-field">
        <label className="o-field__label" htmlFor={otId}>
          {t('col.overtime')}
        </label>
        <div className="o-field__value">
          <select id={otId} className="o-field__input" disabled={noOvertime} value={noOvertime ? 0 : d.overtimeMinutes} onChange={(e) => set({ overtimeMinutes: Number(e.target.value) })}>
            {overtimeChoices(day.overtimeMinutes).map((m) => (
              <option key={m} value={m}>
                {formatMinutes(m)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="o-field o-pt-reason">
        <label className="o-field__label" htmlFor={reasonId}>
          {t('correct.reason')}
        </label>
        <div className="o-field__value">
          <textarea id={reasonId} className="o-field__input o-pt-input" rows={3} maxLength={500} value={d.reason} onChange={(e) => set({ reason: e.target.value })} />
          {missing && (
            <span className="o-pt-field-error" role="alert">
              {t('office.reasonRequired')}
            </span>
          )}
        </div>
      </div>
      {!changed && <p className="o-pt-muted">{t('correct.unchanged')}</p>}
      <RefusalLine refusal={refusal} />
    </Dialog>
  );
}
