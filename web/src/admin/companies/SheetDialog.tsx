// The access sheet made by staff (slice A8): the customer app's address, the identifier (the person's phone),
// the temporary password and its end, Imprimer / Copier — the credential plan's printable layout
// (web/src/auth/access-sheet.css: on paper, the sheet alone). Shown ONCE: it lives in this component's state
// only (never in storage, the address bar, a log or a cache); closing forgets it. sheet === null = a replay
// of the same action: the password is stored nowhere, so it cannot be shown again ("déjà créé — réimprimer
// une fiche" = a new sheet, a new journalled action).
import type { AdminAccessSheet, z } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import '../../auth/access-sheet.css';
import { Dialog } from '../../views/dialog/Dialog';
import { useToast } from '../../views/states/states';

export type AccessSheet = z.output<typeof AdminAccessSheet>;

const untilFmt = new Intl.DateTimeFormat('fr-FR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Africa/Casablanca',
});

/** "27/11/2026 10:00" (Casablanca time) from the server's ISO end. */
export function sheetUntil(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : untilFmt.format(d);
}

export function SheetDialog({ name, sheet, onClose, extra }: { name: string; sheet: AccessSheet | null; onClose: () => void; extra?: { label: string; onClick: () => void } }) {
  const { t } = useTranslation('admin');
  const toast = useToast();
  const [copyFailed, setCopyFailed] = useState(false);

  if (sheet === null) {
    return (
      <Dialog
        title={t('sheet.replayTitle')}
        onClose={onClose}
        centered
        buttons={[...(extra ? [{ label: extra.label, primary: true, onClick: extra.onClick }] : []), { label: t('sheet.close'), primary: !extra, onClick: onClose }]}
      >
        <p role="note">{t('sheet.replay')}</p>
      </Dialog>
    );
  }

  async function copy(s: AccessSheet) {
    const text = [
      t('sheet.title'),
      `${t('sheet.address')} : ${s.appUrl}`,
      `${t('sheet.login')} : ${s.login}`,
      `${t('sheet.password')} : ${s.temporaryPassword}`,
      t('sheet.until', { date: sheetUntil(s.expiresAt) }),
      t('sheet.once'),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopyFailed(false);
      toast.success(t('sheet.copied'));
    } catch {
      setCopyFailed(true);
      toast.warning(t('sheet.copyByHand'));
    }
  }

  return (
    <Dialog
      title={t('sheet.title')}
      onClose={onClose}
      centered
      buttons={[
        { label: t('sheet.print'), primary: true, onClick: () => window.print() },
        { label: t('sheet.copy'), onClick: () => void copy(sheet) },
        ...(extra ? [{ label: extra.label, onClick: extra.onClick }] : []),
        { label: t('sheet.close'), onClick: onClose },
      ]}
    >
      <div className="mo-sheet" data-testid="access-sheet">
        <p className="mo-sheet__head">{t('sheet.for', { name })}</p>
        <dl className="mo-sheet__lines">
          <dt>{t('sheet.address')}</dt>
          <dd dir="ltr">{sheet.appUrl}</dd>
          <dt>{t('sheet.login')}</dt>
          <dd dir="ltr">{sheet.login}</dd>
          <dt>{t('sheet.password')}</dt>
          <dd dir="ltr" className="mo-sheet__password">
            {sheet.temporaryPassword}
          </dd>
        </dl>
        <p>{t('sheet.until', { date: sheetUntil(sheet.expiresAt) })}</p>
        <p>{t('sheet.once')}</p>
      </div>
      <p className="mo-sheet__warn" role="note">
        {t('sheet.shownOnce')}
      </p>
      {copyFailed && (
        <p className="mo-adm-alert" role="alert">
          {t('sheet.copyByHand')}
        </p>
      )}
      <p className="mo-adm-reason__help">{t('sheet.handOver')}</p>
    </Dialog>
  );
}
