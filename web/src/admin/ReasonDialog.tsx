// The reason every admin write carries (plan D6: 10 to 500 characters, written to the journal). Asked before
// the write is sent; it is the only confirmation (D1-bis: no code, no step-up).
// Counted as the API and the database count it (contract cleanReason: edges stripped of whitespace AND
// zero-width marks; characters = code points) and sent without a NUL byte.
import { cleanReason, noNul, REASON_MAX, REASON_MIN, reasonLength, visibleLength } from '@erp/contract';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../views/dialog/Dialog';

export { REASON_MAX, REASON_MIN };

export function reasonOk(r: string): boolean {
  const n = reasonLength(r);
  return noNul(r) && n >= REASON_MIN && n <= REASON_MAX && visibleLength(cleanReason(r)) >= REASON_MIN;
}

/**
 * children: the fields of the change itself (shown above the reason); ready = they hold a valid value.
 * The button stays off until both the fields and the reason are valid.
 * 1360: initialReason prefills the reason (still editable); confirmLabel renames the button; reasonCheck adds a
 * rule the reason must meet (e.g. "say ICE when the ICE is already known").
 */
export function ReasonDialog({
  title,
  children,
  ready = true,
  onConfirm,
  onClose,
  initialReason = '',
  confirmLabel,
  reasonCheck,
}: {
  title?: string;
  children?: ReactNode;
  ready?: boolean;
  onConfirm: (reason: string) => void;
  onClose: () => void;
  initialReason?: string;
  confirmLabel?: string;
  reasonCheck?: (reason: string) => boolean;
}) {
  const { t } = useTranslation('admin');
  const [reason, setReason] = useState(initialReason);
  const id = useId();
  const ok = ready && reasonOk(reason) && (reasonCheck ? reasonCheck(reason) : true);
  return (
    <Dialog
      title={title ?? t('reason.title')}
      onClose={onClose}
      centered
      buttons={[
        { label: confirmLabel ?? t('reason.confirm'), primary: true, disabled: !ok, onClick: () => ok && onConfirm(cleanReason(reason)) },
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
          maxLength={2 * REASON_MAX}
          aria-describedby={`${id}-help`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <p id={`${id}-help`} className="mo-adm-reason__help">
          {t('reason.help', { min: REASON_MIN, max: REASON_MAX })} {t('reason.count', { n: reasonLength(reason), max: REASON_MAX })}
        </p>
      </div>
    </Dialog>
  );
}
