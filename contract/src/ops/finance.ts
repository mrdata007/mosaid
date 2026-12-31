// Finance agent V1 (spec specs/agent-finance-2026-11-27.md §9; migrations 0706-0710).
// V1 is TEMPLATE-ONLY: no AI model call, no outbound request. Read ops return per-reader projections
// only (never raw facts / sections); hidden or unauthorized IDs answer not_found.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, Ok } from './common.js';

export const FINANCE_AGENT_NOTICE_VERSION = '2026-11-27' as const;

export const FINANCE_ALERT_RULES = [
  'A1_purchase',
  'A1_sale',
  'A2_bill',
  'A2_expense',
  'A3_cash_nodoc',
  'A3_cash_count',
  'A3_cash_limit',
  'A4_stock',
  'A5_customer',
  'A5_supplier',
  'A6_cash_sale',
  'B1_bill',
  'B2_expense',
  'B3_payment',
  'B4_till',
] as const;

/** The owner's own rules (1639): each has a limit in dirhams, or is off. */
export const FINANCE_OWN_RULES = ['B1_bill', 'B2_expense', 'B3_payment', 'B4_till'] as const;
export type FinanceOwnRule = (typeof FINANCE_OWN_RULES)[number];
export type FinanceAlertRule = (typeof FINANCE_ALERT_RULES)[number];

export const FINANCE_ALERT_STATUSES = ['nouveau', 'vu', 'normal', 'a_corriger'] as const;
export type FinanceAlertStatus = (typeof FINANCE_ALERT_STATUSES)[number];

const NoticeVersion = z.string().regex(/^[a-z0-9._-]{1,32}$/);
const IsoDate = z.iso.date();
const RuleSchema = z.enum(FINANCE_ALERT_RULES);
const StatusSchema = z.enum(FINANCE_ALERT_STATUSES);

export const FinanceRunSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['letter', 'alerts']),
  periodKey: z.string(),
  attempts: z.number().int(),
  status: z.enum(['running', 'ok', 'failed', 'paused']),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  errorCode: z.string().nullable(),
});

export const FinanceMuteSchema = z.strictObject({
  id: z.uuid(),
  rule: RuleSchema,
  supplierId: z.uuid().nullable(),
  supplierName: z.string().nullable(),
  itemId: z.uuid().nullable(),
  itemName: z.string().nullable(),
  mutedBy: z.uuid(),
  mutedByName: z.string(),
  mutedAt: z.string(),
  reason: z.string(),
});

export const financeAgentStatus = defineOp({
  name: 'finance_agent.status',
  input: z.strictObject({}),
  output: z.strictObject({
    available: z.boolean(),
    enabled: z.boolean(),
    isOwner: z.boolean(),
    paused: z.boolean(),
    pausedReason: z.string().nullable(),
    letterWeekday: z.number().int().min(1).max(7),
    vatRegime: z.enum(['encaissement', 'debit']).nullable(),
    vatPeriod: z.enum(['monthly', 'quarterly']).nullable(),
    vatDeadlineDay: z.number().int().min(1).max(31).nullable(),
    vatConfirmedAt: z.string().nullable(),
    runs: z.array(FinanceRunSchema),
    mutes: z.array(FinanceMuteSchema),
  }),
  shop: true,
});

export const companyEnableFinanceAgent = defineOp({
  name: 'company.enable_finance_agent',
  input: z.strictObject({ noticeVersion: NoticeVersion }),
  output: Ok,
  stepUp: true,
});

export const companyDisableFinanceAgent = defineOp({
  name: 'company.disable_finance_agent',
  input: z.strictObject({}),
  output: Ok,
});

export const financeAgentSettingsSave = defineOp({
  name: 'finance_agent.settings_save',
  input: z.strictObject({
    letterWeekday: z.number().int().min(1).max(7),
    vatRegime: z.enum(['encaissement', 'debit']),
    vatPeriod: z.enum(['monthly', 'quarterly']),
    confirmVat: z.boolean().default(false),
    vatDeadlineDay: z.number().int().min(1).max(31).nullable().optional(),
  }),
  output: Ok,
});

/** Owner only (1639). The four own rules with their limit; null = off. */
export const financeOwnRules = defineOp({
  name: 'finance_agent.own_rules',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ rule: z.enum(FINANCE_OWN_RULES), limitCentimes: z.number().int().nullable() })),
});

/** Owner only (1639). Sets one own rule: warned strictly above the limit, null switches it off. It blocks and sends nothing. */
export const financeOwnRuleSave = defineOp({
  name: 'finance_agent.own_rule_save',
  input: z.strictObject({ rule: z.enum(FINANCE_OWN_RULES), limitCentimes: z.number().int().min(100).max(1_000_000_000_000).nullable() }),
  output: Ok,
});

export const FinanceLetterSectionsSchema = z.strictObject({
  cashFlow: z
    .strictObject({
      inTotalCentimes: z.number().int(),
      inCashCentimes: z.number().int(),
      inBankCentimes: z.number().int(),
      /** All the money that went out, including what was given back to customers (1601), which no part below names. */
      outTotalCentimes: z.number().int(),
      outSuppliersCashCentimes: z.number().int(),
      outSuppliersBankCentimes: z.number().int(),
      outExpensesCashCentimes: z.number().int(),
      outExpensesBankCentimes: z.number().int(),
    })
    .optional(),
  cashPosition: z
    .strictObject({
      cashCentimes: z.number().int(),
      bankCentimes: z.number().int().nullable(),
      bankAsOf: z.string().nullable(),
      bankStale: z.boolean(),
    })
    .optional(),
  lateCustomers: z
    .strictObject({
      totalCount: z.number().int(),
      totalCentimes: z.number().int(),
      moreCount: z.number().int(),
      visibleForYou: z.boolean(),
      top: z.array(
        z.strictObject({
          customerId: z.uuid(),
          customerName: z.string().nullable(),
          openCentimes: z.number().int(),
          overdueDays: z.number().int(),
          invoiceCount: z.number().int(),
        }),
      ),
    })
    .optional(),
  billsDue: z
    .strictObject({
      count: z.number().int(),
      totalCentimes: z.number().int(),
      moreCount: z.number().int(),
      top: z.array(
        z.strictObject({
          billId: z.uuid(),
          supplierId: z.uuid().nullable(),
          supplierName: z.string().nullable(),
          supplierRef: z.string().nullable(),
          dueDate: z.string(),
          openCentimes: z.number().int(),
        }),
      ),
    })
    .optional(),
  vat: z
    .strictObject({
      computed: z.boolean(),
      source: z.enum(['ledger_vat_return', 'vat_settled_summary_range', 'vat_summary_range', 'none']),
      reason: z.string().optional(),
      pendingCount: z.number().int().optional(),
      collectedCentimes: z.number().int().optional(),
      deductibleCentimes: z.number().int().optional(),
      periodStart: z.string().optional(),
      periodEnd: z.string().optional(),
      deadline: z.string().optional(),
      reminderDate: z.string().nullable().optional(),
      regime: z.enum(['encaissement', 'debit']).optional(),
      periodKind: z.enum(['monthly', 'quarterly']).optional(),
    })
    .optional(),
  openAlertsCount: z.number().int(),
});

export const FinanceRenderedTextSchema = z.strictObject({
  fr: z.strictObject({
    title: z.string(),
    asOfLine: z.string(),
    lines: z.array(z.string()),
    shareText: z.string(),
  }),
  ar: z.strictObject({
    title: z.string(),
    asOfLine: z.string(),
    lines: z.array(z.string()),
    shareText: z.string(),
  }),
});

export const FinanceLetterSchema = z.strictObject({
  id: z.uuid(),
  weekStart: IsoDate,
  weekEnd: IsoDate,
  createdAt: z.string(),
  notEnoughData: z.boolean(),
  sections: FinanceLetterSectionsSchema,
  rendered: FinanceRenderedTextSchema,
});
export type FinanceLetter = z.output<typeof FinanceLetterSchema>;

export const financeLettersLatest = defineOp({
  name: 'finance_letters.latest',
  input: z.strictObject({}),
  output: z.strictObject({ letter: FinanceLetterSchema.nullable() }),
});

export const financeLettersList = defineOp({
  name: 'finance_letters.list',
  input: z.strictObject({
    limit: z.number().int().min(1).max(52).default(20),
    offset: z.number().int().min(0).default(0),
  }),
  output: z.strictObject({
    rows: z.array(FinanceLetterSchema),
    total: z.number().int(),
  }),
});

export const financeLettersGet = defineOp({
  name: 'finance_letters.get',
  input: z.strictObject({ letterId: z.uuid() }),
  output: FinanceLetterSchema,
});

export const financeLettersMarkShared = defineOp({
  name: 'finance_letters.mark_shared',
  input: z.strictObject({
    letterId: z.uuid(),
    channel: z.enum(['copy', 'share']).default('copy'),
  }),
  output: Ok,
});

const IdOut = z.strictObject({ id: Id });

export const financeLettersGenerateNow = defineOp({
  name: 'finance_letters.generate_now',
  input: z.strictObject({}),
  output: IdOut,
});

export const FinanceAlertLinkSchema = z.strictObject({
  type: z.string(),
  id: z.uuid(),
  parentId: z.uuid().nullable(),
});

export const FinanceAlertSchema = z.strictObject({
  id: z.uuid(),
  rule: RuleSchema,
  severity: z.enum(['info', 'warning', 'high']),
  status: StatusSchema,
  detectedDay: IsoDate,
  createdAt: z.string(),
  subjectType: z.string(),
  links: z.array(FinanceAlertLinkSchema),
  supplierId: z.uuid().nullable(),
  supplierName: z.string().nullable(),
  itemId: z.uuid().nullable(),
  itemName: z.string().nullable(),
  locationId: z.uuid().nullable(),
  locationName: z.string().nullable(),
  amountCentimes: z.number().int().nullable(),
  metrics: z.record(z.string(), z.unknown()),
  decidedBy: z.uuid().nullable(),
  decidedAt: z.string().nullable(),
  reason: z.string().nullable(),
  canDecide: z.boolean(),
  canMute: z.boolean().optional(),
  isSelfActor: z.boolean(),
  reasonRequired: z.boolean(),
  canRequestBillCheck: z.boolean(),
  summary: z.strictObject({ fr: z.string(), ar: z.string() }),
});
export type FinanceAlert = z.output<typeof FinanceAlertSchema>;

export const financeAlertsList = defineOp({
  name: 'finance_alerts.list',
  input: z.strictObject({
    rule: RuleSchema.nullable().optional(),
    status: StatusSchema.nullable().optional(),
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).default(0),
  }),
  output: z.strictObject({
    rows: z.array(FinanceAlertSchema),
    total: z.number().int(),
    overflow: z.array(
      z.strictObject({
        rule: RuleSchema,
        detectedDay: IsoDate,
        extraCount: z.number().int().positive(),
      }),
    ),
  }),
});

export const financeAlertsGet = defineOp({
  name: 'finance_alerts.get',
  input: z.strictObject({ alertId: z.uuid() }),
  output: FinanceAlertSchema,
});

export const financeAlertsCount = defineOp({
  name: 'finance_alerts.count',
  input: z.strictObject({}),
  output: z.strictObject({ count: z.number().int().nonnegative() }),
});

export const financeAlertsDecide = defineOp({
  name: 'finance_alerts.decide',
  input: z.strictObject({
    clientEventId: z.uuid(),
    alertId: z.uuid(),
    status: z.enum(['vu', 'normal', 'a_corriger']),
    reason: z.string().max(500).nullable().optional(),
  }),
  output: IdOut,
});

export const financeAlertsMute = defineOp({
  name: 'finance_alerts.mute',
  input: z.strictObject({
    clientEventId: z.uuid(),
    rule: RuleSchema,
    supplierId: z.uuid().nullable().optional(),
    itemId: z.uuid().nullable().optional(),
    reason: z.string().min(1).max(500),
  }),
  output: IdOut,
});

export const financeAlertsUnmute = defineOp({
  name: 'finance_alerts.unmute',
  input: z.strictObject({
    clientEventId: z.uuid(),
    muteId: z.uuid(),
  }),
  output: IdOut,
});

export const FINANCE_OPS = [
  financeAgentStatus,
  companyEnableFinanceAgent,
  companyDisableFinanceAgent,
  financeAgentSettingsSave,
  financeOwnRules,
  financeOwnRuleSave,
  financeLettersLatest,
  financeLettersList,
  financeLettersGet,
  financeLettersMarkShared,
  financeLettersGenerateNow,
  financeAlertsList,
  financeAlertsGet,
  financeAlertsCount,
  financeAlertsDecide,
  financeAlertsMute,
  financeAlertsUnmute,
] as const;
