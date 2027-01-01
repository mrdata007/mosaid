// A made-up server for the setup: every switch remembers what it was told (tests and the browser checks).
import {
  captureStatus, companyEnableFinanceAgent, companyEnableTextChat, companyEnableVoiceChat, companySetCapture, companySetCashForecast,
  companySetConstructionPack, companySetCustomerPortal, companySetInboxPublic, companySetInstallApp, companySetTeamChat, companyTeamChat,
  financeAgentStatus, inboxPublicStatus, installAppStatus, meCompany, textChatStatus, voiceChatStatus,
  type OpDef, type OpInput, type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';
import { companyServer } from '../../apps/fixtures';

export interface SetupSwitches {
  finance: boolean; forecast: boolean; offline: boolean; messages: boolean; pack: boolean;
  photos: boolean; text: boolean; voice: boolean; portal: boolean; links: boolean;
}

export function setupServer(init: Partial<SetupSwitches> = {}, { owner = true, permissions = ['users.manage', 'company.edit'], portalAvailable = true, refuse }: {
  owner?: boolean;
  permissions?: string[];
  portalAvailable?: boolean;
  /** An answer instead of the switch's own, e.g. a cut line once; undefined = let it through. */
  refuse?: (op: string) => Answer | undefined;
} = {}) {
  const on: SetupSwitches = { finance: false, forecast: false, offline: false, messages: false, pack: true, photos: false, text: false, voice: false, portal: false, links: false, ...init };
  const base = companyServer({ isOwner: owner, permissions });
  const own = base.find((e) => e.op.name === meCompany.name)!;
  const write = <T extends OpDef>(op: T, act: (input: OpInput<T>) => OpOutput<T>): FixtureEntry => {
    const real = fixture(op, act);
    return { op, answer: (input) => refuse?.(op.name) ?? real.answer(input) };
  };
  const ok = { ok: true as const };
  const entries: FixtureEntry[] = [
    {
      op: meCompany,
      answer: (input) => {
        const a = own.answer(input) as { status: number; body: { data: OpOutput<typeof meCompany> } };
        return { ...a, body: { data: { ...a.body.data, constructionPack: on.pack, cashForecast: on.forecast, customerPortal: on.portal, customerPortalAvailable: portalAvailable } } };
      },
    },
    fixture(companyTeamChat, () => ({ on: on.messages })),
    fixture(installAppStatus, () => ({ available: true, on: on.offline, isOwner: owner })),
    fixture(captureStatus, () => ({ on: on.photos, isOwner: owner, canSubmit: on.photos, canProcess: on.photos })),
    fixture(financeAgentStatus, () => ({ available: true, enabled: on.finance, isOwner: owner, paused: false, pausedReason: null, letterWeekday: 1, vatRegime: null, vatPeriod: null, vatDeadlineDay: null, vatConfirmedAt: null, runs: [], mutes: [] })),
    fixture(textChatStatus, () => ({ available: true, on: on.text, allowed: owner, budgetBlocked: false, inboxReaderAvailable: false })),
    fixture(voiceChatStatus, () => ({ available: true, on: on.voice, isOwner: owner, monthSecondsLeft: 3600, daySecondsLeft: 600, busy: false, budgetBlocked: false })),
    fixture(inboxPublicStatus, () => ({ available: true, on: on.links, isOwner: owner })),
    write(companyEnableFinanceAgent, () => { on.finance = true; return ok; }),
    write(companySetCashForecast, (i) => { on.forecast = i.on; return { on: i.on }; }),
    write(companySetInstallApp, (i) => { on.offline = i.on; return ok; }),
    write(companySetTeamChat, (i) => { on.messages = i.on; return { on: i.on }; }),
    write(companySetConstructionPack, (i) => { on.pack = i.on; return { on: i.on }; }),
    write(companySetCapture, (i) => { on.photos = i.on; return { on: i.on }; }),
    write(companyEnableTextChat, () => { on.text = true; return ok; }),
    write(companyEnableVoiceChat, () => { on.voice = true; return ok; }),
    write(companySetCustomerPortal, (i) => { on.portal = i.on; return { on: i.on, portalCode: i.on ? 'demo1234' : null }; }),
    write(companySetInboxPublic, (i) => { on.links = i.on; return { on: i.on }; }),
  ];
  const named = new Set(entries.map((e) => e.op.name));
  return { on, entries: [...entries, ...base.filter((e) => !named.has(e.op.name))] };
}
