// Admin reads (slice A4, 0206): T17 canary over EVERY GET route of the admin server (walked from its
// route table, so a new route is covered without editing this file), T18 phone masked + reveal,
// T19 status through HTTP, T24 health flags yes / no only, the server-flags report of the customer
// API, and the QA STOP 1 leftover: a deadlock answers a retryable 503 busy, never a 500.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEED_DISPLAY_NAMES, seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbConn, DbPool } from '../src/db.js';
import { adminRouteTable } from '../src/admin/server.js';
import { mapStaffError, staffTx } from '../src/admin/tx.js';
import { reportServerFlags, reportServerFlagsSafely, serverFlagsOf } from '../src/server-flags.js';
import { lastMigrationName, poolFor } from './helpers.js';
import { adminApp, call, login, newStaff, type AdminApp, type Staff } from './admin-helpers.js';

const CANARY = 'CANARY-7Q';

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let adm: Staff;
let lect: Staff;
let admCookie = '';
let lectCookie = '';
let co: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  A = await adminApp(pool);
  adm = await newStaff(t, 'reads_adm', 'admin', { temporary: false });
  lect = await newStaff(t, 'reads_lect', 'lecture', { temporary: false });
  admCookie = await login(A.app, t, adm);
  lectCookie = await login(A.app, t, lect);

  // A company holding the marker in a customer, an invoice, an employee, a document and an inbox
  // note (raw rows: foreign keys and triggers off for the seed only).
  co = await seedCompany(t, 'Atelier Canari');
  await t.db.query(`INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, '+212612345612')`, [co.userIds.owner]);
  await t.asAdmin(async (q) => {
    await q('SET LOCAL session_replication_role = replica');
    const cust = await q<{ id: string }>(
      `INSERT INTO public.customers (company_id, name, photo_path, phone, address, created_by) VALUES ($1, $2, 'p.jpg', $2, $2, $3) RETURNING id::text AS id`,
      [co.companyId, `Client ${CANARY}`, co.userIds.owner],
    );
    await q(
      `INSERT INTO public.invoices (company_id, kind, customer_id, prices_include_vat, payment_terms_text, created_by)
       VALUES ($1, 'invoice', $2, true, $3, $4)`,
      [co.companyId, cust[0]!.id, `Paiement ${CANARY}`, co.userIds.owner],
    );
    await q(`INSERT INTO public.employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, $2, 'f.jpg', 1)`, [
      co.companyId,
      `Employé ${CANARY}`,
    ]);
    await q(`INSERT INTO public.drive_documents (company_id, folder_id, name, owner_id) VALUES ($1, gen_random_uuid(), $2, $3)`, [
      co.companyId,
      `${CANARY}.pdf`,
      co.userIds.owner,
    ]);
    await q(
      `INSERT INTO public.inbox_items (company_id, sender_user_id, note, status, client_event_id) VALUES ($1, $2, $3, 'failed', gen_random_uuid())`,
      [co.companyId, co.userIds.owner, `Note ${CANARY}`],
    );
  });
  // the marker really is in the database
  const n = await t.db.query<{ n: number }>(
    `SELECT ((SELECT count(*) FROM public.customers WHERE name LIKE $1) + (SELECT count(*) FROM public.invoices WHERE payment_terms_text LIKE $1)
           + (SELECT count(*) FROM public.employees WHERE display_name LIKE $1) + (SELECT count(*) FROM public.drive_documents WHERE name LIKE $1)
           + (SELECT count(*) FROM public.inbox_items WHERE note LIKE $1))::int AS n`,
    [`%${CANARY}%`],
  );
  expect(n[0]!.n).toBe(5);
});

afterAll(async () => {
  await A.app.close();
  await pool.end();
  await t.db.close();
});

/** Sample values for path parameters; a new route with another parameter fails here until added. */
const sampleParam = (name: string): string => {
  if (name === 'id' || name === 'companyId') return co.companyId;
  throw new Error(`no sample value for :${name}`);
};
// 1360: the review of a demo request takes a demo request id (made in the test below)
let demoId = '';
const REVIEW = '/admin/v1/demo-requests/:id/review';
// 1609: the WhatsApp inbox takes a conversation id or a message id (made in the test below)
let wa = { c: '', m: '' };
const WA = '/admin/v1/whatsapp/';
const fill = (url: string) => (url === REVIEW ? url.replace(':id', demoId) : url.startsWith(WA) ? url.replace(':id', url.includes('/messages/') ? wa.m : wa.c) : url.replace(/:([A-Za-z]+)/g, (_m, p: string) => sampleParam(p)));

const ADMIN_ONLY_GETS = new Set(['/admin/v1/payment-account', REVIEW]);
/** Refused to role lecture: the admin-only reads, and the WhatsApp inbox (admin and exploitation). */
const refusedToLecture = (route: string) => ADMIN_ONLY_GETS.has(route) || route.startsWith(WA);

describe('T17: canary — no GET answer carries business data', () => {
  it('every GET route of the admin server answers without the marker (admin and lecture sessions, with queries)', async () => {
    const gets = [...new Set(adminRouteTable(A.app).filter((r) => r.method === 'GET').map((r) => r.url))].sort();
    // the walk sees the routes of this slice (and is not empty)
    for (const u of ['/admin/v1/companies', '/admin/v1/companies/:id', '/admin/v1/health', '/admin/v1/session', '/admin/v1/audit', '/admin/v1/staff',
                     // A6 (0208)
                     '/admin/v1/demo-requests', '/admin/v1/ai/usage', '/admin/v1/ai/usage/:companyId',
                     // A8 (0209)
                     '/admin/v1/owners-not-activated',
                     // 1351
                     '/admin/v1/payment-account',
                     // 1609
                     `${WA}unread`, `${WA}conversations`, `${WA}conversations/:id`, `${WA}messages/:id/file`]) {
      expect(gets).toContain(u);
    }
    demoId = (
      await t.db.query<{ id: string }>(
        `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice)
         VALUES ('Prospect', 'Revue', 'prospect.revue@exemple.test', '1-10', 'Prospect Revue SARL', '001360000000777') RETURNING id::text AS id`,
      )
    )[0]!.id;
    // a conversation of the owner of the marked company, with a file
    wa = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      const m = (
        await q<{ c: string; m: string }>(
          `SELECT conversation_id::text AS c, message_id::text AS m
             FROM auth.wa_inbox_receive('wamid.canari', '+212612345612', NULL, 'Contact Exemple', 'document', NULL, now(), 'media-canari', 'essai.pdf', false)`,
        )
      )[0]!;
      const pdf = Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1');
      await q('SELECT auth.wa_media_store($1, $2, $3, $4)', [m.m, 'application/pdf', createHash('sha256').update(pdf).digest('hex'), pdf]);
      return m;
    });
    let checked = 0;
    for (const route of gets) {
      const base = fill(route);
      for (const url of [base, `${base}?search=Canari`, `${base}?search=${CANARY}`]) {
        for (const cookie of [admCookie, lectCookie]) {
          const r = await call(A.app, 'GET', url, { cookie });
          // a query a route does not take is refused (400); everything else answers
          // (1351: the platform payment account is for admins only: a lecture session gets 403; 1360: the demo review too; 1609: the WhatsApp inbox)
          if (url === base) expect(r.status, `${url}`).toBe(refusedToLecture(route) && cookie === lectCookie ? 403 : 200);
          expect(r.raw.includes(CANARY), `${url} -> ${r.raw.slice(0, 200)}`).toBe(false);
          checked++;
        }
      }
    }
    expect(checked).toBe(gets.length * 6);
  });

  it('the company really is in the answers (the canary test is not passing on empty pages)', async () => {
    const list = await call(A.app, 'GET', '/admin/v1/companies?search=Canari', { cookie: lectCookie });
    expect((list.body.rows as { id: string }[]).map((r) => r.id)).toEqual([co.companyId]);
    const one = await call(A.app, 'GET', `/admin/v1/companies/${co.companyId}`, { cookie: lectCookie });
    expect(one.status).toBe(200);
    expect(one.body.name).toBe('Atelier Canari');
    const h = await call(A.app, 'GET', '/admin/v1/health', { cookie: lectCookie });
    expect((h.body.inbox as { failed: number }).failed).toBeGreaterThanOrEqual(1);
  });

  it('the reveal answer carries no marker either', async () => {
    const r = await call(A.app, 'POST', `/admin/v1/companies/${co.companyId}/reveal-phone`, {
      cookie: admCookie,
      body: { clientEventId: randomUUID(), reason: 'contrôle canari du test', userId: co.userIds.owner },
    });
    expect(r.status).toBe(200);
    expect(r.raw.includes(CANARY)).toBe(false);
  });
});

describe('T18: phone masked; reveal = admin + reason (D1-bis: no step-up), journal, replay', () => {
  const body = (event: string, reason = 'rappel du gérant avant la fiche') => ({ clientEventId: event, reason, userId: co.userIds.owner });
  const reveal = (cookie: string, b: object) => call(A.app, 'POST', `/admin/v1/companies/${co.companyId}/reveal-phone`, { cookie, body: b });

  it('company page: masked phone only', async () => {
    const r = await call(A.app, 'GET', `/admin/v1/companies/${co.companyId}`, { cookie: lectCookie });
    expect(r.body.people).toContainEqual({ userId: co.userIds.owner, kind: 'owner', name: SEED_DISPLAY_NAMES.owner, phoneMasked: '+2126••••••12' });
    expect(r.raw).not.toContain('612345612');
  });

  it('no session -> 401; lecture -> 403 forbidden_role; short or missing reason -> 400', async () => {
    expect((await reveal('', body(randomUUID()))).body).toEqual({ code: 'no_session' });
    const l = await reveal(lectCookie, body(randomUUID()));
    expect([l.status, l.body.code]).toEqual([403, 'forbidden_role']);
    const nr = await reveal(admCookie, { clientEventId: randomUUID(), userId: co.userIds.owner });
    expect([nr.status, nr.body.code]).toEqual([400, 'invalid_input']);
    const s = await reveal(admCookie, body(randomUUID(), 'court'));
    expect([s.status, s.body.code]).toEqual([400, 'invalid_input']);
    const bad = await call(A.app, 'POST', '/admin/v1/companies/not-a-uuid/reveal-phone', { cookie: admCookie, body: body(randomUUID()) });
    expect(bad.status).toBe(404);
  });

  it('admin + reason: the phone; one journal row (no phone in it); replay: same answer, still one row', async () => {
    const event = randomUUID();
    const r = await reveal(admCookie, body(event));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ companyId: co.companyId, userId: co.userIds.owner, phone: '+212612345612' });
    const audit = await call(A.app, 'GET', `/admin/v1/audit?companyId=${co.companyId}&action=company.reveal_phone`, { cookie: lectCookie });
    const mine = (audit.body.rows as { clientEventId: string; reason: string; staffEmail: string }[]).filter((x) => x.clientEventId === event);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ reason: 'rappel du gérant avant la fiche', staffEmail: 'reads-adm@mosaid.test' });
    expect(audit.raw).not.toContain('612345612');
    const again = await reveal(admCookie, body(event));
    expect(again.body).toEqual(r.body);
    const n = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM staff.audit_log WHERE client_event_id = $1', [event]);
    expect(n[0]!.n).toBe(1);
  });
});

describe('T19 over HTTP: status and filters', () => {
  it('status values and filter; a bad status or an unknown query key -> 400', async () => {
    await t.db.query(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 1 WHERE id = $1`, [co.companyId]);
    const r = await call(A.app, 'GET', '/admin/v1/companies?status=read_only&search=Canari', { cookie: lectCookie });
    expect((r.body.rows as { id: string; status: string; access: string }[]).map((x) => [x.id, x.status, x.access])).toEqual([[co.companyId, 'read_only', 'read_only']]);
    await t.db.query(`UPDATE public.companies SET plan_state = 'locked' WHERE id = $1`, [co.companyId]);
    const l = await call(A.app, 'GET', '/admin/v1/companies?status=locked&search=Canari', { cookie: lectCookie });
    expect((l.body.rows as { status: string; access: string }[])[0]).toMatchObject({ status: 'locked', access: 'blocked' });
    expect((await call(A.app, 'GET', '/admin/v1/companies?status=suspended', { cookie: lectCookie })).status).toBe(400);
    expect((await call(A.app, 'GET', '/admin/v1/companies?sql=1', { cookie: lectCookie })).status).toBe(400);
    expect((await call(A.app, 'GET', `/admin/v1/companies/${randomUUID()}`, { cookie: lectCookie })).body).toEqual({ code: 'not_found' });
    expect((await call(A.app, 'GET', '/admin/v1/companies')).body).toEqual({ code: 'no_session' });
    expect((await call(A.app, 'GET', '/admin/v1/health')).body).toEqual({ code: 'no_session' });
  });
});

describe('T24: health shows yes / no flags only, never a value', () => {
  const SECRETS = ['https://sms.example.invalid/SECRET-URL-XYZ', 'sk-ant-SECRET-KEY-ABC', 'token-SECRET-EMAIL-123'];

  it('the customer API reports what it holds; health answers yes / no, none of the values', async () => {
    const flags = serverFlagsOf({
      recovery: { sms: { url: SECRETS[0], token: SECRETS[2] }, email: null },
      aiClient: { apiKey: SECRETS[1] },
      inboxReader: 'fake',
    });
    expect(flags).toEqual({ sms: true, email: false, aiClient: true, inboxReader: 'fake' });
    await reportServerFlags(pool, flags);
    const h = await call(A.app, 'GET', '/admin/v1/health', { cookie: lectCookie });
    expect(h.status).toBe(200);
    expect(h.body.flags).toEqual({ sms: 'yes', email: 'no', aiClient: 'yes', inboxReader: 'yes' });
    for (const s of SECRETS) expect(h.raw).not.toContain(s);
    for (const v of Object.values(h.body.flags as Record<string, string>)) expect(['yes', 'no']).toContain(v);
    expect(h.body.lastMigration).toBe(lastMigrationName());
    expect((h.body.jobs as { job: string }[]).map((j) => j.job)).toEqual(['backup', 'backup_check', 'purge_drive', 'purge_demo_requests', 'import_notices', 'health_beat', 'notice_reader', 'finance_agent']);
  });

  it('a failed report never throws and logs its kind only', async () => {
    const warnings: string[] = [];
    const broken: DbPool = {
      connect: () => Promise.reject(Object.assign(new Error(`connect ECONNREFUSED ${SECRETS[0]}`), { code: 'ECONNREFUSED' })),
      end: async () => {},
    };
    expect(await reportServerFlagsSafely(broken, serverFlagsOf({ aiClient: null }), (m) => warnings.push(m))).toBe(false);
    expect(warnings).toEqual(['server_flags_not_reported: error']);
  });
});

describe('QA STOP 1 leftover: deadlock (40P01) -> retried once, then 503 busy', () => {
  /** A pool whose queries matching `match` fail with `code` the first `times` times. */
  function failingPool(inner: DbPool, match: string, code: string, times: number): DbPool & { hits: number } {
    const p = {
      hits: 0,
      async connect(): Promise<DbConn> {
        const c = await inner.connect();
        return {
          query: async <T>(sql: string, params?: unknown[]): Promise<T[]> => {
            if (sql.includes(match) && p.hits < times) {
              p.hits++;
              throw Object.assign(new Error('deadlock detected'), { code });
            }
            return c.query<T>(sql, params);
          },
          release: (d?: boolean) => c.release(d),
        };
      },
      end: () => inner.end(),
    };
    return p;
  }

  it('one deadlock: staffTx runs the transaction again and succeeds', async () => {
    const fp = failingPool(pool, 'SELECT 41', '40P01', 1);
    const rows = await staffTx(fp, (c) => c.query<{ v: number }>('SELECT 41 AS v'));
    expect(rows[0]!.v).toBe(41);
    expect(fp.hits).toBe(1);
  });

  it('two deadlocks: the route answers 503 { code: busy }, not 500; serialization failure maps the same', async () => {
    const fp = failingPool(pool, 'staff.health', '40P01', 2);
    const B = await adminApp(fp);
    try {
      const c = await login(B.app, t, lect);
      const r = await call(B.app, 'GET', '/admin/v1/health', { cookie: c });
      expect([r.status, r.body]).toEqual([503, { code: 'busy' }]);
      expect(fp.hits).toBe(2);
    } finally {
      await B.app.close();
    }
    expect(mapStaffError(Object.assign(new Error('x'), { code: '40001' }))).toEqual({ status: 503, code: 'busy' });
    // other errors are not retried
    const other = failingPool(pool, 'SELECT 42', '23505', 5);
    await expect(staffTx(other, (c) => c.query('SELECT 42'))).rejects.toThrow();
    expect(other.hits).toBe(1);
  });
});
