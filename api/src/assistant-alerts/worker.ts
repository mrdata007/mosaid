// The assistant's alerts on the phone (1634, docs/assistant-alerts.md). A round every 20 seconds, inside the API:
//   - a phone that has just said yes gets one alert at once;
//   - the people due now (the database holds the hours and the once-a-day rule) are looked at one by one, AS THAT PERSON
//     (app_user, their company): what they may not see is not counted.
// No model, no cost. Numbers only in the alert. The day is taken in the same transaction as the look, before anything is sent:
// a restart in between loses that alert, it never rings twice. Logs: short codes and counts, never a name or an address.
import { isPushAddress } from '@erp/contract';
import type { DbPool } from '../db.js';
import { inTransaction, setUserContext } from '../executor.js';
import type { FinanceAgentMode } from '../finance/worker.js';
import { alertErrorCode, pushTo, type AlertKeys, type PushFetch } from '../team-chat/alerts.js';
import { alertOf, helloText, type Kind, type Lang } from './text.js';

export interface AssistantAlertsDeps {
  pool: DbPool;
  keys: AlertKeys;
  contact: string;
  /** FINANCE_AGENT of this server: its warnings are counted in the morning alert (1636). Left out: off. */
  financeAgent?: FinanceAgentMode;
  fetch?: PushFetch;
  now?: () => Date;
  log?: { warn: (o: object, msg: string) => void };
}
interface Phone {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  lang: Lang;
  company_name: string;
}
export interface RoundReport {
  looked: number;
  sent: number;
  failed: number;
}

const EVERY_MS = 20_000;
const BATCH = 200;
/** A phone off all day has nothing to do with this morning's list. */
const TTL_S = 43_200;
/** A look that breaks is tried again, not all morning long. */
const MAX_TRIES = 3;

export function makeAssistantRound(deps: AssistantAlertsDeps): () => Promise<RoundReport> {
  const { pool, keys, contact, financeAgent = 'off', fetch: send = fetch as unknown as PushFetch, now = () => new Date(), log } = deps;
  const broken = new Map<string, number>();
  let brokenDay = '';

  const asServer = <T extends object>(sql: string, params: unknown[]) =>
    inTransaction(pool, async (c) => {
      await c.query('SET LOCAL ROLE app_auth');
      return c.query<T>(sql, params);
    });

  async function ring(phones: Phone[], kind: Kind | 'hello', textOf: (p: Phone) => object, report: RoundReport): Promise<void> {
    await Promise.all(
      phones.map(async (p) => {
        try {
          if (!isPushAddress(p.endpoint)) return;
          const answer = await pushTo({ keys, contact, send }, p, { text: textOf(p), topic: `assistant-${kind}`, ttl: TTL_S, urgency: 'normal' });
          if (answer === 'gone') await asServer('SELECT auth.assistant_alert_gone($1, $2)', [p.id, p.endpoint]);
          else report.sent++;
        } catch (err) {
          report.failed++;
          log?.warn({ code: alertErrorCode(err), kind }, 'assistant_alert_failed');
        }
      }),
    );
  }

  return async () => {
    const report: RoundReport = { looked: 0, sent: 0, failed: 0 };
    const at = now().toISOString();
    if (brokenDay !== at.slice(0, 10)) {
      broken.clear();
      brokenDay = at.slice(0, 10);
    }
    const fresh = await asServer<Phone>('SELECT id::text, endpoint, p256dh, auth, lang, company_name FROM auth.assistant_alert_hello()', []);
    await ring(fresh, 'hello', (p) => helloText(p.lang, p.company_name), report);

    const due = await asServer<{ company_id: string; user_id: string; kind: Kind }>(
      'SELECT company_id::text, user_id::text, kind FROM auth.assistant_alerts_due($1::timestamptz, $2)', [at, BATCH + broken.size]);
    for (const d of due) {
      const id = `${d.kind}:${d.company_id}:${d.user_id}`;
      if ((broken.get(id) ?? 0) >= MAX_TRIES) continue;
      report.looked++;
      try {
        const facts = await inTransaction(pool, async (c) => {
          await setUserContext(c, { userId: d.user_id, companyId: d.company_id, deviceId: '', pinVerifiedAt: null, isShop: false });
          return (await c.query<{ v: Record<string, unknown> | null }>('SELECT app.assistant_alert_take($1, $2::timestamptz, $3) AS v', [d.kind, at, financeAgent]))[0]?.v ?? null;
        });
        if (!facts) continue;
        const phones = await asServer<Phone>(
          'SELECT id::text, endpoint, p256dh, auth, lang, company_name FROM auth.assistant_alert_phones($1, $2, $3)', [d.company_id, d.user_id, d.kind]);
        await ring(phones, d.kind, (p) => alertOf(d.kind, facts, p.lang, p.company_name), report);
      } catch (err) {
        broken.set(id, (broken.get(id) ?? 0) + 1);
        log?.warn({ code: alertErrorCode(err), kind: d.kind }, 'assistant_look_failed');
      }
    }
    return report;
  };
}

/** Returns the stop function: it waits for the round that is running. */
export function startAssistantAlerts(deps: AssistantAlertsDeps, everyMs = EVERY_MS): () => Promise<void> {
  const round = makeAssistantRound(deps);
  let running: Promise<unknown> | null = null;
  const timer = setInterval(() => {
    running ??= round()
      .catch((err: unknown) => deps.log?.warn({ code: alertErrorCode(err) }, 'assistant_round_failed'))
      .finally(() => (running = null));
  }, everyMs);
  timer.unref?.();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
