// The "Parler à Said" ops (contract/src/ops/voice-chat.ts, 0225, plan §3.4), in one place for the web.
import { voiceChatStatus, type OpOutput } from '@erp/contract';

export { companyDisableVoiceChat, companyEnableVoiceChat, voiceChatStatus, VOICE_CHAT_NOTICE_VERSION } from '@erp/contract';

export type VoiceChatStatus = OpOutput<typeof voiceChatStatus>;

/** The mic button is shown only for the owner or an admin, once the server and the company switch are both on. */
export function showTalkButton(s: VoiceChatStatus | undefined): boolean {
  return !!s && s.available && s.on && s.isOwner;
}
