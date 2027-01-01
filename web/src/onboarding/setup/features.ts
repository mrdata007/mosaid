// What the one-tap setup may switch on, and what it only offers (docs/owner-setup.md). Pure: the page reads the
// states and calls `run`. A feature that sends the company's data outside, or lets someone from outside in, is in
// CONSENTS and never in the list of the one button.
import {
  companyEnableFinanceAgent,
  companyEnableTextChat,
  companySetCapture,
  companySetCashForecast,
  companySetConstructionPack,
  companySetCustomerPortal,
  companySetInboxPublic,
  companySetInstallApp,
  companySetTeamChat,
  FINANCE_AGENT_NOTICE_VERSION,
  TEXT_CHAT_NOTICE_VERSION,
  type CompanyIndustry,
} from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { companyEnableVoiceChat, VOICE_CHAT_NOTICE_VERSION } from '../../voice-chat/ops';

export const QUESTIONS = ['internet', 'messages', 'photos'] as const;
export type Question = (typeof QUESTIONS)[number];
export type Answers = Partial<Record<Question, boolean>>;

export const SAFE = ['finance', 'forecast', 'offline', 'messages', 'construction', 'hideConstruction'] as const;
export type SafeId = (typeof SAFE)[number];
export const CONSENTS = ['photos', 'text', 'voice', 'portal', 'links'] as const;
export type ConsentId = (typeof CONSENTS)[number];

/** on / off as the server says; 'locked' = not in the company's plan; 'absent' = this server does not offer it (or the read failed). */
export type FeatureState = 'on' | 'off' | 'locked' | 'absent';

export interface SetupFacts {
  industries: readonly CompanyIndustry[];
  tier: 'atelier' | 'pro' | 'marches' | undefined;
  constructionPack: boolean;
  finance: FeatureState;
  forecast: FeatureState;
  offline: FeatureState;
  messages: FeatureState;
  photos: FeatureState;
  text: FeatureState;
  voice: FeatureState;
  portal: FeatureState;
  links: FeatureState;
}

const BUILDING: readonly CompanyIndustry[] = ['btp_gros_oeuvre', 'btp_second_oeuvre', 'charpente_metallique', 'menuiserie', 'peinture'];

/** The questions worth asking: only those whose feature exists on this server. */
export function questionsFor(facts: SetupFacts): Question[] {
  const state = { internet: facts.offline, messages: facts.messages, photos: facts.photos };
  return QUESTIONS.filter((q) => state[q] !== 'absent' && state[q] !== 'locked');
}

/** What was answered in the address, else « yes » for what already works. */
export function answerOf(q: Question, answers: Answers, facts: SetupFacts): boolean | undefined {
  const on = { internet: facts.offline, messages: facts.messages, photos: facts.photos }[q] === 'on';
  return answers[q] ?? (on ? true : undefined);
}

export interface SafeLine {
  id: SafeId;
  state: 'on' | 'off' | 'locked';
  /** Ticked for the owner. Hiding an app is only offered, never ticked. */
  ticked: boolean;
}

/** The list of « Voici ce qui vous va ». */
export function safeLines(facts: SetupFacts, answers: Answers): SafeLine[] {
  const lines: SafeLine[] = [];
  const add = (id: SafeId, state: FeatureState, ticked = true) => {
    if (state !== 'absent') lines.push({ id, state, ticked: ticked && state === 'off' });
  };
  add('finance', facts.finance);
  add('forecast', facts.forecast);
  if (facts.offline === 'on' || answers.internet) add('offline', facts.offline);
  if (facts.messages === 'on' || answers.messages) add('messages', facts.messages);
  const building = facts.industries.some((x) => BUILDING.includes(x));
  if (building) add('construction', facts.constructionPack ? 'on' : 'off');
  // « Autre » may well be a building trade; a Marchés plan is bought for what the pack holds.
  else if (facts.constructionPack && facts.tier !== 'marches' && facts.industries.length > 0 && !facts.industries.includes('autre')) {
    add('hideConstruction', 'off', false);
  }
  return lines;
}

/** What needs its own yes. The photos only when the owner said the team takes some. */
export function consentLines(facts: SetupFacts, answers: Answers): { id: ConsentId; state: 'on' | 'off' | 'locked' }[] {
  return CONSENTS.flatMap((id) => {
    const state = facts[id];
    if (state === 'absent' || (id === 'photos' && state !== 'on' && !answers.photos)) return [];
    return [{ id, state }];
  });
}

/** The real switch of each line. Every one answers the same when it is already done, so a retry is safe. */
export const RUN: Record<SafeId | ConsentId, (client: ApiClient) => Promise<unknown>> = {
  finance: (c) => c.callOp(companyEnableFinanceAgent, { noticeVersion: FINANCE_AGENT_NOTICE_VERSION }),
  forecast: (c) => c.callOp(companySetCashForecast, { on: true }),
  offline: (c) => c.callOp(companySetInstallApp, { on: true }),
  messages: (c) => c.callOp(companySetTeamChat, { on: true }),
  construction: (c) => c.callOp(companySetConstructionPack, { on: true }),
  hideConstruction: (c) => c.callOp(companySetConstructionPack, { on: false }),
  photos: (c) => c.callOp(companySetCapture, { on: true }),
  text: (c) => c.callOp(companyEnableTextChat, { noticeVersion: TEXT_CHAT_NOTICE_VERSION }),
  voice: (c) => c.callOp(companyEnableVoiceChat, { noticeVersion: VOICE_CHAT_NOTICE_VERSION }),
  portal: (c) => c.callOp(companySetCustomerPortal, { on: true }),
  links: (c) => c.callOp(companySetInboxPublic, { on: true }),
};
