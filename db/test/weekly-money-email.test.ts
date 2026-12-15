// Disposable companies, database clock and outbox only. No sender or external delivery.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { seedCompany, seedPartners } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { shiftDay } from './fixtures/db-day.js';

let db: TestDb;
let monday: string;
const event = 'weekly_money_brief';
const enqueueSql = 'SELECT app.lifecycle_enqueue_weekly_money() AS n';
const sql = <T extends object>(text: string, args: unknown[] = []) => db.db.query<T>(text, args);
const mailer = <T extends object>(text: string, args: unknown[] = []) => db.asAdmin(async q => {
  await q('SET LOCAL ROLE app_mailer');
  return q<T>(text, args);
});
const enqueue = async () => (await mailer<{ n: number }>(enqueueSql))[0]!.n;
const claim = () => mailer<{ id: string; recipient: string }>('SELECT * FROM app.lifecycle_claim(100, ARRAY[$1]::text[])', [event]);
const clock = (days: number, time: string) =>
  sql("SELECT set_config('test.weekly_now', $1, false)", [`${shiftDay(monday, days)} ${time}`]);

beforeAll(async () => {
  db = await createTestDb();
  monday = (await sql<{ day: string }>(
    "SELECT (date_trunc('week', app.today()::timestamp)::date + 7)::text AS day",
  ))[0]!.day;
  // Keep the brief's business day and the mailer's Casablanca clock in sync, including across midnight.
  await db.db.exec(`
    CREATE OR REPLACE FUNCTION app._weekly_money_now() RETURNS timestamp LANGUAGE sql STABLE
      AS $$ SELECT current_setting('test.weekly_now')::timestamp $$;
    CREATE OR REPLACE FUNCTION app.today() RETURNS date LANGUAGE sql STABLE
      AS $$ SELECT current_setting('test.weekly_now')::timestamp::date $$;
  `);
}, 300_000);
beforeEach(async () => { await clock(0, '08:00'); });
afterEach(async () => {
  // The scheduled job visits every opted-in company in this test database.
  await sql('UPDATE public.companies SET weekly_money_brief = false WHERE weekly_money_brief');
});
afterAll(async () => { await db?.db.close(); });

async function company() {
  const co = await seedCompany(db, 'Weekly mail ' + randomUUID());
  const { customer } = await seedPartners(db, co);
  const owner = { companyId: co.companyId, userId: co.userIds.owner };
  const email = `${owner.userId}@mosaid.test`;
  await sql('INSERT INTO auth.credentials(user_id, email, email_verified_at) VALUES ($1,$2,now())', [owner.userId, email]);
  await sql("UPDATE public.users SET preferred_language='ar' WHERE id=$1", [owner.userId]);
  await sql('UPDATE public.companies SET weekly_money_brief=true WHERE id=$1', [co.companyId]);
  return { co, owner, customer, email };
}
type Company = Awaited<ReturnType<typeof company>>;

async function preference(who: UserCtx, enabled?: boolean, available = true, ai = false) {
  return db.asUser(who, async q => {
    if (ai) await q("SELECT set_config('app.ai_channel','1',true)");
    const query = enabled === undefined ? 'SELECT app.money_weekly_email($1) AS v' : 'SELECT app.money_set_weekly_email($2,$1) AS v';
    return (await q<{ v: { state: string } }>(query, enabled === undefined ? [available] : [available, enabled]))[0]!.v;
  });
}
async function cheque(c: Company, due = monday) {
  const info = { number: randomUUID().slice(0, 10), bank_name: 'Test', due_date: due };
  return db.asUser(c.owner, async q => (await q<{ id: string }>(
    "SELECT app.record_customer_payment_once($1,$2,'cheque',12345,app.today(),$3::jsonb,NULL,'[]'::jsonb) AS id",
    [randomUUID(), c.customer, JSON.stringify(info)],
  ))[0]!.id);
}
async function ready() {
  const c = await company();
  const id = await cheque(c);
  await cheque(c, shiftDay(monday, 7)); // Second instrument unlocks the brief and keeps next Monday actionable.
  expect(await preference(c.owner, true)).toEqual({ state: 'on' });
  return { ...c, id };
}

it('requires an available template, company rollout, verified owner and explicit opt-in', async () => {
  const { owner } = await company();
  expect(await preference(owner)).toEqual({ state: 'off' });
  expect(await preference(owner, undefined, false)).toEqual({ state: 'unavailable' });
  await expect(preference(owner, true, false)).rejects.toThrow('invalid_event');
  await sql('UPDATE auth.credentials SET email_verified_at=NULL WHERE user_id=$1', [owner.userId]);
  expect(await preference(owner)).toEqual({ state: 'unverified' });
  await expect(preference(owner, true)).rejects.toThrow('invalid_event');
  await sql('UPDATE auth.credentials SET email_verified_at=now() WHERE user_id=$1', [owner.userId]);
  expect(await preference(owner)).toEqual({ state: 'off' });
  await sql('UPDATE public.companies SET weekly_money_brief=false WHERE id=$1', [owner.companyId]);
  expect(await preference(owner)).toEqual({ state: 'unavailable' });
  await expect(preference(owner, true)).rejects.toThrow('invalid_event');
  const test = await company();
  await sql('INSERT INTO app.test_companies(company_id) VALUES ($1)', [test.co.companyId]);
  await expect(preference(test.owner, true)).rejects.toThrow('invalid_event');
});

it('blocks finance members, AI channels and direct scheduling by an owner', async () => {
  const { owner, co } = await company();
  for (const enabled of [undefined, true]) {
    await expect(preference({ ...owner, userId: co.userIds.finance }, enabled)).rejects.toThrow('forbidden_role');
    await expect(preference(owner, enabled, true, true)).rejects.toThrow('forbidden_role');
  }
  await expect(db.asUser(owner, q => q(enqueueSql))).rejects.toThrow(/permission denied/);
  await expect(db.asUser(owner, q => q('SELECT * FROM app.lifecycle_claim()'))).rejects.toThrow(/permission denied/);
  expect(await preference(owner)).toEqual({ state: 'off' });
});

it('suppresses mail without consent, below the history gate and with no current facts', async () => {
  const c = await company();
  await cheque(c, shiftDay(monday, 7));
  await cheque(c, shiftDay(monday, 8));
  const learning = await company();
  await cheque(learning);
  const off = await company();
  await cheque(off);
  await cheque(off);
  for (const x of [c, learning]) expect(await preference(x.owner, true)).toEqual({ state: 'on' });
  expect(await enqueue()).toBe(0);
  expect(await claim()).toEqual([]);
});

it('queues once per company and Monday starting at 08:00, always in French with no business data', async () => {
  const a = await ready();
  await clock(0, '07:59:59');
  expect(await enqueue()).toBe(0);
  await clock(0, '08:00:00');
  expect(await enqueue()).toBe(1);
  expect(await enqueue()).toBe(0);
  const queued = await sql<{ id: string }>(
    'SELECT id, company_id, user_id, recipient, recipient_name, lang, params FROM app.lifecycle_event_outbox WHERE event=$1 AND company_id=$2',
    [event, a.co.companyId],
  );
  expect(queued).toEqual([{
    id: expect.any(String), company_id: a.co.companyId, user_id: a.owner.userId,
    recipient: a.email, recipient_name: '', lang: 'fr', params: {},
  }]);
  expect(await claim()).toEqual([{
    id: queued[0]!.id, event, recipient: a.email, recipient_name: '', lang: 'fr', params: {}, attempts: 1,
  }]);
  const b = await ready();
  await clock(0, '23:59:59');
  expect(await enqueue()).toBe(1);
  expect(await claim()).toMatchObject([{ recipient: b.email }]);
  await clock(7, '08:00');
  expect(await enqueue()).toBe(2);
  expect((await claim()).map(r => r.recipient).sort()).toEqual([a.email, b.email].sort());
  expect(await enqueue()).toBe(0);
});

it('does not enqueue on Tuesday or deliver a previous week alongside the new one', async () => {
  const old = await ready();
  expect(await enqueue()).toBe(1);
  const other = await ready();
  await clock(1, '00:00');
  expect(await enqueue()).toBe(0);
  await clock(7, '08:00');
  expect(await enqueue()).toBe(2);
  expect((await claim()).map(r => r.recipient).sort()).toEqual([old.email, other.email].sort());
});

it('rechecks consent before retrying the same event, even with the default claim filter', async () => {
  const c = await ready();
  expect(await enqueue()).toBe(1);
  const [first] = await claim();
  expect(first?.recipient).toBe(c.email);
  expect(await mailer("SELECT app.lifecycle_finish($1,false,'timeout',true) AS state", [first!.id])).toEqual([{ state: 'pending' }]);
  await sql("UPDATE app.lifecycle_event_outbox SET next_attempt_at=now()-interval '1 minute' WHERE id=$1", [first!.id]);
  expect(await preference(c.owner, false)).toEqual({ state: 'off' });
  expect(await mailer('SELECT * FROM app.lifecycle_claim() WHERE event=$1', [event])).toEqual([]);
});

async function successorFor({ co, owner }: Company) {
  const successor = { ...owner, userId: co.userIds.admin };
  await sql('INSERT INTO auth.credentials(user_id,email,email_verified_at) VALUES ($1,$2,now())',
    [successor.userId, `${successor.userId}@mosaid.test`]);
  return successor;
}

async function transfer({ co }: Company, from: UserCtx, to: UserCtx) {
  const [request] = await db.asUser(from, q => q<{ id: string }>(
    'SELECT app.request_owner_transfer($1, $2) AS id', [to.userId, co.roleIds.admin],
  ));
  await db.asUser(to, q => q('SELECT app.confirm_owner_transfer($1)', [request!.id]));
}

it('does not transfer consent or a queued message to a new owner', async () => {
  const c = await ready();
  expect(await enqueue()).toBe(1);
  const successor = await successorFor(c);
  // Atomic role swap, preserving the single-owner constraint (1085).
  await sql(`UPDATE public.memberships SET role_id = CASE WHEN user_id=$2 THEN $4::uuid ELSE $5::uuid END
             WHERE company_id=$1 AND user_id IN ($2,$3)`,
    [c.co.companyId, c.owner.userId, successor.userId, c.co.roleIds.admin, c.co.roleIds.owner]);
  expect(await preference(successor)).toEqual({ state: 'off' });
  expect(await claim()).toEqual([]);
  expect(await enqueue()).toBe(0);
  await preference(successor, true);
  expect(await enqueue()).toBe(1);
  expect(await claim()).toMatchObject([{ recipient: `${successor.userId}@mosaid.test` }]);
});

it.each(['ownership', 'verified address', 'verification timestamp'] as const)(
  'requires fresh consent after the original %s returns, even with a pending event',
  async change => {
    const c = await ready();
    expect(await enqueue()).toBe(1);
    const queued = await sql<{ id: string }>(
      "SELECT id FROM app.lifecycle_event_outbox WHERE company_id=$1 AND user_id=$2 AND event=$3 AND status='pending'",
      [c.co.companyId, c.owner.userId, event],
    );
    expect(queued).toHaveLength(1);
    if (change === 'ownership') {
      const successor = await successorFor(c);
      // Both nominees need a PIN and a verified recovery address (1086).
      await sql("UPDATE auth.credentials SET pin_hash='scrypt$h', pin_salt='s', pin_set_at=now() WHERE user_id IN ($1,$2)",
        [c.owner.userId, successor.userId]);
      expect(await preference(c.owner)).toEqual({ state: 'on' });
      await transfer(c, c.owner, successor);
      expect(await preference(successor)).toEqual({ state: 'off' });
      expect(await enqueue()).toBe(0); // B never opts in. Keep A's event unclaimed until A returns.
      await transfer(c, successor, c.owner);
    } else {
      // Reuse the exact verification timestamp. A hash + verified_at comparison alone would match again.
      const verifiedAt = async () => (await sql<{ stamp: string }>(
        'SELECT email_verified_at::text AS stamp FROM auth.credentials WHERE user_id=$1', [c.owner.userId],
      ))[0]!.stamp;
      const stamp = await verifiedAt();
      expect(stamp).toBeTruthy();
      if (change === 'verified address') {
        for (const address of [`other-${c.email}`, c.email]) {
          await sql('UPDATE auth.credentials SET email=$2 WHERE user_id=$1', [c.owner.userId, address]);
          expect(await verifiedAt()).toBe(stamp);
        }
      } else {
        await sql('UPDATE auth.credentials SET email_verified_at=NULL WHERE user_id=$1', [c.owner.userId]);
        expect(await preference(c.owner)).toEqual({ state: 'unverified' });
        await sql('UPDATE auth.credentials SET email_verified_at=$2 WHERE user_id=$1', [c.owner.userId, stamp]);
        expect(await verifiedAt()).toBe(stamp);
      }
    }
    expect.soft(await preference(c.owner)).toEqual({ state: 'off' });
    expect.soft(await claim()).toEqual([]);
    // The old event's dedupe key and the first Monday's next_check must not mask a stale subscription.
    await clock(7, '08:00');
    expect(await enqueue()).toBe(0);
    expect(await claim()).toEqual([]);
    expect(await preference(c.owner, true)).toEqual({ state: 'on' });
    expect(await enqueue()).toBe(1);
    const fresh = await claim();
    expect(fresh).toMatchObject([{ recipient: c.email }]);
    expect(fresh[0]!.id).not.toBe(queued[0]!.id);
  },
);

it('never delivers an event queued under earlier consent when the owner opts back in before claim', async () => {
  const c = await ready();
  expect(await enqueue()).toBe(1);
  expect(await preference(c.owner, false)).toEqual({ state: 'off' });
  expect(await preference(c.owner, true)).toEqual({ state: 'on' });
  expect(await claim()).toEqual([]);
  expect(await sql('SELECT status FROM app.lifecycle_event_outbox WHERE company_id=$1 AND event=$2',
    [c.co.companyId, event])).toEqual([{ status: 'expired' }]);
  await clock(7, '08:00');
  expect(await enqueue()).toBe(1);
  expect(await claim()).toMatchObject([{ recipient: c.email }]);
});

it.each(['opt-out', 'unverified', 'new address', 'rollout off', 'test company', 'quiet'])(
  'rechecks eligibility at claim and before the next enqueue after %s',
  async reason => {
    const c = await ready();
    expect(await enqueue()).toBe(1);
    const { userId, companyId } = c.owner;
    switch (reason) {
      case 'opt-out':
        expect(await preference(c.owner, false)).toEqual({ state: 'off' });
        break;
      case 'unverified':
        await sql('UPDATE auth.credentials SET email_verified_at=NULL WHERE user_id=$1', [userId]);
        break;
      case 'new address':
        await sql('UPDATE auth.credentials SET email=$2, email_verified_at=now() WHERE user_id=$1',
          [userId, `other-${userId}@mosaid.test`]);
        break;
      case 'rollout off':
        await sql('UPDATE public.companies SET weekly_money_brief=false WHERE id=$1', [companyId]);
        break;
      case 'test company':
        await sql('INSERT INTO app.test_companies(company_id) VALUES ($1)', [companyId]);
        break;
      case 'quiet':
        await db.asUser(c.owner, q => q("SELECT app.set_payment_status_once($1,$2,'in','cleared',app.today())", [randomUUID(), c.id]));
        expect(await db.asUser(c.owner, q => q("SELECT app.money_weekly()->>'state' AS state"))).toEqual([{ state: 'quiet' }]);
        break;
    }
    expect(await claim()).toEqual([]);
    // A fresh week has a distinct dedupe key. A quiet company has a new due cheque then.
    await clock(7, '08:00');
    expect(await enqueue()).toBe(reason === 'quiet' ? 1 : 0);
  },
);

it('keeps the internal batch and subscriptions private and restores the mailer context', async () => {
  const c = await ready();
  await expect(mailer('SELECT * FROM app._lifecycle_claim_batch()')).rejects.toThrow(/permission denied/);
  await expect(db.asUser(c.owner, q => q('SELECT * FROM app.weekly_money_subscriptions'))).rejects.toThrow(/permission denied/);
  await db.asAdmin(async q => {
    await q('SET LOCAL ROLE app_mailer');
    await q("SELECT set_config('app.user_id',$1,true), set_config('app.company_id',$2,true), set_config('app.device_id',$3,true)",
      [randomUUID(), randomUUID(), randomUUID()]);
    const context = async () => q("SELECT current_setting('app.user_id') AS u, current_setting('app.company_id') AS c, current_setting('app.device_id') AS d");
    const before = await context();
    expect(await q(enqueueSql)).toEqual([{ n: 1 }]);
    expect(await context()).toEqual(before);
    expect(await q("SELECT event FROM app.lifecycle_claim(25,ARRAY['weekly_money_brief'])")).toEqual([{ event }]);
    expect(await context()).toEqual(before);
  });
});

it('revalidates same-week delivery retries after consent is withdrawn', async () => {
  const c = await ready();
  expect(await enqueue()).toBe(1);
  const [attempt] = await claim();
  await mailer("SELECT app.lifecycle_finish($1, false, 'http_503', true)", [attempt!.id]);
  await sql('UPDATE app.lifecycle_event_outbox SET next_attempt_at=now() WHERE id=$1', [attempt!.id]);
  await preference(c.owner, false);
  await clock(1, '08:00');
  expect(await claim()).toEqual([]);
  expect(await sql('SELECT status FROM app.lifecycle_event_outbox WHERE id=$1', [attempt!.id])).toEqual([{ status: 'expired' }]);
});

it('isolates one failed brief at enqueue and claim without losing healthy or unrelated messages', async () => {
  const broken = await ready();
  const good = await ready();
  await db.db.exec(`
    CREATE OR REPLACE FUNCTION app.money_weekly() RETURNS jsonb
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
      BEGIN
        IF current_setting('test.broken_company', true) = app.current_company_id()::text THEN
          RAISE EXCEPTION 'test outage';
        END IF;
        RETURN app._money_weekly(NULL, NULL, NULL);
      END $$;
  `);
  const failFor = (id: string) => sql("SELECT set_config('test.broken_company',$1,false)", [id]);
  await failFor(broken.co.companyId);
  expect(await enqueue()).toBe(1);
  await failFor('');
  expect(await enqueue()).toBe(0);
  await clock(0, '08:10');
  expect(await enqueue()).toBe(1);
  await failFor(broken.co.companyId);
  await sql("SELECT app._lifecycle_enqueue($1,$2,'pin_locked',$3,'{}')", [good.co.companyId, good.owner.userId, randomUUID()]);
  const claimed = await mailer<{ event: string; recipient: string }>(
    "SELECT event, recipient FROM app.lifecycle_claim(25, ARRAY['pin_locked','weekly_money_brief'])");
  expect(claimed.filter(x => x.event === event)).toEqual([{ event, recipient: good.email }]);
  expect(claimed.some(x => x.event === 'pin_locked' && x.recipient === good.email)).toBe(true);
  expect(await sql('SELECT status, last_error FROM app.lifecycle_event_outbox WHERE company_id=$1 AND event=$2',
    [broken.co.companyId, event])).toEqual([{ status: 'pending', last_error: 'weekly_check_failed' }]);
  await failFor('');
});
