// ReasonDialog for a write guarded by useSafeWrite: it stays open while the write is sent (button off and
// « Enregistrement… », no way to close it), shows the refusal inside itself (the typed fields and reason stay),
// and waits for the reload after an unclear failure. The caller closes it only when the write went through.
import type { ComponentProps, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ReasonDialog } from './ReasonDialog';

export function SafeReasonDialog({
  safe,
  ready = true,
  onClose,
  children,
  ...rest
}: Omit<ComponentProps<typeof ReasonDialog>, 'confirmLabel' | 'children'> & {
  safe: { busy: boolean; checking: boolean; error: string | null; clearError: () => void };
  children?: ReactNode;
}) {
  const { t } = useTranslation('admin');
  return (
    <ReasonDialog
      {...rest}
      ready={ready && !safe.busy && !safe.checking}
      confirmLabel={safe.busy ? t('reason.saving') : undefined}
      onClose={() => {
        if (safe.busy) return; // the write is on its way: the dialog stays until it is answered
        safe.clearError();
        onClose();
      }}
    >
      {children}
      {safe.error && (
        <p className="mo-adm-alert" role="alert">
          {safe.error}
        </p>
      )}
    </ReasonDialog>
  );
}
