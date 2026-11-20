// The reason every admin write carries (plan D6: 10 to 500 characters, written to the journal). Asked before
// the write is sent; the write then asks for the code if the server wants one (StepUp).
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../views/dialog/Dialog';

export const REASON_MIN = 10;
export const REASON_MAX = 500;

export function reasonOk(r: string): boolean {
  const n = r.trim().length;
  return n >= REASON_MIN && n <= REASON_MAX;
}

export function ReasonDialog({ title, onConfirm, onClose }: { title?: string; onConfirm: (reason: string) => void; onClose: () => void }) {
  const { t } = useTranslation('admin');
  const [reason, setReason] = useState('');
  const id = useId();
  const ok = reasonOk(reason);
  return (
    <Dialog
      title={title ?? t('reason.title')}
      onClose={onClose}
      centered
      buttons={[
        { label: t('reason.confirm'), primary: true, disabled: !ok, onClick: () => ok && onConfirm(reason.trim()) },
        { label: t('reason.cancel'), onClick: onClose },
      ]}
    >
      <div className="mo-auth__field">
        <label htmlFor={id}>{t('reason.label')}</label>
        <textarea
          id={id}
          className="mo-adm-reason"
          rows={4}
          maxLength={REASON_MAX}
          aria-describedby={`${id}-help`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <p id={`${id}-help`} className="mo-adm-reason__help">
          {t('reason.help', { min: REASON_MIN, max: REASON_MAX })} {t('reason.count', { n: reason.trim().length, max: REASON_MAX })}
        </p>
      </div>
    </Dialog>
  );
}
