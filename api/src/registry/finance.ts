// Finance agent V1 operation registry (spec §9; migrations 0706-0710).
// Every query is a fixed literal SELECT / app.* call.
// V1 is template-only: rendered FR/AR text is built in map() from the safe per-reader projection.
import {
  companyDisableFinanceAgent,
  companyEnableFinanceAgent,
  financeAgentSettingsSave,
  financeAgentStatus,
  financeAlertsCount,
  financeAlertsDecide,
  financeAlertsGet,
  financeAlertsList,
  financeAlertsMute,
  financeAlertsUnmute,
  financeLettersGenerateNow,
  financeLettersGet,
  financeLettersLatest,
  financeLettersList,
  financeLettersMarkShared,
  financeOwnRules,
  financeOwnRuleSave,
  type FinanceAlert,
  type FinanceLetter,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { renderAlertSummary, renderLetter } from '../finance/templates.js';
import type { FinanceAgentMode } from '../finance/worker.js';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { idOf, int, ok } from '../rows.js';

function withRenderedLetter(raw: unknown): FinanceLetter | null {
  if (!raw || typeof raw !== 'object') return null;
  const l = raw as Omit<FinanceLetter, 'rendered'>;
  return {
    ...l,
    rendered: renderLetter({
      weekStart: l.weekStart,
      weekEnd: l.weekEnd,
      notEnoughData: l.notEnoughData,
      sections: l.sections,
    }),
  };
}

function withAlertSummary(raw: unknown): FinanceAlert {
  const a = raw as Omit<FinanceAlert, 'summary'>;
  return {
    ...a,
    summary: renderAlertSummary({
      rule: a.rule,
      supplierName: a.supplierName,
      itemName: a.itemName,
      locationName: a.locationName,
      amountCentimes: a.amountCentimes,
      metrics: a.metrics,
    }),
  };
}

/** Every manage right of finance_rule_permissions (0706); the owner holds all. Mirrors app._finance_can_manage_any (0902). */
const FINANCE_MANAGE_ANY = {
  anyOf: ['purchases.manage', 'sales.manage', 'expenses.confirm', 'cash.manage', 'stock.correct', 'payments.record', 'supplier_payments.record'],
} as const;

/** Builds all 17 public finance agent ops bound to the server's FINANCE_AGENT mode (off | test | on). */
export function financeAgentEntries(mode: FinanceAgentMode): readonly RegistryEntry[] {
  return [
    registerOp(financeAgentStatus, {
      sql: `SELECT app.finance_agent_status($1) AS v`,
      params: () => [mode],
      guard: 'member',
      map: (rows) => rows[0]?.v as never,
    }),

    registerOp(companyEnableFinanceAgent, {
      sql: `SELECT app.set_company_finance_agent(true, $1, $2, false) AS done`,
      params: (i) => [i.noticeVersion, mode],
      guard: 'owner',
      map: ok,
    }),

    registerOp(companyDisableFinanceAgent, {
      sql: `SELECT app.set_company_finance_agent(false, NULL, $1, false) AS done`,
      params: () => [mode],
      guard: 'owner',
      map: ok,
    }),

    registerOp(financeAgentSettingsSave, {
      sql: `SELECT app.finance_agent_settings_save($1::smallint, $2, $3, $4::boolean, $5::smallint, $6) AS done`,
      params: (i) => [i.letterWeekday, i.vatRegime, i.vatPeriod, i.confirmVat, i.vatDeadlineDay ?? null, mode],
      guard: 'owner',
      map: ok,
    }),

    // 1639: the owner's own rules
    registerOp(financeOwnRules, {
      sql: `SELECT app.finance_own_rules($1) AS v`,
      params: () => [mode],
      guard: 'owner',
      map: (rows) => rows[0]?.v as never,
    }),

    registerOp(financeOwnRuleSave, {
      sql: `SELECT app.finance_own_rule_save($1, $2::bigint, $3) AS done`,
      params: (i) => [i.rule, i.limitCentimes, mode],
      guard: 'owner',
      map: ok,
    }),

    registerOp(financeLettersLatest, {
      sql: `SELECT app.finance_letters_latest($1) AS v`,
      params: () => [mode],
      guard: 'member_no_shop',
      map: (rows) => ({ letter: withRenderedLetter(rows[0]?.v ?? null) }),
    }),

    registerOp(financeLettersList, {
      sql: `SELECT app.finance_letters_list($1, $2::int, $3::int) AS v`,
      params: (i) => [mode, i.limit, i.offset],
      guard: 'member_no_shop',
      map: (rows) => {
        const v = (rows[0]?.v ?? { rows: [], total: 0 }) as { rows: unknown[]; total: number };
        return {
          rows: v.rows.map((r) => withRenderedLetter(r)!),
          total: v.total,
        };
      },
    }),

    registerOp(financeLettersGet, {
      sql: `SELECT app.finance_letter_get($1, $2::uuid) AS v`,
      params: (i) => [mode, i.letterId],
      guard: 'member_no_shop',
      map: (rows) => {
        const letter = withRenderedLetter(rows[0]?.v ?? null);
        if (!letter) throw new ApiError(404, 'not_found');
        return letter;
      },
    }),

    registerOp(financeLettersMarkShared, {
      sql: `SELECT app.finance_letter_mark_shared($1::uuid, $2, $3) AS done`,
      params: (i) => [i.letterId, i.channel, mode],
      guard: 'owner',
      map: ok,
    }),

    registerOp(financeLettersGenerateNow, {
      sql: `SELECT app.finance_letter_generate_now($1)::text AS id`,
      params: () => [mode],
      guard: 'owner',
      map: idOf,
    }),

    registerOp(financeAlertsList, {
      sql: `SELECT app.finance_alerts_list($1, $2, $3, $4::int, $5::int) AS v`,
      params: (i) => [mode, i.rule ?? null, i.status ?? null, i.limit, i.offset],
      guard: 'member_no_shop',
      map: (rows) => {
        const v = (rows[0]?.v ?? { rows: [], total: 0, overflow: [] }) as {
          rows: unknown[];
          total: number;
          overflow: { rule: FinanceAlert['rule']; detectedDay: string; extraCount: number }[];
        };
        return {
          rows: v.rows.map(withAlertSummary),
          total: v.total,
          overflow: v.overflow,
        };
      },
    }),

    registerOp(financeAlertsGet, {
      sql: `SELECT app.finance_alert_get($1, $2::uuid) AS v`,
      params: (i) => [mode, i.alertId],
      guard: 'member_no_shop',
      map: (rows) => {
        if (!rows[0]?.v) throw new ApiError(404, 'not_found');
        return withAlertSummary(rows[0].v);
      },
    }),

    registerOp(financeAlertsCount, {
      sql: `SELECT app.finance_alerts_count($1) AS n`,
      params: () => [mode],
      guard: 'member_no_shop',
      map: (rows) => ({ count: int(rows[0]?.n ?? 0) }),
    }),

    registerOp(financeAlertsDecide, {
      sql: `SELECT app.finance_alert_decide_once($1::uuid, $2::uuid, $3, $4, $5)::text AS id`,
      params: (i) => [i.clientEventId, i.alertId, i.status, i.reason ?? null, mode],
      guard: FINANCE_MANAGE_ANY,
      map: idOf,
    }),

    registerOp(financeAlertsMute, {
      sql: `SELECT app.finance_alert_mute_once($1::uuid, $2, $3::uuid, $4::uuid, $5, $6)::text AS id`,
      params: (i) => [i.clientEventId, i.rule, i.supplierId ?? null, i.itemId ?? null, i.reason, mode],
      guard: FINANCE_MANAGE_ANY,
      map: idOf,
    }),

    registerOp(financeAlertsUnmute, {
      sql: `SELECT app.finance_alert_unmute_once($1::uuid, $2::uuid, $3)::text AS id`,
      params: (i) => [i.clientEventId, i.muteId, mode],
      guard: 'owner',
      map: idOf,
    }),
  ];
}

/** Plain registry entries default to off (server.ts swaps them with config.financeAgent). */
export const FINANCE_ENTRIES = financeAgentEntries('off');

/** Replaces the finance agent entries in a registry with entries bound to `mode`. */
export function withFinanceAgent(registry: ReadonlyMap<string, RegistryEntry>, mode: FinanceAgentMode): ReadonlyMap<string, RegistryEntry> {
  const entries = financeAgentEntries(mode);
  const hasAny = entries.some((e) => registry.get(e.op.name)?.op === e.op);
  if (!hasAny) return registry;
  const copy = new Map(registry);
  for (const e of entries) {
    if (copy.get(e.op.name)?.op === e.op) copy.set(e.op.name, e);
  }
  return copy;
}
