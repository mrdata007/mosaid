// Admin demo requests + AI usage through HTTP (slice A6, 0208): T26 list, status change, replay, reason;
// T27 CSV export (admin only, attachment + no-store, the CLI's format with the formula-injection guard, the
// journal row holds the count only, lecture / exploitation refused and recorded); T28 AI usage answers carry no
// proposal id or user id; the Health page's count of new requests; the CSV core shared with the CLI.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { csvCell, toCsv, CSV_HEADER } from '../src/admin/core/csv.js';
import { exportFileName } from '../src/admin/demo-routes.js';
import * as cli from '../src/cli/demo-requests.js';
import type { DbPool } from '../src/db.js';
import { poolFor } from './helpers.js';
import { adminApp, call, login, newStaff, type AdminApp, type Staff } from './admin-helpers.js';

const REASON = 'premier appel fait ce matin';
const EXPORT_REASON = 'liste pour la campagne d’appels';

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let adm: Staff;
let expl: Staff;
let lect: Staff;
let admCookie = '';
let explCookie = '';
let lectCookie = '';
let co: SeededCompany;
const ids: Record<string, string> = {};
const PROPOSAL = randomUUID();

/** Invented prospects; two hold spreadsheet formulas in their fields. */
const PROSPECTS = [
  { first: 'Nadia', last: 'Essai', email: 'nadia@exemple.test', company: 'Essai Nadia SARL', ice: '000000000000101', role: null, heard: null },
  { first: '=HYPERLINK("http://x")', last: '+Plus', email: 'formule@exemple.test', company: '-Moins SARL', ice: '000000000000102', role: '@Gérant', heard: '\tsalon' },
  { first: 'Omar', last: 'Retour', email: 'omar@exemple.test', company: 'Retour Omar SARL', ice: '000000000000103', role: 'Gérant', heard: '\rradio' },
];

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  A = await adminApp(pool);
  adm = await newStaff(t, 'demo_adm', 'admin', { temporary: false });
  expl = await newStaff(t, 'demo_expl', 'exploitation', { temporary: false });
  lect = await newStaff(t, 'demo_lect', 'lecture', { temporary: false });
  admCookie = await login(A.app, t, adm);
  explCookie = await login(A.app, t, expl);
  lectCookie = await login(A.app, t, lect);
  let minutes = 30;
  for (const p of PROSPECTS) {
    const r = await t.db.query<{ id: string }>(
      `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice, job_role, heard_from, created_at)
       VALUES ($1, $2, $3, '11-50', $4, $5, $6, $7, now() - make_interval(mins => $8)) RETURNING id::text AS id`,
      [p.first, p.last, p.email, p.company, p.ice, p.role, p.heard, minutes--],
    );
    ids[p.ice] = r[0]!.id;
  }
  co = await seedCompany(t, 'IA Gamma SARL');
  // 0422 / 1481: active company with no budget row uses its plan's limit (Pro: 12 USD); pinned, the usage tests count on it
  await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'pro', plan_state = 'active' WHERE id = $1`, [co.companyId]));
  await t.asAdmin(async (q) => {
    await q('SET LOCAL session_replication_role = replica');
    for (const [task, model, cost, outcome] of [
      ['tender_read', 'claude-sonnet-5-5', 4_000_000, 'ok'],
      ['tender_go', 'claude-haiku-5-5', 1_000_000, 'echec'],
    ] as const) {
      await q(
        `INSERT INTO public.ai_usage (company_id, task, proposal_id, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id)
         VALUES ($1, $2, $3, $4, 1500, 300, $5, $6, $7)`,
        [co.companyId, task, PROPOSAL, model, cost, outcome, co.userIds.owner],
      );
    }
  });
});

afterAll(async () => {
  await A.app.close();
  await pool.end();
  await t.db.close();
});

const journal = (event: string) =>
  t.db.query<{ action: string; staff_id: string; target: string | null; reason: string; before: unknown; after: unknown }>(
    'SELECT action, staff_id::text AS staff_id, target, reason, before, after FROM staff.audit_log WHERE client_event_id = $1',
    [event],
  );
const refusals = (staffId: string) =>
  t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff.auth_events WHERE staff_id = $1 AND kind = 'refused'`, [staffId]).then((r) => r[0]!.n);
const setStatus = (cookie: string, id: string, b: Record<string, unknown>) => call(A.app, 'POST', `/admin/v1/demo-requests/${id}/status`, { cookie, body: b });
const exportCall = (cookie: string | undefined, b: Record<string, unknown>) => call(A.app, 'POST', '/admin/v1/demo-requests/export', { ...(cookie ? { cookie } : {}), body: b });

describe('T26: list and status', () => {
  it('lecture lists the requests newest first, with counts; filters by status; bad query -> 400', async () => {
    const r = await call(A.app, 'GET', '/admin/v1/demo-requests', { cookie: lectCookie });
    expect(r.status).toBe(200);
    const rows = r.body.rows as { firstName: string; status: string; ice: string }[];
    expect(rows.map((x) => x.ice)).toEqual(['000000000000103', '000000000000102', '000000000000101']);
    expect(rows.every((x) => x.status === 'new')).toBe(true);
    expect(r.body.total).toBe(3);
    expect(r.body.counts).toEqual({ new: 3, contacted: 0, converted: 0, rejected: 0 });
    for (const q of ['status=nouveau', 'page=0', 'since=hier', 'search=x']) {
      expect((await call(A.app, 'GET', `/admin/v1/demo-requests?${q}`, { cookie: lectCookie })).status, q).toBe(400);
    }
    expect((await call(A.app, 'GET', '/admin/v1/demo-requests')).body).toEqual({ code: 'no_session' });
  });

  it('exploitation changes a status: 200, journal row (status only), the list shows who and the note', async () => {
    const e = randomUUID();
    const id = ids['000000000000101']!;
    const r = await setStatus(explCookie, id, { clientEventId: e, reason: REASON, status: 'contacted' });
    expect(r.status, r.raw).toBe(200);
    expect(r.body.data).toMatchObject({ id, status: 'contacted' });
    expect(await journal(e)).toEqual([{ action: 'demo.set_status', staff_id: expl.id, target: id, reason: REASON, before: { status: 'new' }, after: { status: 'contacted' } }]);
    const l = await call(A.app, 'GET', '/admin/v1/demo-requests?status=contacted', { cookie: lectCookie });
    expect(l.body.rows).toEqual([
      expect.objectContaining({ id, status: 'contacted', statusByName: 'Staff demo_expl', statusNote: REASON, statusAt: expect.stringMatching(/^\d{4}-/) }),
    ]);
    expect((l.body.counts as { contacted: number }).contacted).toBe(1);
  });

  it('replay: the same answer, one journal row; same id + other body -> invalid_event', async () => {
    const e = randomUUID();
    const id = ids['000000000000103']!;
    const b = { clientEventId: e, reason: REASON, status: 'rejected' };
    const first = await setStatus(explCookie, id, b);
    const again = await setStatus(explCookie, id, b);
    expect(again.body).toEqual(first.body);
    expect(await journal(e)).toHaveLength(1);
    const other = await setStatus(explCookie, id, { ...b, status: 'contacted' });
    expect([other.status, other.body]).toEqual([400, { code: 'invalid_event' }]);
  });

  it('reason missing / short / too long, bad status, bad id -> refused; lecture -> forbidden_role, recorded', async () => {
    const id = ids['000000000000102']!;
    for (const reason of [undefined, 'court', 'x'.repeat(501)]) {
      const r = await setStatus(explCookie, id, { clientEventId: randomUUID(), status: 'contacted', ...(reason === undefined ? {} : { reason }) });
      expect([r.status, r.body], String(reason)).toEqual([400, { code: 'invalid_input' }]);
    }
    expect((await setStatus(explCookie, id, { clientEventId: randomUUID(), reason: REASON, status: 'perdu' })).status).toBe(400);
    expect((await setStatus(explCookie, id, { clientEventId: 'pas-un-uuid', reason: REASON, status: 'contacted' })).status).toBe(400);
    expect((await setStatus(explCookie, 'x', { clientEventId: randomUUID(), reason: REASON, status: 'contacted' })).status).toBe(404);
    expect((await setStatus(explCookie, randomUUID(), { clientEventId: randomUUID(), reason: REASON, status: 'contacted' })).body).toEqual({ code: 'not_found' });
    const before = await refusals(lect.id);
    const r = await setStatus(lectCookie, id, { clientEventId: randomUUID(), reason: REASON, status: 'contacted' });
    expect([r.status, r.body]).toEqual([403, { code: 'forbidden_role' }]);
    expect(await refusals(lect.id)).toBe(before + 1);
    const still = await t.db.query<{ status: string }>('SELECT status FROM public.demo_requests WHERE id = $1', [id]);
    expect(still[0]!.status).toBe('new');
  });
});

describe('T27: CSV export', () => {
  it('admin: text/csv attachment, no-store, the CLI format (BOM, ";", header), formulas neutralised; journal = count only', async () => {
    const e = randomUUID();
    const r = await exportCall(admCookie, { clientEventId: e, reason: EXPORT_REASON });
    expect(r.status, r.raw).toBe(200);
    expect(r.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename="demandes-demo-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.raw.startsWith(`﻿${CSV_HEADER.map(csvCell).join(';')}\r\n`)).toBe(true);
    const lines = r.raw.slice(1).split('\r\n').filter(Boolean);
    expect(lines).toHaveLength(1 + PROSPECTS.length);
    // the formula guard: = + - @ tab CR at the start of a cell get a leading quote
    expect(r.raw).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(r.raw).toContain(`"'+Plus"`);
    expect(r.raw).toContain(`"'-Moins SARL"`);
    expect(r.raw).toContain(`"'@Gérant"`);
    expect(r.raw).toContain(`"'\tsalon"`);
    expect(r.raw).toContain(`"'\rradio"`);
    // the same rows as the CLI would write
    expect(r.raw).toBe(toCsv(await cli.listDemoRequests(t.db, null)));
    const j = await journal(e);
    expect(j).toEqual([{ action: 'demo.export', staff_id: adm.id, target: null, reason: EXPORT_REASON, before: null, after: { count: PROSPECTS.length, since: null } }]);
    const stored = JSON.stringify(await t.db.query('SELECT a.*, e.result FROM staff.audit_log a LEFT JOIN staff.admin_events e ON e.client_event_id = a.client_event_id WHERE a.client_event_id = $1', [e]));
    for (const p of PROSPECTS) {
      expect(stored).not.toContain(p.email);
      expect(stored).not.toContain(p.ice);
    }
  });

  it('since: a later day exports the header only, and says count 0', async () => {
    const e = randomUUID();
    const r = await exportCall(admCookie, { clientEventId: e, reason: EXPORT_REASON, since: '2999-01-01' });
    expect(r.status).toBe(200);
    expect(r.raw.slice(1).split('\r\n').filter(Boolean)).toHaveLength(1);
    expect((await journal(e))[0]!.after).toEqual({ count: 0, since: '2999-01-01' });
  });

  it('lecture and exploitation: 403 forbidden_role, recorded, no file, no journal row', async () => {
    for (const [s, cookie] of [[lect, lectCookie], [expl, explCookie]] as const) {
      const before = await refusals(s.id);
      const e = randomUUID();
      const r = await exportCall(cookie, { clientEventId: e, reason: EXPORT_REASON });
      expect([r.status, r.body], s.email).toEqual([403, { code: 'forbidden_role' }]);
      expect(String(r.headers['content-type'])).toMatch(/^application\/json/);
      expect(r.raw).not.toContain('exemple.test');
      expect(await refusals(s.id)).toBe(before + 1);
      expect(await journal(e)).toHaveLength(0);
    }
    expect((await exportCall(undefined, { clientEventId: randomUUID(), reason: EXPORT_REASON })).body).toEqual({ code: 'no_session' });
  });

  it('reason refused, bad since -> 400, no journal row', async () => {
    for (const b of [{ reason: 'court' }, {}, { reason: EXPORT_REASON, since: '20/11/2026' }, { reason: EXPORT_REASON, extra: 1 }]) {
      const e = randomUUID();
      const r = await exportCall(admCookie, { clientEventId: e, ...b });
      expect([r.status, r.body], JSON.stringify(b)).toEqual([400, { code: 'invalid_input' }]);
      expect(await journal(e)).toHaveLength(0);
    }
  });

  it('the file name is the Casablanca day', () => {
    expect(exportFileName(new Date('2024-06-20T23:30:00Z'))).toBe('demandes-demo-2024-06-21.csv');
  });
});

describe('T28: AI usage — numbers only', () => {
  it('GET /ai/usage: per company with % used; no proposal id, no user id', async () => {
    const r = await call(A.app, 'GET', '/admin/v1/ai/usage', { cookie: lectCookie });
    expect(r.status, r.raw).toBe(200);
    expect(r.body.month).toMatch(/^\d{4}-\d{2}$/);
    expect(r.body.rows).toEqual([
      {
        companyId: co.companyId, companyName: 'IA Gamma SARL', calls: 2, okCalls: 1, failedCalls: 1, inputTokens: 3000, outputTokens: 600,
        cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: 5_000_000, limitMicroUsd: 12_000_000, pctUsed: 41.7,
      },
    ]);
    expect(r.raw).not.toContain(PROPOSAL);
    expect(r.raw).not.toContain(co.userIds.owner);
    expect(r.raw).not.toMatch(/proposal|userId|user_id/i);
  });

  it('GET /ai/usage/:companyId: per task + model and per day; no proposal id, no user id', async () => {
    const r = await call(A.app, 'GET', `/admin/v1/ai/usage/${co.companyId}`, { cookie: lectCookie });
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ companyId: co.companyId, companyName: 'IA Gamma SARL', limitMicroUsd: 12_000_000, costMicroUsd: 5_000_000 });
    expect(r.body.byTaskModel).toEqual([
      { task: 'tender_read', model: 'claude-sonnet-5-5', calls: 1, okCalls: 1, failedCalls: 0, inputTokens: 1500, outputTokens: 300, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: 4_000_000 },
      { task: 'tender_go', model: 'claude-haiku-5-5', calls: 1, okCalls: 0, failedCalls: 1, inputTokens: 1500, outputTokens: 300, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: 1_000_000 },
    ]);
    expect((r.body.byDay as unknown[]).length).toBe(2);
    expect(r.raw).not.toContain(PROPOSAL);
    expect(r.raw).not.toContain(co.userIds.owner);
    expect(r.raw).not.toMatch(/proposal|userId|user_id/i);
  });

  it('another month, bad month, unknown company, no session', async () => {
    const r = await call(A.app, 'GET', '/admin/v1/ai/usage?month=2025-01', { cookie: lectCookie });
    expect(r.body).toEqual({ month: '2025-01', rows: [] });
    for (const m of ['2025-13', 'janvier', '2025-1']) expect((await call(A.app, 'GET', `/admin/v1/ai/usage?month=${m}`, { cookie: lectCookie })).status, m).toBe(400);
    expect((await call(A.app, 'GET', `/admin/v1/ai/usage/${randomUUID()}`, { cookie: lectCookie })).body).toEqual({ code: 'not_found' });
    expect((await call(A.app, 'GET', '/admin/v1/ai/usage/pas-un-id', { cookie: lectCookie })).status).toBe(404);
    expect((await call(A.app, 'GET', '/admin/v1/ai/usage')).body).toEqual({ code: 'no_session' });
  });
});

describe('health: demo requests still new', () => {
  it('GET /health carries the count of new requests', async () => {
    const n = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.demo_requests WHERE status = 'new'`);
    const h = await call(A.app, 'GET', '/admin/v1/health', { cookie: lectCookie });
    expect(h.status).toBe(200);
    expect(h.body.demoRequestsNew).toBe(n[0]!.n);
  });
});

describe('CSV core (moved from the CLI, behaviour unchanged)', () => {
  it('the CLI re-exports the same functions', () => {
    expect(cli.toCsv).toBe(toCsv);
    expect(cli.csvCell).toBe(csvCell);
    expect(cli.CSV_HEADER).toBe(CSV_HEADER);
  });

  it('every dangerous first character is neutralised; others are not; quotes doubled; empty for null', () => {
    for (const c of ['=', '+', '-', '@', '\t', '\r']) expect(csvCell(`${c}1`)).toBe(`"'${c}1"`);
    expect(csvCell('a=1')).toBe('"a=1"');
    expect(csvCell('O"Neil')).toBe('"O""Neil"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(new Date('2026-11-20T10:00:00Z'))).toBe('"2026-11-20T10:00:00.000Z"');
  });
});
