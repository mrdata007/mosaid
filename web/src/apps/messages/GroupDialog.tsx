// A group's people. Whoever runs it renames it, adds and takes out; anyone may leave.
import { teamChatGet, teamChatGroupAdd, teamChatGroupRemove, teamChatGroupRename, teamChatList, type OpOutput, type TeamChatPersonValue } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOpMutation } from '../../api/query';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, useToast } from '../../views/states/states';
import { Face } from './parts';
import { PeoplePicker, toggle } from './PeoplePicker';

export function GroupDialog({ chat, me, onClose, onLeft }: { chat: OpOutput<typeof teamChatGet>; me: string | null; onClose: () => void; onLeft: () => void }) {
  const { t } = useTranslation('messages');
  const nameId = useId();
  const toast = useToast();
  const cache = useQueryClient();
  const runs = chat.adminUserId === me;
  const [title, setTitle] = useState(chat.title ?? '');
  const [adding, setAdding] = useState<TeamChatPersonValue[] | null>(null);
  const [leaving, setLeaving] = useState<TeamChatPersonValue | null>(null);
  const rename = useOpMutation(teamChatGroupRename);
  const add = useOpMutation(teamChatGroupAdd);
  const remove = useOpMutation(teamChatGroupRemove);
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: [teamChatGet.name] });
    void cache.invalidateQueries({ queryKey: [teamChatList.name] });
  };
  const self = leaving?.userId === me;

  if (leaving) {
    return (
      <Dialog
        title={self ? t('group.leaveTitle') : t('group.removeTitle', { name: leaving.displayName })}
        compact
        busy={remove.isPending}
        onClose={() => setLeaving(null)}
        buttons={[
          { label: t('new.cancel'), onClick: () => setLeaving(null) },
          {
            label: self ? t('group.leave') : t('group.remove'), destructive: true, disabled: remove.isPending,
            onClick: () => remove.mutate({ chatId: chat.id, userId: leaving.userId }, {
              onSuccess: () => {
                if (self) {
                  void cache.invalidateQueries({ queryKey: [teamChatList.name] });
                  onLeft();
                  onClose();
                } else {
                  refresh();
                  setLeaving(null);
                }
              },
            }),
          },
        ]}
      >
        <p>{t(self ? 'group.leaveHelp' : 'group.removeHelp')}</p>
        {remove.isError && <ErrorState error={remove.error} />}
      </Dialog>
    );
  }
  if (adding) {
    return (
      <Dialog
        title={t('group.add')}
        compact
        busy={add.isPending}
        onClose={() => setAdding(null)}
        buttons={[
          {
            label: t('group.addDone'), primary: true, disabled: add.isPending || adding.length === 0,
            onClick: () => add.mutate({ chatId: chat.id, userIds: adding.map((p) => p.userId) }, {
              onSuccess: () => {
                refresh();
                setAdding(null);
              },
            }),
          },
          { label: t('new.cancel'), onClick: () => setAdding(null) },
        ]}
      >
        <p>{t('group.addHelp')}</p>
        {add.isError && <ErrorState error={add.error} />}
        <PeoplePicker hide={chat.people.map((p) => p.userId)} chosen={adding} onPick={(p) => setAdding(toggle(adding, p))} />
      </Dialog>
    );
  }
  return (
    <Dialog title={t('group.title')} compact onClose={onClose} buttons={[{ label: t('group.close'), onClick: onClose }]}>
      {runs && (
        <form
          className="mo-msg-rename"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim() === '' || title.trim() === chat.title) return;
            rename.mutate({ chatId: chat.id, title: title.trim() }, {
              onSuccess: () => {
                refresh();
                toast.success(t('group.renamed'));
              },
            });
          }}
        >
          <label className="mo-msg-label" htmlFor={nameId}>{t('group.name')}</label>
          <div>
            <input id={nameId} className="o-field__input" dir="auto" maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
            <button type="submit" className="o-btn o-btn--secondary" disabled={rename.isPending || title.trim() === '' || title.trim() === chat.title}>{t('group.rename')}</button>
          </div>
          {rename.isError && <ErrorState error={rename.error} />}
        </form>
      )}
      <p className="mo-msg-label">{t('group.people')}</p>
      <ul className="mo-msg-members">
        {chat.people.map((p) => (
          <li key={p.userId}>
            <Face name={p.displayName} />
            <span>
              <bdi>{p.displayName}</bdi>
              {p.userId === chat.adminUserId && <small>{t('group.admin')}</small>}
            </span>
            {runs && p.userId !== me && (
              <button type="button" className="o-btn o-btn--link" aria-label={t('group.removeNamed', { name: p.displayName })} onClick={() => setLeaving(p)}>{t('group.remove')}</button>
            )}
          </li>
        ))}
      </ul>
      <div className="mo-msg-group-actions">
        {runs && <button type="button" className="o-btn o-btn--secondary" onClick={() => setAdding([])}>{t('group.add')}</button>}
        <button type="button" className="o-btn o-btn--link mo-msg-leave" onClick={() => setLeaving(chat.people.find((p) => p.userId === me) ?? null)}>{t('group.leave')}</button>
      </div>
    </Dialog>
  );
}
