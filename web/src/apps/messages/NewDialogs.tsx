// Start a conversation: with one colleague, or a group with a name.
import { teamChatGroupCreate, teamChatOpen, type TeamChatPersonValue } from '@erp/contract';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOpMutation } from '../../api/query';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState } from '../../views/states/states';
import { PeoplePicker, toggle } from './PeoplePicker';

export function NewMessageDialog({ onClose, onOpened }: { onClose: () => void; onOpened: (chatId: string) => void }) {
  const { t } = useTranslation('messages');
  const open = useOpMutation(teamChatOpen);
  return (
    <Dialog title={t('new.title')} compact onClose={onClose} buttons={[{ label: t('new.cancel'), onClick: onClose }]}>
      {open.isError && <ErrorState error={open.error} />}
      <PeoplePicker disabled={open.isPending} onPick={(p) => open.mutate({ userId: p.userId }, { onSuccess: (r) => onOpened(r.id) })} />
    </Dialog>
  );
}

export function NewGroupDialog({ onClose, onOpened }: { onClose: () => void; onOpened: (chatId: string) => void }) {
  const { t } = useTranslation('messages');
  const nameId = useId();
  const [title, setTitle] = useState('');
  const [chosen, setChosen] = useState<TeamChatPersonValue[]>([]);
  const [missing, setMissing] = useState<'new.needName' | 'new.needPeople' | null>(null);
  // the same number when the person presses again after a dropped connection: one group, never two
  const [clientEventId] = useState(() => crypto.randomUUID());
  const create = useOpMutation(teamChatGroupCreate);
  function submit() {
    const wrong = title.trim() === '' ? 'new.needName' : chosen.length === 0 ? 'new.needPeople' : null;
    setMissing(wrong);
    if (!wrong) create.mutate({ title: title.trim(), userIds: chosen.map((p) => p.userId), clientEventId }, { onSuccess: (r) => onOpened(r.id) });
  }
  return (
    <Dialog
      title={t('new.groupTitle')}
      compact
      busy={create.isPending}
      onClose={onClose}
      buttons={[
        { label: t('new.create'), primary: true, disabled: create.isPending, onClick: submit },
        { label: t('new.cancel'), onClick: onClose },
      ]}
    >
      <label className="mo-msg-label" htmlFor={nameId}>{t('new.groupName')}</label>
      <input id={nameId} className="o-field__input" dir="auto" maxLength={80} value={title} aria-invalid={missing === 'new.needName' || undefined} onChange={(e) => setTitle(e.target.value)} />
      {missing === 'new.needName' && <p className="o-field__error" role="alert">{t(missing)}</p>}
      <p className="mo-msg-label">{t('new.groupPeople')}{chosen.length > 0 && ` (${t('new.chosen', { count: chosen.length })})`}</p>
      {missing === 'new.needPeople' && <p className="o-field__error" role="alert">{t(missing)}</p>}
      {create.isError && <ErrorState error={create.error} />}
      <PeoplePicker chosen={chosen} onPick={(p) => setChosen(toggle(chosen, p))} />
    </Dialog>
  );
}
