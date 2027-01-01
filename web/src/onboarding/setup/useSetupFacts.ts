// The state of every switch of the setup, read from the server each time the page opens (nothing is remembered here:
// leaving and coming back always shows what is really on).
import {
  captureStatus,
  companyIndustryGet,
  companyTeamChat,
  financeAgentStatus,
  inboxPublicStatus,
  installAppStatus,
  meCompany,
  mePermissions,
  onboardingStatus,
  textChatStatus,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import type { ApiFailure } from '../../api/errors';
import { useOp } from '../../api/query';
import { cashForecastSold } from '../../apps/registry';
import { TEXT_STATUS_INPUT } from '../../assistant/usage';
import { usePlan } from '../../plan/context';
import { usePermissions } from '../../shell/context';
import { voiceChatStatus } from '../../voice-chat/ops';
import type { FeatureState, SetupFacts } from './features';

const QUIET = { retry: false } as const;
const READS = [meCompany, companyIndustryGet, companyTeamChat, installAppStatus, captureStatus, financeAgentStatus, textChatStatus, voiceChatStatus, inboxPublicStatus];

/** A dropped connection or a server fault (not "this server does not know it" nor a refusal). */
const passing = (e: ApiFailure | null) => e !== null && (e.status === 0 || e.status >= 500);

export function useSetupFacts() {
  const cache = useQueryClient();
  const plan = usePlan();
  const granted = usePermissions();
  const company = useOp(meCompany, {}, QUIET);
  const owner = company.data?.isOwner === true;
  const owned = { ...QUIET, enabled: owner };
  const trades = useOp(companyIndustryGet, {}, owned);
  const messages = useOp(companyTeamChat, {}, owned);
  const offline = useOp(installAppStatus, {}, owned);
  const photos = useOp(captureStatus, {}, owned);
  const finance = useOp(financeAgentStatus, {}, owned);
  const text = useOp(textChatStatus, TEXT_STATUS_INPUT, owned);
  const voice = useOp(voiceChatStatus, {}, owned);
  const links = useOp(inboxPublicStatus, {}, owned);
  const all = [company, trades, messages, offline, photos, finance, text, voice, links];

  const state = (offered: boolean | undefined, on: boolean | undefined): FeatureState => (!offered ? 'absent' : on ? 'on' : 'off');
  const facts: SetupFacts = {
    industries: trades.data?.industries ?? [],
    tier: plan?.tier,
    constructionPack: company.data?.constructionPack ?? true,
    finance: state(finance.data?.available, finance.data?.enabled && !finance.data.paused),
    forecast: plan === null ? 'absent' : cashForecastSold(granted) ? state(company.data !== undefined, company.data?.cashForecast) : 'locked',
    offline: state(offline.data?.available, offline.data?.on),
    messages: state(messages.data !== undefined, messages.data?.on),
    photos: state(photos.data !== undefined, photos.data?.on),
    text: state(text.data?.available && text.data.allowed, text.data?.on),
    voice: state(voice.data?.available && voice.data.isOwner, voice.data?.on),
    portal: company.data?.customerPortalAvailable === false ? 'locked' : state(company.data?.customerPortalAvailable, company.data?.customerPortal),
    links: state(links.data?.available, links.data?.on),
  };

  /** After a switch: read everything again, the person's rights included (a new app brings its own). */
  const reread = useCallback(
    () => Promise.all([...READS, mePermissions, onboardingStatus].map((op) => cache.invalidateQueries({ queryKey: [op.name] }))).then(() => undefined),
    [cache],
  );
  return {
    facts,
    owner,
    company,
    trades,
    pending: company.isPending || (owner && all.some((q) => q.isPending)),
    /** One of the reads was lost: its line is missing from the page. */
    incomplete: all.some((q) => passing(q.error)),
    reread,
  };
}
