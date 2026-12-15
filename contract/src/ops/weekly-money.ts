// Owner-only Accueil reads (1524). The server derives the company, date and access scope.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id } from './common.js';
import { IsoDate } from './sales.js';

const Key = z.enum(['late', 'bills', 'incoming', 'outgoing']);
export type WeeklyMoneyKey = z.infer<typeof Key>;
const Token = z.string().min(1).max(256);
// SUM(bigint) may exceed the safe integer range in JS. Never coerce it to a number.
const Centimes = z.string().regex(/^[1-9][0-9]*$/);

const Fact = z.strictObject({
  key: Key,
  count: z.int().positive(), // Distinct customers for late, proof rows for the other lists.
  centimes: Centimes,
  revision: Token,
});
export type WeeklyMoneyFact = z.infer<typeof Fact>;

export const moneyWeekly = defineOp({
  name: 'money.weekly',
  input: z.strictObject({}),
  output: z.strictObject({
    state: z.enum(['off', 'learning', 'quiet', 'ready']),
    today: IsoDate,
    monday: IsoDate,
    facts: z.array(Fact).max(4),
  }).refine(({ state, facts }) =>
    state === 'ready'
      ? facts.length > 0 && new Set(facts.map(f => f.key)).size === facts.length
      : facts.length === 0,
  ),
});
export type WeeklyMoneyBrief = z.infer<typeof moneyWeekly.output>;

const Row = z.strictObject({
  id: Id,
  source: z.enum(['invoice', 'bill', 'payment', 'issued']),
  reference: z.string(),
  party: z.string(),
  dueDate: IsoDate,
  status: z.string(),
  centimes: Centimes,
});
export type WeeklyMoneyRow = z.infer<typeof Row>;

export const moneyWeeklyRows = defineOp({
  name: 'money.weekly_rows',
  input: z.strictObject({ key: Key, revision: Token, cursor: Token.nullable() }),
  output: z.strictObject({
    stale: z.boolean(),
    nextCursor: Token.nullable(),
    rows: z.array(Row).max(50),
  }).refine(({ stale, rows, nextCursor }) => !stale || (rows.length === 0 && nextCursor === null)),
});
export type WeeklyMoneyPage = z.infer<typeof moneyWeeklyRows.output>;

// Personal preference. Separate ops leave strict, cached weekly brief responses unchanged.
const EmailPreference = z.strictObject({ state: z.enum(['unavailable', 'unverified', 'off', 'on']) });
export const moneyWeeklyEmail = defineOp({
  name: 'money.weekly_email',
  input: z.strictObject({}),
  output: EmailPreference,
});
export const moneySetWeeklyEmail = defineOp({
  name: 'money.set_weekly_email',
  input: z.strictObject({ enabled: z.boolean() }),
  output: EmailPreference,
});

export const WEEKLY_MONEY_OPS = [moneyWeekly, moneyWeeklyRows, moneyWeeklyEmail, moneySetWeeklyEmail] as const;
