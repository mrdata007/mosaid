// Invented sample data for tests and Playwright (no company data in git). Every value goes through
// fixture(), which parses it with the op's output schema: a fixture cannot drift from the contract.
import {
  companyAckInvoicingNotice,
  companyCostBasisSwitchGet,
  companyCostBasisSwitchLines,
  companyCostBasisSwitchPreview,
  companySetConstructionPack,
  companySetPayrollEnabled,
  companySetCashForecast,
  companySetCostBasis,
  companySetInvoiceNumberFormat,
  companySetInvoicingLive,
  companySetLockConfirmedOrders,
  companySwitchCostBasis,
  CONSTRUCTION_PACK_CODES,
  devicesList,
  financeAgentStatus,
  meCompany,
  mePermissions,
  noticesMine,
  ownerTransferGet,
  planStatus,
  recoveryGet,
  recoverySetChannel,
  voiceStatus,
  type CostBasisSwitchReport,
  type OpOutput,
  type VatRecoveredAnswer,
  type z,
} from '@erp/contract';
import { fixture, type FixtureEntry } from '../api/transport';

export type DemoSwitchReport = z.output<typeof CostBasisSwitchReport>;

/** Default invented dry-run / switch report for unit tests and Playwright (no real company data). */
export function demoCostBasisSwitchReport(overrides: Partial<DemoSwitchReport> = {}): DemoSwitchReport {
  const vatRecovered = overrides.vatAlreadyRecovered ?? 'unknown';
  return {
    dryRun: true,
    switchId: null,
    switchedAt: null,
    switchedOn: '2026-11-27',
    vatAlreadyRecovered: vatRecovered,
    needsAccountantVatStamp: vatRecovered !== 'yes',
    itemsRevalued: 2,
    valueBeforeCentimes: 90000,
    valueAfterCentimes: 86000,
    deltaCentimes: -4000,
    currentYearVatCentimes: 2000,
    priorYearVatCentimes: 2000,
    estimatedValueCentimes: 0,
    estimatedVatCentimes: 0,
    estimatedLineCount: 0,
    uncoveredItemsCount: 0,
    uncoveredValueCentimes: 0,
    projectsRestated: 1,
    projectDeltaCentimes: -1500,
    items: [
      {
        itemId: '00000000-0000-4000-8000-000000000101',
        itemCode: 'BOIS-01',
        itemName: 'Panneau chêne',
        unitCode: 'm²',
        qtyOnHand: '60.000',
        valueBeforeCentimes: 68000,
        valueAfterCentimes: 66000,
        deltaCentimes: -2000,
        currentYearVatCentimes: 0,
        priorYearVatCentimes: 2000,
        basisStatus: 'actual',
        estimatedValueCentimes: 0,
        estimatedVatCentimes: 0,
        uncoveredQty: '0.000',
        uncoveredValueCentimes: 0,
      },
      {
        itemId: '00000000-0000-4000-8000-000000000102',
        itemCode: 'VIS-10',
        itemName: 'Vis inox',
        unitCode: 'boîte',
        qtyOnHand: '20.000',
        valueBeforeCentimes: 22000,
        valueAfterCentimes: 20000,
        deltaCentimes: -2000,
        currentYearVatCentimes: 2000,
        priorYearVatCentimes: 0,
        basisStatus: 'actual',
        estimatedValueCentimes: 0,
        estimatedVatCentimes: 0,
        uncoveredQty: '0.000',
        uncoveredValueCentimes: 0,
      },
    ],
    byRate: [
      { rateBp: 2000, vatRemovedCentimes: 2000 },
      { rateBp: 1000, vatRemovedCentimes: 2000 },
      { rateBp: 0, vatRemovedCentimes: 0 },
    ],
    byYear: [
      { fiscalYear: 2025, isPriorYear: true, accountHint: 'prior_year_6588', vatRemovedCentimes: 2000 },
      { fiscalYear: 2026, isPriorYear: false, accountHint: 'stock_variation', vatRemovedCentimes: 2000 },
    ],
    projects: [
      {
        projectId: '00000000-0000-4000-8070-000000000001',
        projectNumber: 1,
        projectYear: 2026,
        projectName: 'Cuisine villa Anfa',
        materialsVatCentimes: 1000,
        otherVatCentimes: 500,
        totalVatCentimes: 1500,
      },
    ],
    lines: [
      {
        lineNo: 1,
        itemId: '00000000-0000-4000-8000-000000000101',
        itemCode: 'BOIS-01',
        itemName: 'Panneau chêne',
        unitCode: 'm²',
        stockMovementId: '00000000-0000-4000-8000-000000000201',
        movementType: 'receipt',
        basisKind: 'actual',
        receiptRef: 'BRF-2026-0002',
        receiptDate: '2026-10-12',
        qtyAttributed: '50.000',
        qtyReceived: '50.000',
        attributedValueCentimes: 50000,
        movementValueCentimes: 50000,
        movementVatCentimes: 0,
        observedRateBp: 0,
        vatRemovedCentimes: 0,
        fiscalYear: 2026,
        isPriorYear: false,
      },
      {
        lineNo: 2,
        itemId: '00000000-0000-4000-8000-000000000101',
        itemCode: 'BOIS-01',
        itemName: 'Panneau chêne',
        unitCode: 'm²',
        stockMovementId: '00000000-0000-4000-8000-000000000202',
        movementType: 'receipt',
        basisKind: 'actual',
        receiptRef: 'BRF-2025-0014',
        receiptDate: '2025-11-05',
        qtyAttributed: '10.000',
        qtyReceived: '100.000',
        attributedValueCentimes: 12000,
        movementValueCentimes: 120000,
        movementVatCentimes: 20000,
        observedRateBp: 2000,
        vatRemovedCentimes: 2000,
        fiscalYear: 2025,
        isPriorYear: true,
      },
      {
        lineNo: 3,
        itemId: '00000000-0000-4000-8000-000000000102',
        itemCode: 'VIS-10',
        itemName: 'Vis inox',
        unitCode: 'boîte',
        stockMovementId: '00000000-0000-4000-8000-000000000203',
        movementType: 'receipt',
        basisKind: 'actual',
        receiptRef: 'BRF-2026-0005',
        receiptDate: '2026-11-02',
        qtyAttributed: '20.000',
        qtyReceived: '20.000',
        attributedValueCentimes: 22000,
        movementValueCentimes: 22000,
        movementVatCentimes: 2000,
        observedRateBp: 1000,
        vatRemovedCentimes: 2000,
        fiscalYear: 2026,
        isPriorYear: false,
      },
    ],
    ...overrides,
  };
}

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
    recoveryNumberingHold?: true;
    constructionPack?: boolean;
    payrollEnabled?: boolean;
    /** 0972: the plan includes payroll (Pro, Marchés). true unless said; false = Atelier. */
    payrollAvailable?: boolean;
    /** 1190: W5-2 cash forecast switch. */
    cashForecast?: boolean;
    customerPortal?: boolean;
    /** 1494: per-company module switch for UBL 2.1 XML export. */
    ublEnabled?: boolean;
    permissions?: string[];
    recoveryEmail?: string | null;
    /** 0727: 'ht' unless said (the default of a new company). */
    costBasis?: 'ht' | 'ttc';
    costBasisStatus?: Partial<OpOutput<typeof meCompany>['costBasisStatus']>;
    /** 0728: dry-run preview report and/or stored switch report. */
    costBasisSwitchPreview?: DemoSwitchReport;
    costBasisSwitchReport?: DemoSwitchReport | null;
  } = {},
): FixtureEntry[] {
  const state = {
    costBasis: init.costBasis ?? ('ht' as 'ht' | 'ttc'),
    lockConfirmedOrders: init.lockConfirmedOrders ?? false,
    invoicingLive: init.invoicingLive ?? false,
    format: '{kind_prefix}-{year}-{number:0000}',
    constructionPack: init.constructionPack ?? true,
    payrollEnabled: init.payrollEnabled ?? false,
    cashForecast: init.cashForecast ?? false,
    recoveryEmail: init.recoveryEmail ?? null,
    recoveryChannel: 'sms' as 'sms' | 'email',
    switchReport: (init.costBasisSwitchReport ?? null) as DemoSwitchReport | null,
    switchEvent: null as { id: string; vatRecovered: z.output<typeof VatRecoveredAnswer>; switchId: string } | null,
    invoicingAutoNotice: init.invoicingAutoNotice ?? false,
  };
  const isOwner = init.isOwner ?? true;
  const fail = (status: number, code: string) => ({ status, body: { code } });
  const buildPreview = (vatRecovered: z.output<typeof VatRecoveredAnswer>): DemoSwitchReport =>
    demoCostBasisSwitchReport({
      ...init.costBasisSwitchPreview,
      dryRun: true,
      switchId: null,
      switchedAt: null,
      vatAlreadyRecovered: vatRecovered,
      needsAccountantVatStamp: vatRecovered !== 'yes',
    });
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
    fixture(ownerTransferGet, null),
    fixture(meCompany, () => ({
      id: DEMO_COMPANY_ID,
      name: 'Atelier Démo',
      invoicingLive: state.invoicingLive,
      pricesIncludeVat: init.pricesIncludeVat ?? false,
      lockConfirmedOrders: state.lockConfirmedOrders,
      invoiceNumberFormat: state.format,
      isOwner,
      ...(init.recoveryNumberingHold ? { recoveryNumberingHold: true as const } : {}),
      constructionPack: state.constructionPack,
      payrollEnabled: state.payrollEnabled,
      payrollAvailable: init.payrollAvailable ?? true,
      cashForecast: state.cashForecast,
      ...(init.customerPortal !== undefined ? { customerPortal: init.customerPortal } : {}),
      ...(init.ublEnabled !== undefined ? { ublEnabled: init.ublEnabled } : {}),
      ...(init.invoicingStatus ? { invoicingStatus: init.invoicingStatus } : {}),
      invoicingAutoNotice: isOwner && state.invoicingAutoNotice,
      costBasis: state.costBasis,
      costBasisStatus: {
        locked: false,
        vatOnSales: false,
        ledgerLive: false,
        vatProrataBp: 10000,
        ...init.costBasisStatus,
        ...(state.costBasis === 'ht' ? { vatOnSales: false } : {}),
      },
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
    // 0728 (W3-A5): controlled TTC -> HT switch preview, confirm, stored report, and paged lines
    {
      op: companyCostBasisSwitchPreview,
      answer: (raw) => {
        if (!isOwner) return fail(403, 'forbidden_role');
        if (state.costBasis === 'ht') return fail(409, 'already_decided');
        if (init.costBasisStatus?.ledgerLive) return fail(409, 'ledger_live_basis');
        const vatRecovered = ((raw as { vatRecovered?: z.output<typeof VatRecoveredAnswer> })?.vatRecovered ?? 'unknown');
        return { status: 200, body: { data: buildPreview(vatRecovered) } };
      },
    },
    {
      op: companySwitchCostBasis,
      answer: (raw) => {
        if (!isOwner) return fail(403, 'forbidden_role');
        const { clientEventId, vatRecovered } = raw as { clientEventId: string; vatRecovered: z.output<typeof VatRecoveredAnswer> };
        if (state.switchEvent?.id === clientEventId) {
          if (state.switchEvent.vatRecovered !== vatRecovered) return fail(400, 'invalid_event');
          return { status: 200, body: { data: { id: state.switchEvent.switchId } } };
        }
        if (state.costBasis === 'ht') return fail(409, 'already_decided');
        if (init.costBasisStatus?.ledgerLive) return fail(409, 'ledger_live_basis');
        const switchId = '00000000-0000-4000-8000-000000000728';
        state.costBasis = 'ht';
        state.switchReport = {
          ...buildPreview(vatRecovered),
          dryRun: false,
          switchId,
          switchedAt: '2026-11-27T12:00:00Z',
        };
        state.switchEvent = { id: clientEventId, vatRecovered, switchId };
        return { status: 200, body: { data: { id: switchId } } };
      },
    },
    fixture(companyCostBasisSwitchGet, () => state.switchReport),
    {
      op: companyCostBasisSwitchLines,
      answer: (raw) => {
        const q = raw as { dryRun?: boolean; vatRecovered?: z.output<typeof VatRecoveredAnswer>; offset?: number; limit?: number };
        const rep = q.dryRun ? buildPreview(q.vatRecovered ?? 'unknown') : state.switchReport;
        const all = rep?.lines ?? [];
        const offset = q.offset ?? 0;
        const limit = q.limit ?? 80;
        const rows = all.slice(offset, offset + limit);
        return {
          status: 200,
          body: { data: { rows, total: all.length, groups: [], totals: { count: all.length, htCentimes: null, ttcCentimes: null } } },
        };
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
    {
      op: companySetPayrollEnabled,
      answer: (raw) => {
        if (!isOwner) return fail(403, 'forbidden_role');
        if ((raw as { on: boolean }).on && init.payrollAvailable === false) return fail(403, 'plan_upgrade_required');
        state.payrollEnabled = (raw as { on: boolean }).on;
        return { status: 200, body: { data: { on: state.payrollEnabled } } };
      },
    },
    {
      op: companySetCashForecast,
      answer: (raw) => {
        if (!isOwner) return fail(403, 'forbidden_role');
        state.cashForecast = (raw as { on: boolean }).on;
        return { status: 200, body: { data: { on: state.cashForecast } } };
      },
    },
    ...(init.permissions
      ? [fixture(mePermissions, () => init.permissions!.filter((code) =>
          (state.constructionPack || !CONSTRUCTION_PACK_CODES.includes(code)) && (state.payrollEnabled || !code.startsWith('payroll.')),
        ))]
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

export function demoFixtures(
  opts: {
    plan?: DemoPlan[];
    lockConfirmedOrders?: boolean;
    invoicingLive?: boolean;
    costBasis?: 'ht' | 'ttc';
    costBasisStatus?: Partial<OpOutput<typeof meCompany>['costBasisStatus']>;
    costBasisSwitchPreview?: DemoSwitchReport;
    costBasisSwitchReport?: DemoSwitchReport | null;
  } = {},
): FixtureEntry[] {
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
    ...companyServer({
      lockConfirmedOrders: opts.lockConfirmedOrders,
      invoicingLive: opts.invoicingLive,
      costBasis: opts.costBasis,
      costBasisStatus: opts.costBasisStatus,
      costBasisSwitchPreview: opts.costBasisSwitchPreview,
      costBasisSwitchReport: opts.costBasisSwitchReport,
    }),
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
        appSeenAt: null,
      },
    ]),
  ];
}
