// The privacy notice of "Parler à Said" (plan §3.4, text verbatim in strings.ts): in the Réglages switch
// dialog, and once per device before the first conversation.
import { Dialog } from '../views/dialog/Dialog';
import { NOTICE_BODY, NOTICE_TITLE, S } from './strings';

export function NoticeDialog({ acceptLabel, onAccept, onCancel, busy }: { acceptLabel: string; onAccept: () => void; onCancel: () => void; busy?: boolean }) {
  return (
    <Dialog
      title={S.label}
      onClose={onCancel}
      centered
      buttons={[
        { label: acceptLabel, onClick: onAccept, primary: true, disabled: busy },
        { label: S.noticeCancel, onClick: onCancel },
      ]}
    >
      <p className="mo-talk__notice">
        <strong>{NOTICE_TITLE}</strong> {NOTICE_BODY}
      </p>
    </Dialog>
  );
}
