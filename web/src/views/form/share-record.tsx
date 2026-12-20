import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { Dialog } from '../dialog/Dialog';
import type { FormAction } from './types';

/** Internal link only. Leave out search, fragments, filters and all company data from navigation state. */
export function ShareRecord({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('views');
  const { pathname } = useLocation();
  const url = window.location.origin + pathname;
  const [manual, setManual] = useState(false);
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setManual(true);
    }
  }
  return (
    <Dialog title={t('actionsMenu.share')} onClose={onClose} buttons={[
      { label: t('actionsMenu.copyLink'), onClick: () => void copy(), primary: true, disabled: copied },
      { label: t('actionsMenu.close'), onClick: onClose },
    ]}>
      <p>{t('actionsMenu.access')}</p>
      <input className="o-input" aria-label={t('actionsMenu.link')} value={url} readOnly dir="ltr" onFocus={(e) => e.currentTarget.select()} />
      <p role="status">{copied ? t('actionsMenu.copied') : manual ? t('actionsMenu.manual') : ''}</p>
    </Dialog>
  );
}

export function shareRecord<R>(): FormAction<R> {
  return { id: 'share', labelKey: 'views:actionsMenu.share', reads: true, dialog: ShareRecord };
}
