// Alerts of the assistant on the phone (1634, docs/assistant-alerts.md): what each phone asked for, and today's short list.
import { z } from 'zod';
import { Id, Ok } from './common.js';
import { defineOp } from '../op.js';
import { isPushAddress } from './team-chat.js';

const Endpoint = z.string().max(1000).refine(isPushAddress);

/** What this phone was told (endpoint null: it has no address yet) and what the person may ask for. `key` null = this server sends none. */
export const assistantAlertsGet = defineOp({
  name: 'assistant_alerts.get',
  input: z.strictObject({ endpoint: Endpoint.nullable().default(null) }),
  output: z.strictObject({
    me: Id,
    company: Id,
    key: z.string().nullable(),
    canMarches: z.boolean(),
    canBusiness: z.boolean(),
    marches: z.boolean(),
    business: z.boolean(),
  }),
});

/** Both false = no more alerts on this phone. `hello`: the person has just said yes, one alert comes at once to show that it works. */
export const assistantAlertsSet = defineOp({
  name: 'assistant_alerts.set',
  input: z.strictObject({
    endpoint: Endpoint,
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
    lang: z.enum(['fr', 'ar']),
    marches: z.boolean(),
    business: z.boolean(),
    hello: z.boolean(),
  }),
  output: Ok,
});

const Count = z.number().int().nonnegative().nullable();
/** What needs a look today; null = the caller has no right to that part. late = customers, deadlines = followed tenders due within 7 days.
 *  warnings (1636) = open warnings of the finance agent; absent while the agent is off, or without a right to any of its rules. */
export const assistantAlertsToday = defineOp({
  name: 'assistant_alerts.today',
  input: z.strictObject({}),
  output: z.strictObject({ late: Count, stock: Count, papers: Count, deadlines: Count, warnings: Count.optional() }),
});

export const ASSISTANT_ALERTS_OPS = [assistantAlertsGet, assistantAlertsSet, assistantAlertsToday] as const;
