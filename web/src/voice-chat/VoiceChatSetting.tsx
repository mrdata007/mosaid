// Réglages › Voix, line "Parler à Said" (plan §3.4): owner or admin, and only when the server has it. Turning it on
// shows the notice and asks the PIN (company.enable_voice_chat is a step-up op: the client's PIN dialog opens
// on 401 pin_required); turning it off needs nothing.
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useOp, useOpMutation } from '../api/query';
import { NoticeDialog } from './NoticeDialog';
import { companyDisableVoiceChat, companyEnableVoiceChat, voiceChatStatus, VOICE_CHAT_NOTICE_VERSION } from './ops';
import { useTranslation } from 'react-i18next';
import './voice-chat.css';

const minutes = (seconds: number) => Math.floor(seconds / 60);

export function VoiceChatSetting() {
  const { t } = useTranslation('accueil');
  const q = useOp(voiceChatStatus, {});
  const qc = useQueryClient();
  const enable = useOpMutation(companyEnableVoiceChat);
  const disable = useOpMutation(companyDisableVoiceChat);
  const [asking, setAsking] = useState(false);
  const s = q.data;
  if (!s || !s.available || !s.isOwner) return null;

  const busy = enable.isPending || disable.isPending;
  const refresh = () => void qc.invalidateQueries({ queryKey: [voiceChatStatus.name] });
  const toggle = () => {
    if (busy) return;
    if (s.on) disable.mutate({}, { onSettled: refresh });
    else setAsking(true);
  };
  const confirm = () => {
    enable.mutate(
      { noticeVersion: VOICE_CHAT_NOTICE_VERSION },
      {
        onSuccess: () => setAsking(false),
        onSettled: refresh,
      },
    );
  };

  return (
    <div className="o-settings__box mo-voice__box mo-talk-setting">
      <div className="o-settings__left" />
      <div className="o-settings__right">
        <div className="o-settings__title">{t('voice.idle')}</div>
        <div className="o-settings__desc">{s.on ? t('voice.settingOn', { month: minutes(s.monthSecondsLeft), day: minutes(s.daySecondsLeft) }) : t('voice.settingOff')}</div>
        <label className="mo-talk-setting__switch">
          <input type="checkbox" role="switch" className="o-check" checked={s.on} aria-checked={s.on} disabled={busy} onChange={toggle} />
          {s.on ? t('voice.disable') : t('voice.enable')}
        </label>
        {(enable.isError || disable.isError) && !asking && (
          <div className="o-settings__desc mo-voice__error" role="alert">
            {t('voice.saveError')}
          </div>
        )}
      </div>
      {asking && (
        <NoticeDialog
          acceptLabel={t('voice.enableConfirm')}
          busy={enable.isPending}
          onAccept={confirm}
          onCancel={() => {
            enable.reset();
            setAsking(false);
          }}
        />
      )}
    </div>
  );
}
