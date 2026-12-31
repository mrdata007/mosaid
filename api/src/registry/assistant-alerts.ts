// The assistant's alerts (1634): what a phone asked for, and today's short list. The database decides every right.
import { assistantAlertsGet, assistantAlertsSet, assistantAlertsToday } from '@erp/contract';
import type { FinanceAgentMode } from '../finance/worker.js';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { bool, ok, str } from '../rows.js';

/** The public key of this server's alerts; server.ts swaps in the real one (withAssistantAlerts). */
const getEntry = (key: string | null): RegistryEntry =>
  registerOp(assistantAlertsGet, {
    sql: `SELECT * FROM app.assistant_phone_get($1)`,
    params: (i) => [i.endpoint],
    guard: 'member_no_shop',
    map: (rows) => {
      const r = rows[0];
      return { me: str(r?.me), company: str(r?.company), key, canMarches: bool(r?.can_marches), canBusiness: bool(r?.can_business), marches: bool(r?.marches), business: bool(r?.business) };
    },
  });

/** Today's list; the warnings of the finance agent only where this server has the agent (FINANCE_AGENT, 1636). */
const todayEntry = (mode: FinanceAgentMode): RegistryEntry =>
  registerOp(assistantAlertsToday, { sql: `SELECT app.assistant_today($1) AS v`, params: () => [mode], guard: 'member_no_shop', map: (rows) => rows[0]?.v as never });

export function withAssistantAlerts(registry: ReadonlyMap<string, RegistryEntry>, key: string | null, mode: FinanceAgentMode): ReadonlyMap<string, RegistryEntry> {
  if (registry.get(assistantAlertsGet.name)?.op !== assistantAlertsGet) return registry;
  return new Map(registry).set(assistantAlertsGet.name, getEntry(key)).set(assistantAlertsToday.name, todayEntry(mode));
}

export const ASSISTANT_ALERTS_ENTRIES = [
  getEntry(null),
  registerOp(assistantAlertsSet, {
    sql: `SELECT app.assistant_phone_set($1, $2, $3, $4, $5, $6, $7)`,
    params: (i) => [i.endpoint, i.p256dh, i.auth, i.lang, i.marches, i.business, i.hello],
    guard: 'member_no_shop',
    map: ok,
  }),
  todayEntry('off'),
];
