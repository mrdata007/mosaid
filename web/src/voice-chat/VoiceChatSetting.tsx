// Réglages › Voix, switches "Parler à Mosaid IA" (0225) and "Écrire à Mosaid IA" (0850): owner or
// admin, and only when the server has each feature on. Turning on shows the notice and asks the PIN
// (step-up op); turning off needs nothing.
import { companyDisableTextChat, companyEnableTextChat, textChatStatus, TEXT_CHAT_NOTICE_VERSION } from '@erp/contract';
import { TEXT_STATUS_INPUT } from '../assistant/usage';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp, useOpMutation } from '../api/query';
import { Dialog } from '../views/dialog/Dialog';
import { NoticeDialog } from './NoticeDialog';
import { companyDisableVoiceChat, companyEnableVoiceChat, voiceChatStatus, VOICE_CHAT_NOTICE_VERSION } from './ops';
import './voice-chat.css';

const minutes = (seconds: number) => Math.floor(seconds / 60);

function TextChatSetting() {
  const { t } = useTranslation('accueil');
  const q = useOp(textChatStatus, TEXT_STATUS_INPUT, { retry: false });
  const qc = useQueryClient();
  const enable = useOpMutation(companyEnableTextChat);
  const disable = useOpMutation(companyDisableTextChat);
  const [asking, setAsking] = useState(false);
  const s = q.data;
  if (!s || !s.available || !s.allowed) return null;

  const busy = enable.isPending || disable.isPending;
  const refresh = () => void qc.invalidateQueries({ queryKey: [textChatStatus.name] });
  const toggle = () => {
    if (busy) return;
    if (s.on) disable.mutate({}, { onSettled: refresh });
    else setAsking(true);
  };
  const confirm = () => {
    enable.mutate(
      { noticeVersion: TEXT_CHAT_NOTICE_VERSION },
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
        <div className="o-settings__title">{t('voice.textTitle')}</div>
        <div className="o-settings__desc">{s.on ? t('voice.textSettingOn') : t('voice.textSettingOff')}</div>
        <label className="mo-talk-setting__switch">
          <input type="checkbox" role="switch" className="o-check" checked={s.on} aria-checked={s.on} disabled={busy} onChange={toggle} />
          {s.on ? t('voice.textDisable') : t('voice.textEnable')}
        </label>
        {(enable.isError || disable.isError) && !asking && (
          <div className="o-settings__desc mo-voice__error" role="alert">
            {t('voice.saveError')}
          </div>
        )}
      </div>
      {asking && (
        <Dialog
          title={t('voice.textTitle')}
          onClose={() => {
            enable.reset();
            setAsking(false);
          }}
          centered
          buttons={[
            { label: t('voice.enableConfirm'), onClick: confirm, primary: true, disabled: enable.isPending },
            {
              label: t('voice.noticeCancel'),
              onClick: () => {
                enable.reset();
                setAsking(false);
              },
            },
          ]}
        >
          <p className="mo-talk__notice">
            <strong>{t('voice.textNoticeTitle')}</strong> {t('voice.textNoticeBody')}
          </p>
        </Dialog>
      )}
    </div>
  );
}

export function VoiceChatSetting() {
  const { t } = useTranslation('accueil');
  const q = useOp(voiceChatStatus, {});
  const qc = useQueryClient();
  const enable = useOpMutation(companyEnableVoiceChat);
  const disable = useOpMutation(companyDisableVoiceChat);
  const [asking, setAsking] = useState(false);
  const s = q.data;

  const busy = enable.isPending || disable.isPending;
  const refresh = () => void qc.invalidateQueries({ queryKey: [voiceChatStatus.name] });
  const toggle = () => {
    if (busy || !s) return;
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
    <>
      {s && s.available && s.isOwner && (
        <div className="o-settings__box mo-voice__box mo-talk-setting">
          <div className="o-settings__left" />
          <div className="o-settings__right">
            <div className="o-settings__title">{t('voice.idle')}</div>
            <div className="o-settings__desc">{s.on ? t('voice.settingOn', { month: t('voice.minutes', { count: minutes(s.monthSecondsLeft) }), day: t('voice.minutes', { count: minutes(s.daySecondsLeft) }) }) : t('voice.settingOff')}</div>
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
      )}
      <TextChatSetting />
    </>
  );
}
