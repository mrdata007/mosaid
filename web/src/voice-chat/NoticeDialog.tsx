// The privacy notice of "Parler à Said" (plan §3.4, text verbatim in strings.ts): in the Réglages switch
// dialog, and once per device before the first conversation.
import { Dialog } from '../views/dialog/Dialog';
import { useTranslation } from 'react-i18next';

export function NoticeDialog({ acceptLabel, onAccept, onCancel, busy }: { acceptLabel: string; onAccept: () => void; onCancel: () => void; busy?: boolean }) {
  const { t } = useTranslation('accueil');
  return (
    <Dialog
      title={t('voice.idle')}
      onClose={onCancel}
      centered
      buttons={[
        { label: acceptLabel, onClick: onAccept, primary: true, disabled: busy },
        { label: t('voice.noticeCancel'), onClick: onCancel },
      ]}
    >
      <p className="mo-talk__notice">
        <strong>{t('voice.noticeTitle')}</strong> {t('voice.noticeBody')}
      </p>
    </Dialog>
  );
}
