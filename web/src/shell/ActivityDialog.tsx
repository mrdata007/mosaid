// Phone (< 480 px): Activités dialog opened from the Profile menu instead of crowding the top bar (UX-09).
// Own lazy chunk so views/dialog/Dialog and the lazy `views` catalogue stay out of the eager shell load.
import '../i18n/ns/views';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../views/dialog/Dialog';
import { ActivityMenuContent } from './ActivityMenu';

export default function ActivityDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('shell');
  return (
    <Dialog title={t('systray.activities')} onClose={onClose} buttons={[{ label: t('toastClose'), onClick: onClose }]}>
      <div className="o-activity-dialog" role="menu" aria-label={t('systray.activities')}>
        <ActivityMenuContent onClose={onClose} />
      </div>
    </Dialog>
  );
}
