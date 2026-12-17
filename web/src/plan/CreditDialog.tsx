import '../i18n/ns/views';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import '../views/bureau/bureau.css';
import { Dialog } from '../views/dialog/Dialog';

/** Render outside the assistant composer, including when the initiating window is narrow. */
export default function CreditDialog({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const { t } = useTranslation('plan');
  return createPortal(
    <Dialog
      title={t('credits.exhausted')}
      centered
      compact
      onClose={onClose}
      buttons={[{ label: t('credits.continue'), onClick: onClose }]}
    >
      <p>{t('credits.manual')}</p>
      {children}
    </Dialog>,
    document.body,
  );
}
