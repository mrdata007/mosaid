// The reason every admin write carries (plan D6: 10 to 500 characters, written to the journal). Asked before
// the write is sent; it is the only confirmation (D1-bis: no code, no step-up).
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../views/dialog/Dialog';

export const REASON_MIN = 10;
export const REASON_MAX = 500;

export function reasonOk(r: string): boolean {
  const n = r.trim().length;
  return n >= REASON_MIN && n <= REASON_MAX;
}

/**
 * children: the fields of the change itself (shown above the reason); ready = they hold a valid value.
 * The button stays off until both the fields and the reason are valid.
 */
export function ReasonDialog({
  title,
  children,
  ready = true,
  onConfirm,
  onClose,
}: {
  title?: string;
  children?: ReactNode;
  ready?: boolean;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('admin');
  const [reason, setReason] = useState('');
  const id = useId();
  const ok = ready && reasonOk(reason);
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
      {children}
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
