import { timesheetsLog } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useApiClient } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { formatDateValue } from '../../views/list/widgets';
import { useToast } from '../../views/states/states';
import { ProjectEvent, refusalOf } from './events';
import { formatMinutes, lineErrors, parseHours, todayCasablanca } from './logic';
import type { Task } from './tasks';
import { pk, Refusal, Row } from './ui';

export const elapsedSeconds = (start: number, end: number) => Math.max(0, Math.floor((end - start) / 1000));
const k = (s: string) => pk('timer.' + s);
const divider = ' · ';

export function TaskTimer({ rec, onClose }: { rec: Task; onClose: () => void }) {
  const client = useApiClient();
  const queries = useQueryClient();
  const toast = useToast();
  const label = useLabel();
  const [event] = useState(() => new ProjectEvent());
  const [started] = useState(() => Date.now());
  const workDate = todayCasablanca(new Date(started));
  const [seconds, setSeconds] = useState(0);
  const [hours, setHours] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [discard, setDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [error, setError] = useState<unknown>(null);
  const [uncertain, setUncertain] = useState(false);
  const running = hours === null;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setSeconds(elapsedSeconds(started, Date.now())), 1000);
    return () => window.clearInterval(timer);
  }, [started, running]);

  const errors = lineErrors({ workDate, hours: hours ?? '' }, todayCasablanca());
  const invalid = !!errors.hours || !!errors.workDate;
  function stop() {
    const elapsed = elapsedSeconds(started, Date.now());
    setSeconds(elapsed);
    setHours(formatMinutes(Math.floor(elapsed / 60)));
  }
  async function save() {
    if (hours === null || invalid || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(timesheetsLog, {
        clientEventId: event.current, employeeId: null, projectId: rec.projectId, taskId: rec.id,
        workDate, minutes: parseHours(hours)!, note: note.trim(),
      });
    } catch (e) {
      const before = event.current;
      event.afterFailure(refusalOf(e));
      setUncertain(before === event.current);
      setError(e);
      writing.current = false;
      setBusy(false);
      return;
    }
    onClose();
    toast.success(label(pk('lines.logged')));
    void queries.invalidateQueries();
  }
  const close = () => { if (!busy) setDiscard(true); };
  if (discard) return <Dialog title={label(k('leave'))} onClose={() => setDiscard(false)}
    buttons={[
      { label: label(k('stay')), primary: true, onClick: () => setDiscard(false) },
      { label: label(k('close')), destructive: true, onClick: onClose },
    ]}><p>{label(k(uncertain ? 'unknown' : 'discard'))}</p></Dialog>;
  return <Dialog title={label(k('title'))} onClose={close} buttons={[
    running ? { label: label(k('stop')), primary: true, onClick: stop } :
      { label: label(k(uncertain ? 'retry' : 'save')), primary: true, disabled: busy || invalid, onClick: () => void save() },
    { label: label(k('cancel')), disabled: busy, onClick: close },
  ]}>
    <p><bdi>{rec.projectName}</bdi>{divider}<bdi>{rec.title}</bdi></p>
    <p><bdi dir="ltr">{formatDateValue(workDate)}</bdi>{divider}
      <strong role="timer" dir="ltr">{formatMinutes(Math.floor(seconds / 60)) + ':' + String(seconds % 60).padStart(2, '0')}</strong>
    </p>
    <p>{label(k(running ? 'running' : 'review'))}</p>
    {hours !== null && <>
      <Row labelKey={pk('fields.hours')}>{id => <input id={id} className="o-field__input" value={hours} dir="ltr"
        disabled={busy || uncertain} aria-invalid={!!errors.hours}
        onChange={e => { setHours(e.target.value); setError(null); }} />}</Row>
      {invalid && <p role="alert">{label(pk(errors.workDate ? 'errors.future' : 'errors.hours'))}</p>}
    </>}
    <Row labelKey={pk('fields.note')}>{id => <input id={id} className="o-field__input" maxLength={500} value={note}
      disabled={busy || uncertain} onChange={e => { setNote(e.target.value); setError(null); }} />}</Row>
    {uncertain && <p role="alert">{label(k('unknown'))}</p>}
    <Refusal error={error} />
  </Dialog>;
}
