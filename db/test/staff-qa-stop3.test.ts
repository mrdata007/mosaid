// QA STOP 3 (independent review): prospects' personal data, CSV export source, AI numbers.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
const hex = (n: number) => randomBytes(n).toString('hex');
const fakeHash = () => `scrypt$1024$8$1$${hex(32)}`;
const tokenHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const mail = (n: string) => `${n.replace(/_/g, '-')}@mosaid.test`;
const REASON = 'rappel fait, client intéressé';
const asRole = <T>(role: string, fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q(`SET LOCAL ROLE ${role}`);
    return fn(q);
  });
const asStaff = <T>(fn: (q: Db['query']) => Promise<T>) => asRole('app_staff', fn);
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return String((e as Error).message);
  }
};
async function staffWith(name: string, role: 'lecture' | 'exploitation' | 'admin'): Promise<string> {
  const r = await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', [mail(name), `Nom ${name}`, role, fakeHash(), hex(16)]);
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [r[0]!.id]);
  const th = tokenHash();
  await asStaff(async (q) => {
    await q('SELECT state FROM staff.begin_login($1, $2)', [mail(name), '10.0.0.9']);
    return q('SELECT * FROM staff.finish_login($1, true, $2, $3)', [mail(name), th, '10.0.0.9']);
  });
  return th;
}
let ice = 200_000_000_000_000;
async function prospect(first: string): Promise<string> {
  ice++;
  const r = await t.db.query<{ id: string }>(
    `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice) VALUES ($1,'Q',$2,'1-10',$3,$4) RETURNING id::text AS id`,
    [first, `${first.toLowerCase()}${ice}@exemple.test`, `Soc ${first}`, String(ice)],
  );
  return r[0]!.id;
}

let admin: string, lect: string, expl: string;
let co: SeededCompany;
const PROPOSAL = randomUUID();

beforeAll(async () => {
  t = await createTestDb();
  admin = await staffWith('qa3_admin', 'admin');
  lect = await staffWith('qa3_lect', 'lecture');
  expl = await staffWith('qa3_expl', 'exploitation');
  co = await seedCompany(t, 'QA3 SARL');
  await t.asAdmin(async (q) => {
    await q('SET LOCAL session_replication_role = replica');
    await q(
      `INSERT INTO public.ai_usage (company_id, task, proposal_id, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id)
       VALUES ($1, 'tender_read', $2, 'm1', 10, 5, 100, 'ok', $3)`,
      [co.companyId, PROPOSAL, co.userIds.owner],
    );
  });
});
afterAll(async () => {
  await t.db.close();
});

describe('QA3 wall around demo_requests', () => {
  it('app_staff / app_user / app_auth have no table privilege on demo_requests', async () => {
    await prospect('Wall');
    for (const role of ['app_staff', 'app_user', 'app_auth']) {
      expect(await codeOf(asRole(role, (q) => q('SELECT * FROM public.demo_requests'))), role).toMatch(/permission denied|does not exist/);
      expect(await codeOf(asRole(role, (q) => q(`UPDATE public.demo_requests SET status = 'rejected'`))), role).toMatch(/permission denied/);
      expect(await codeOf(asRole(role, (q) => q('DELETE FROM public.demo_requests'))), role).toMatch(/permission denied/);
    }
  });
  it('app.admin_list_demo_requests is callable by no app role', async () => {
    for (const role of ['app_staff', 'app_user', 'app_auth']) {
      expect(await codeOf(asRole(role, (q) => q('SELECT * FROM app.admin_list_demo_requests(NULL)'))), role).toMatch(/permission denied/);
    }
  });
  it('the table is still forced RLS with one policy', async () => {
    const r = await t.db.query<{ f: boolean; n: number }>(
      `SELECT c.relforcerowsecurity AS f, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS n FROM pg_class c WHERE c.oid = 'public.demo_requests'::regclass`,
    );
    expect(r[0]).toEqual({ f: true, n: 1 });
  });
  it('company_id is only allowed on a converted row (constraint)', async () => {
    const id = await prospect('Chk');
    expect(await codeOf(t.db.query('UPDATE public.demo_requests SET company_id = $2 WHERE id = $1', [id, co.companyId]))).toMatch(/demo_requests_company_converted/);
  });
});

describe('QA3 status', () => {
  it('a row linked to a company cannot leave converted; an unlinked converted row can (documented)', async () => {
    const linked = await prospect('Linked');
    await t.db.query(`UPDATE public.demo_requests SET status='converted', company_id=$2 WHERE id=$1`, [linked, co.companyId]);
    const call = (id: string, st: string) => asStaff((q) => q('SELECT staff.demo_set_status_once($1,$2,$3,$4,$5)', [expl, randomUUID(), id, st, REASON]));
    for (const st of ['new', 'contacted', 'rejected']) expect(await codeOf(call(linked, st)), st).toBe('invalid_input');
    expect(await codeOf(call(linked, 'converted'))).toBe('ok');
    const loose = await prospect('Loose');
    expect(await codeOf(call(loose, 'converted'))).toBe('ok');
    expect(await codeOf(call(loose, 'new'))).toBe('ok');
  });
  it('lecture cannot change status; odd input -> invalid_input; unknown token -> no_session', async () => {
    const id = await prospect('Role');
    expect(await codeOf(asStaff((q) => q('SELECT staff.demo_set_status_once($1,$2,$3,$4,$5)', [lect, randomUUID(), id, 'contacted', REASON])))).toBe('forbidden_role');
    for (const st of [null, "new' OR '1'='1", 'NEW', ' new']) {
      expect(await codeOf(asStaff((q) => q('SELECT staff.demo_set_status_once($1,$2,$3,$4,$5)', [expl, randomUUID(), id, st, REASON]))), String(st)).toBe('invalid_input');
    }
    expect(await codeOf(asStaff((q) => q('SELECT staff.demo_set_status_once($1,$2,$3,$4,$5)', [tokenHash(), randomUUID(), id, 'new', REASON])))).toBe('no_session');
  });
  it('list: status injection / page bounds / odd since', async () => {
    const l = (s: string | null, since: string | null, p: number | null) => asStaff((q) => q('SELECT * FROM staff.demo_list($1,$2,$3,$4)', [lect, s, since, p]));
    expect(await codeOf(l("x' OR 1=1 --", null, 1))).toBe('invalid_input');
    expect(await codeOf(l(null, null, 0))).toBe('invalid_input');
    expect(await codeOf(l(null, null, 10001))).toBe('invalid_input');
    expect(await codeOf(l(null, null, null))).toBe('ok');
    expect(await codeOf(l(null, '0001-01-01', 1))).toBe('ok');
    expect(await codeOf(l(null, '9999-12-31', 1))).toBe('ok');
  });
  it('list columns: no status_by uuid, only a display name', async () => {
    const cols = await asStaff((q) => q<Record<string, unknown>>('SELECT * FROM staff.demo_list($1,NULL,NULL,1)', [lect]));
    expect(Object.keys(cols[0]!)).not.toContain('status_by');
  });
});

describe('QA3 export', () => {
  const exp = (th: string, ev: string, since: string | null, reason = REASON) =>
    asStaff((q) => q<Record<string, unknown>>('SELECT * FROM staff.demo_export_once($1,$2,$3,$4)', [th, ev, since, reason]));
  it('lecture / exploitation / bad token: refused, zero rows, no journal', async () => {
    for (const [th, code] of [[lect, 'forbidden_role'], [expl, 'forbidden_role'], [tokenHash(), 'no_session']] as const) {
      const ev = randomUUID();
      expect(await codeOf(exp(th, ev, null)), th.slice(0, 4)).toBe(code);
      expect((await t.db.query('SELECT 1 FROM staff.audit_log WHERE client_event_id=$1', [ev])).length).toBe(0);
    }
  });
  it('replay by another admin -> invalid_event; other reason / since -> invalid_event; true replay ok, one journal row', async () => {
    const other = await staffWith('qa3_admin2', 'admin');
    const ev = randomUUID();
    await exp(admin, ev, null);
    expect(await codeOf(exp(other, ev, null))).toBe('invalid_event');
    expect(await codeOf(exp(admin, ev, null, 'une autre raison valable'))).toBe('invalid_event');
    expect(await codeOf(exp(admin, ev, '2026-01-01'))).toBe('invalid_event');
    expect(await codeOf(exp(admin, ev, null))).toBe('ok');
    expect((await t.db.query('SELECT 1 FROM staff.audit_log WHERE client_event_id=$1', [ev])).length).toBe(1);
  });
  it('bad event / bad since', async () => {
    expect(await codeOf(exp(admin, null as unknown as string, null))).toBe('invalid_event');
    expect(await codeOf(exp(admin, randomUUID(), '2026-02-31'))).toMatch(/out of range|invalid/);
  });
  it('journal, events and auth_events hold no prospect data after exports', async () => {
    await prospect('Zorglub');
    const rows = await exp(admin, randomUUID(), null);
    expect(rows.some((r) => r.first_name === 'Zorglub')).toBe(true);
    const dump = JSON.stringify([
      await t.db.query('SELECT * FROM staff.audit_log'),
      await t.db.query('SELECT * FROM staff.admin_events'),
      await t.db.query('SELECT * FROM staff.auth_events'),
    ]);
    expect(dump).not.toMatch(/Zorglub|exemple\.test|2000000000000\d\d/);
  });
});

describe('QA3 AI numbers', () => {
  const by = (m: string | null) => asStaff((q) => q<Record<string, unknown>>('SELECT * FROM staff.ai_usage_by_company($1,$2)', [lect, m]));
  it('month parsing: anything but YYYY-MM (2xxx) is invalid_input, newline / unicode digits included', async () => {
    for (const m of ['2026-1', '2026-13', '2026-00', '2026-11\n', '\n2026-11', ' 2026-11', '2026-11 ', '２０２６-１１', '2026-11-01', '1999-12', '', 'abc', "2026-11'; DROP TABLE x;--"]) {
      expect(await codeOf(by(m)), JSON.stringify(m)).toBe('invalid_input');
    }
    for (const m of [null, '2026-02', '2999-12', '2000-01']) expect(await codeOf(by(m)), String(m)).toBe('ok');
  });
  it('answers never carry proposal id or user id', async () => {
    const month = (await t.db.query<{ m: string }>(`SELECT to_char(now() AT TIME ZONE 'Africa/Casablanca','YYYY-MM') AS m`))[0]!.m;
    const a = await by(month);
    expect(a.length).toBeGreaterThan(0);
    const one = await asStaff((q) => q<{ r: unknown }>('SELECT staff.ai_usage_company($1,$2,$3) AS r', [lect, co.companyId, month]));
    const s = JSON.stringify([a, one]);
    expect(s).not.toContain(PROPOSAL);
    expect(s).not.toContain(co.userIds.owner);
    expect(s).not.toMatch(/proposal|user_?id/i);
    expect(await codeOf(asStaff((q) => q('SELECT staff.ai_usage_company($1,$2,$3)', [lect, randomUUID(), month])))).toBe('not_found');
  });
});
