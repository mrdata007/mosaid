// Invented sample data for tests and Playwright (no company data in git). Every value goes through
// fixture(), which parses it with the op's output schema: a fixture cannot drift from the contract.
import { companyAckInvoicingNotice, companySetConstructionPack, CONSTRUCTION_PACK_CODES, companySetInvoiceNumberFormat, companySetInvoicingLive, companySetLockConfirmedOrders, devicesList, meCompany, mePermissions, planStatus, voiceStatus, noticesMine, recoveryGet, recoverySetChannel, type OpOutput, companySetCostBasis, financeAgentStatus } from '@erp/contract';
import { fixture, type FixtureEntry } from '../api/transport';

export const DEMO_COMPANY_ID = '00000000-0000-4000-8000-000000000001';
export const DEMO_USER_ID = '00000000-0000-4000-8000-000000000002';

export const DEMO_PERMISSIONS = ['sales.view', 'sales.manage', 'sales.post', 'partners.view', 'partners.edit'];

export type DemoPlan = OpOutput<typeof planStatus>;

/** A paying company (the default of every screen test and gate: no strip, no lock page). */
export const PLAN_ACTIVE: DemoPlan = { state: 'active', access: 'full', daysLeft: null, trialEndsOn: null, isOwner: true };

/** plan.status as the API answers it (0060); non-owners get null dates, as the server hides them. */
export function demoPlan(p: { access?: DemoPlan['access']; state?: DemoPlan['state']; daysLeft?: number | null; isOwner?: boolean } = {}): DemoPlan {
  const isOwner = p.isOwner ?? true;
  const state = p.state ?? 'trial';
  const daysLeft = state === 'trial' && isOwner ? (p.daysLeft ?? 30) : null;
  const end = daysLeft === null ? null : new Date(Date.UTC(2026, 10, 18 + daysLeft)).toISOString().slice(0, 10);
  return { state, access: p.access ?? 'full', daysLeft, trialEndsOn: end, isOwner };
}

/** plan.status; several plans answer in turn (the last repeats), e.g. full then read_only after a refusal. */
export function planFixtures(...plans: DemoPlan[]): FixtureEntry[] {
  return (plans.length ? plans : [PLAN_ACTIVE]).map((p) => fixture(planStatus, p));
}

/**
 * me.company and its setters (0059 "Verrouiller les ventes confirmées", the owner switches, 0175 the construction
 * pack), over one in-memory company: a setter changes what me.company answers next. With `permissions`, me.permissions
 * is answered here too, without the pack's codes while the pack is off (as the server does).
 */
export function companyServer(
  init: {
    lockConfirmedOrders?: boolean;
    pricesIncludeVat?: boolean;
    invoicingLive?: boolean;
    invoicingStatus?: OpOutput<typeof meCompany>['invoicingStatus'];
    /** 0742: official invoicing switched itself on and the owner has not closed the notice yet. */
    invoicingAutoNotice?: boolean;
    isOwner?: boolean;
    constructionPack?: boolean;
    permissions?: string[];
    recoveryEmail?: string | null;
    /** 0727: 'ht' unless said (the default of a new company). */
    costBasis?: 'ht' | 'ttc';
    costBasisStatus?: Partial<OpOutput<typeof meCompany>['costBasisStatus']>;
  } = {},
): FixtureEntry[] {
  const state = {
    costBasis: init.costBasis ?? ('ht' as 'ht' | 'ttc'),
    lockConfirmedOrders: init.lockConfirmedOrders ?? false,
    invoicingLive: init.invoicingLive ?? false,
    format: '{kind_prefix}-{year}-{number:0000}',
    constructionPack: init.constructionPack ?? true,
    recoveryEmail: init.recoveryEmail ?? null,
    recoveryChannel: 'sms' as 'sms' | 'email',
    invoicingAutoNotice: init.invoicingAutoNotice ?? false,
  };
  const isOwner = init.isOwner ?? true;
  const fail = (status: number, code: string) => ({ status, body: { code } });
  return [
    // 0156: the owner's recovery contacts (Paramètres généraux) and the systray notices (none in the demo)
    { op: recoveryGet, answer: () => (isOwner ? { status: 200, body: { data: { phoneTail: '5678', email: state.recoveryEmail, emailVerified: state.recoveryEmail !== null, channel: state.recoveryChannel } } } : fail(403, 'forbidden_role')) },
    // 0157: SMS or e-mail (e-mail only once verified: here, once set)
    {
      op: recoverySetChannel,
      answer: (raw) => {
        if (!isOwner) return fail(403, 'forbidden_role');
        const c = (raw as { channel: 'sms' | 'email' }).channel;
        if (c === 'email' && state.recoveryEmail === null) return fail(409, 'email_unverified');
        state.recoveryChannel = c;
        return { status: 200, body: { data: { ok: true } } };
      },
    },
    fixture(noticesMine, []),
    fixture(meCompany, () => ({
      id: DEMO_COMPANY_ID,
      name: 'Atelier Démo',
      invoicingLive: state.invoicingLive,
      pricesIncludeVat: init.pricesIncludeVat ?? false,
      lockConfirmedOrders: state.lockConfirmedOrders,
      invoiceNumberFormat: state.format,
      isOwner,
      constructionPack: state.constructionPack,
      ...(init.invoicingStatus ? { invoicingStatus: init.invoicingStatus } : {}),
      invoicingAutoNotice: isOwner && state.invoicingAutoNotice,
      costBasis: state.costBasis,
      costBasisStatus: { locked: false, vatOnSales: false, ledgerLive: false, vatProrataBp: 10000, ...init.costBasisStatus },
    })),
    {
      op: companyAckInvoicingNotice,
      answer: () => {
        if (!isOwner) return fail(403, 'forbidden_role');
        state.invoicingAutoNotice = false;
        return { status: 200, body: { data: { ok: true } } };
      },
    },
    // 0727: the owner's answer, owner only (forbidden_role), refused once a stock movement exists (basis_locked)
    {
      op: companySetCostBasis,
      answer: (raw) => {
        if (!isOwner) return fail(403, 'forbidden_role');
        if (init.costBasisStatus?.ledgerLive) return fail(409, 'ledger_live_basis');
        if (init.costBasisStatus?.locked) return fail(409, 'basis_locked');
        state.costBasis = (raw as { basis: 'ht' | 'ttc' }).basis;
        return { status: 200, body: { data: { id: DEMO_COMPANY_ID } } };
      },
    },
    fixture(companySetLockConfirmedOrders, (i) => {
      state.lockConfirmedOrders = i.on;
      return { ok: true as const };
    }),
    // W3: the owner switches (0035 / A3): owner only (forbidden_role), the format locked once invoicing is live
    {
      op: companySetInvoicingLive,
      answer: (raw) => {
        if (!isOwner) return fail(403, 'forbidden_role');
        state.invoicingLive = (raw as { on: boolean }).on;
        return { status: 200, body: { data: { ok: true } } };
      },
    },
    {
      op: companySetConstructionPack,
      answer: (raw) => {
        if (!isOwner) return fail(403, 'forbidden_role');
        state.constructionPack = (raw as { on: boolean }).on;
        return { status: 200, body: { data: { on: state.constructionPack } } };
      },
    },
    ...(init.permissions
      ? [fixture(mePermissions, () => (state.constructionPack ? [...init.permissions!] : init.permissions!.filter((c) => !CONSTRUCTION_PACK_CODES.includes(c))))]
      : []),
    {
      op: companySetInvoiceNumberFormat,
      answer: (raw) => {
        const format = (raw as { format: string }).format;
        if (!isOwner) return fail(403, 'forbidden_role');
        if (state.invoicingLive) return fail(409, 'format_locked');
        if (!format.includes('{kind_prefix}') || !format.includes('{year}') || !/\{number(:0+)?\}/.test(format)) return fail(400, 'invalid_event');
        state.format = format;
        return { status: 200, body: { data: { ok: true } } };
      },
    },
  ];
}

export function demoFixtures(opts: { plan?: DemoPlan[]; lockConfirmedOrders?: boolean; invoicingLive?: boolean } = {}): FixtureEntry[] {
  return [
    fixture(mePermissions, DEMO_PERMISSIONS),
    fixture(financeAgentStatus, {
      available: false,
      enabled: false,
      isOwner: true,
      paused: false,
      pausedReason: null,
      letterWeekday: 1,
      vatRegime: null,
      vatPeriod: null,
      vatDeadlineDay: null,
      vatConfirmedAt: null,
      runs: [],
      mutes: [],
    }),
    // voice slice 5: the Voix card in Paramètres généraux (owner view: spend shown)
    fixture(voiceStatus, { voice: 'badr', language: 'ary', packVersion: 'v1', names: true, listening: false, consented: false, available: true, spentMicroUsd: 400_000, capMicroUsd: 2_000_000 }),
    ...companyServer({ lockConfirmedOrders: opts.lockConfirmedOrders, invoicingLive: opts.invoicingLive }),
    ...planFixtures(...(opts.plan ?? [])),
    fixture(devicesList, [
      {
        id: '00000000-0000-4000-8000-000000000003',
        label: 'PC bureau',
        userId: DEMO_USER_ID,
        displayName: 'Samir Démo',
        isShop: false,
        kind: 'web',
        enrolledAt: '2026-11-17T08:00:00Z',
        revokedAt: null,
        lastSessionAt: '2026-11-17T09:30:00Z',
      },
    ]),
  ];
}
