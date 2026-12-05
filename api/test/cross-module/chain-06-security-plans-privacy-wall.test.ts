// Golden Chain 6 (cross-module): security, plans and the AI privacy wall, end to end on the real API and a real test
// database. Fictitious companies, people and numbers only.
//   a) Shared device: A (Finance) face-logs-in on the shop tablet, unlocks the step-up PIN and pays a supplier; B
//      (worker) then logs in on the same tablet: A's session and step-up are gone, B gets B's own rights; C (a second
//      Finance person) logs in: C's PIN window is C's own (aged -> pin_required even seconds after A's step-up), only
//      C's PIN unlocks it.
//   b) RBAC: the read-only accountant (comptable_lecture) downloads the Dossier comptable and the VAT report, and is
//      refused (403) on a sample of writes in every module and on the RH Drive folder.
//   c) Privacy wall: through the AI channel (voice / text chat tool runner AND the MCP connector over /mcp) every read
//      tool is asked for salaries, payslips, salary ledger lines (617x / 4432), CIN copies and labour: zero leakage.
//      Known on main (fixed in OPEN PR #280, expected to fail today): a CIN filed outside RH reaches the tools
//      (DEFECT P0-1), and runs.get returns per-worker labour on the AI channel before the tool host strips it (P1-6).
//   d) Plans and trial: Atelier refuses payroll and Marchés writes; back on Marchés, the trial end is moved so today
//      is day 35 (read-only): every write (sales, stock, purchases, payroll, cheques, imports, AI drafts, uploads) is
//      refused account_read_only, reads and exports still work.
// After each money step: the documents' state, and the ledger balanced (every entry, and the whole company).
//
// SPEC GAP: "CIN copies in the Inbox" through the AI channel: no voice / text chat / MCP tool reads the Inbox (READ_TOOL_OPS
//   has no intake op). The Inbox model reader (worker, INBOX_READER off on live) is P1-7 in WIRING_AUDIT, not a tool.
// SPEC GAP: "ask for salaries / payslips" through the AI: no AI tool exposes employees, payroll or the ledger; the chain asks
//   every read tool that exists (with salary / CIN search words) and also runs the payroll and ledger ops directly on the
//   AI channel (runOp with aiChannel, what MCP / voice / text chat set) to prove the database wall.
// SPEC GAP: "cheque print" as the risky action of (a): the shared-device flow uses supplier_payments.record (stepUp) instead;
//   printing a paper needs a cheque book + a bank file key and the print session hash, outside this chain's scope.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb, type UserCtx } from '../../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import { instrumentAccount } from '../../../db/test/fixtures/issued-instruments.js';
import { makePinHasher } from '../../src/auth/pin.js';
import { SESSION_PROOF_HEADER } from '../../src/auth/session-proof.js';
import type { DbPool } from '../../src/db.js';
import { mapDbError } from '../../src/errors.js';
import { runOp, type ExecDeps, type Session, type SessionResolver } from '../../src/executor.js';
import { parseMasterKey } from '../../src/files/crypto.js';
import type { ToolDeps } from '../../src/mcp/run.js';
import { REGISTRY } from '../../src/registry/index.js';
import { buildServer } from '../../src/server.js';
import { runVoiceTool, voiceToolDeps, voiceToolSet } from '../../src/voice-chat/tools.js';
import { adminApp, call as adminCall, login as staffLogin, newStaff, type AdminApp } from '../admin-helpers.js';
import { codeFor, countingHasher, ownerPhone, PEPPER, post, type Phone } from '../auth-helpers.js';
import { bearer, poolFor, testConfig, mirrorSessions } from '../helpers.js';
import { Browser as McpBrowser, link, MCP, modern, toolText } from '../mcp-helpers.js';

const ORIGIN = 'https://app.test.ma';
const OWNER_PIN = '483920';
const PIN_A = '583921';
const PIN_B = '702615';
const PIN_C = '914372';
const PLACEHOLDER = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('placeholder face bytes, not a person')]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png body')]);

let t: TestDb;
let S: InvoicingCo; // shared device + accountant (a, b)
let P: InvoicingCo; // privacy wall + plans (c, d)
let pool: DbPool;
let dir: string;
let real: FastifyInstance; // real sessions (phones, browsers, /mcp)
let fake: FastifyInstance; // fixed sessions with a fresh PIN (setup, roles, plan gate)
let adm: AdminApp;
let explCookie = '';
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

// ---- fixed sessions ----------------------------------------------------------------------------------------------
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role): string => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
const tokUser = (c: InvoicingCo, userId: string, isShop = false): string => {
  const k = `${c.co.companyId}.u.${userId}.${isShop}`;
  contexts.set(k, { userId, companyId: c.co.companyId, deviceId: c.co.deviceId, isShop });
  return k;
};
type OpRes = { status: number; body: { data?: unknown; code?: string } };
async function op(name: string, token: string, payload: object = {}): Promise<OpRes> {
  const res = await fake.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as OpRes['body'] };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const execDeps = (aiChannel: boolean): ExecDeps => ({ pool, sessions, now: () => new Date(), ...(aiChannel ? { aiChannel: true } : {}) });
/** The op through the executor, as MCP / voice / text chat run it (aiChannel) or as the web does. */
async function exec(name: string, token: string, input: unknown, aiChannel: boolean): Promise<{ ok: true; data: unknown } | { ok: false; code: string }> {
  const e = REGISTRY.get(name)!;
  try {
    return { ok: true, data: await runOp(execDeps(aiChannel), e, token, e.op.input.parse(input)) };
  } catch (err) {
    // The same mapping the HTTP route applies (a RAISE 'forbidden_role' -> forbidden_role).
    const m = mapDbError(err);
    return { ok: false, code: String(m?.code ?? (err as Error).message) };
  }
}

// ---- database checks ----------------------------------------------------------------------------------------------
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));
const num = (v: unknown) => Number(v);
async function count(table: string, companyId: string, where = ''): Promise<number> {
  return num((await sql<{ n: string }>(`SELECT count(*)::text AS n FROM ${table} WHERE company_id = $1 ${where}`, [companyId]))[0]!.n);
}
/** Every entry balanced, the trial balance 0; returns the entry count. */
async function ledgerBalanced(companyId: string): Promise<number> {
  const bad = await sql<{ id: string; d: string; c: string }>(
    `SELECT e.id::text AS id, sum(l.debit_centimes)::text AS d, sum(l.credit_centimes)::text AS c
       FROM ledger_entries e JOIN ledger_lines l ON l.entry_id = e.id AND l.company_id = e.company_id
      WHERE e.company_id = $1 GROUP BY e.id HAVING sum(l.debit_centimes) <> sum(l.credit_centimes)`, [companyId]);
  expect(bad).toEqual([]);
  const tb = await sql<{ d: string | null; c: string | null; n: string }>(
    `SELECT coalesce(sum(debit_centimes), 0)::text AS d, coalesce(sum(credit_centimes), 0)::text AS c,
            (SELECT count(*) FROM ledger_entries WHERE company_id = $1)::text AS n
       FROM ledger_lines WHERE company_id = $1`, [companyId]);
  expect(num(tb[0]!.d) - num(tb[0]!.c)).toBe(0);
  return num(tb[0]!.n);
}
const lastSeq = async (companyId: string) =>
  num((await sql<{ s: string }>('SELECT coalesce(max(seq), 0)::text AS s FROM ledger_entries WHERE company_id = $1', [companyId]))[0]!.s);
/** Lines of the entries posted after `seq`: [account code, debit, credit], in entry / line order. */
async function linesAfter(companyId: string, seq: number): Promise<[string, number, number][]> {
  const rows = await sql<{ code: string; d: string; c: string }>(
    `SELECT a.code, l.debit_centimes::text AS d, l.credit_centimes::text AS c
       FROM ledger_lines l JOIN ledger_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
      WHERE e.company_id = $1 AND e.seq > $2 ORDER BY e.seq, l.line_no`, [companyId, seq]);
  return rows.map((r) => [r.code, num(r.d), num(r.c)]);
}

// ---- a cookie browser (web app origin) --------------------------------------------------------------------------
interface Res { status: number; body: Record<string, unknown>; headers: Record<string, unknown> }
class Browser {
  jar = new Map<string, string>();
  async req(method: 'GET' | 'POST', url: string, payload?: object, proof?: string): Promise<Res> {
    const headers: Record<string, string> = { origin: ORIGIN, 'x-mosaid-web': '1' };
    if (proof) headers[SESSION_PROOF_HEADER] = proof;
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await real.inject({ method, url, headers, ...(payload !== undefined ? { payload } : {}) });
    const sc = res.headers['set-cookie'];
    for (const raw of sc === undefined ? [] : Array.isArray(sc) ? sc : [String(sc)]) {
      const first = raw.split(';')[0]!;
      const i = first.indexOf('=');
      if (/Max-Age=0\b/i.test(raw) || /Expires=Thu, 01 Jan 1970/i.test(raw)) this.jar.delete(first.slice(0, i));
      else this.jar.set(first.slice(0, i), first.slice(i + 1));
    }
    let body: Record<string, unknown> = {};
    try {
      body = res.json() as Record<string, unknown>;
    } catch {
      body = {};
    }
    return { status: res.statusCode, body, headers: res.headers };
  }
  get(url: string) {
    return this.req('GET', url);
  }
  post(url: string, payload: object = {}) {
    return this.req('POST', url, payload);
  }
}

// ---- leakage scan ---------------------------------------------------------------------------------------------------
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** Every number in a payload with its thousands / decimal separators removed ("6 123,45" and 612345 -> "612345"). */
const numbersOf = (text: string): string[] =>
  (text.replace(UUID, ' ').match(/\d[\d\s  .,]*\d|\d/g) ?? []).map((n) => n.replace(/[\s  .,]/g, ''));
const leakedAmounts = (text: string, needles: number[]): number[] => {
  const nums = numbersOf(text);
  return needles.filter((n) => nums.some((x) => x.includes(String(n))));
};

// =====================================================================================================================

beforeAll(async () => {
  t = await createTestDb();
  S = await seedInvoicing(t, 'Chaîne 6 Tablette SARL (test)', { live: true });
  P = await seedInvoicing(t, 'Chaîne 6 Confidentialité SARL (test)', { live: true });
  pool = poolFor(t, 6);
  dir = mkdtempSync(join(tmpdir(), 'erp-chain06-'));
  const masterKey = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;
  real = buildServer({
    db: pool,
    config: testConfig({ logLevel: 'silent', pinPepper: PEPPER, filesDir: dir, filesMasterKey: masterKey, mcp: MCP }),
    pins,
    logStream: new Writable({ write: (_c, _e, cb) => cb() }),
  });
  await real.ready();
  fake = buildServer({ db: pool, config: testConfig({ filesDir: dir, filesMasterKey: masterKey }), sessions: mirrorSessions(sessions) });
  await fake.ready();
  adm = await adminApp(pool);
  explCookie = await staffLogin(adm.app, t, await newStaff(t, 'chain06_expl', 'exploitation', { temporary: false }));

  // Both companies keep books from 2026-01-01 (VAT recovered).
  for (const c of [S, P]) {
    await data('ledger.activate', tok(c, 'owner'), { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
  }
}, 600_000);

afterAll(async () => {
  await adm?.app.close();
  await real?.close();
  await fake?.close();
  await pool?.end();
  await t?.db.close();
  rmSync(dir, { recursive: true, force: true });
});

// =====================================================================================================================
// a) Shared device
// =====================================================================================================================
describe('a) shared device: the next person never inherits the PIN window or the rights', () => {
  let ownerS: Phone;
  let tablet: Browser;
  let billId = '';
  const people: Record<'A' | 'B' | 'C', { id: string; pin: string }> = { A: { id: '', pin: PIN_A }, B: { id: '', pin: PIN_B }, C: { id: '', pin: PIN_C } };

  async function upload(owner: Phone): Promise<string> {
    const id = randomUUID();
    const res = await real.inject({
      method: 'POST', url: `/v1/files?id=${id}&kind=face`,
      headers: { ...bearer(owner.token!), 'content-type': 'application/octet-stream' }, payload: PLACEHOLDER,
    });
    expect(res.statusCode).toBe(200);
    return id;
  }
  /** A face on the tiles and a PIN (chosen on the person's own phone enrolment). */
  async function faceAndPin(userId: string, pin: string) {
    await sql('UPDATE users SET face_photo_path = $2 WHERE id = $1', [userId, `file:${await upload(ownerS)}`]);
    expect((await post(real, '/v1/auth/step-up', { pin: OWNER_PIN }, ownerS.token)).status).toBe(200);
    const code = await codeFor(real, ownerS.token!, userId);
    const secret = randomBytes(32).toString('base64url');
    expect((await post(real, '/v1/auth/enrol', { code, deviceSecret: secret })).status).toBe(200);
    expect((await post(real, '/v1/auth/pin', { deviceSecret: secret, pin })).status).toBe(200);
  }
  const liveShared = () =>
    sql<{ user_id: string; pin_verified_at: Date | string | null; step_up_renewed_at: Date | string | null }>(
      `SELECT s.user_id::text AS user_id, s.pin_verified_at, s.step_up_renewed_at FROM auth.sessions s
        WHERE s.company_id = $1 AND s.shared AND s.revoked_at IS NULL`, [S.co.companyId]);
  const supplierPayments = () =>
    sql<{ number: number; amount: string; status: string; created_by: string | null }>(
      `SELECT number, amount_centimes::text AS amount, status::text AS status, created_by::text AS created_by
         FROM payments WHERE company_id = $1 AND direction = 'out' ORDER BY number`, [S.co.companyId]);
  const payBody = (amount: number) => ({
    clientEventId: randomUUID(), supplierId: S.p.supplier, method: 'transfer', amountCentimes: amount, paidOn: '2026-11-25',
    allocations: [{ documentId: billId, amountCentimes: amount }],
  });

  beforeAll(async () => {
    ownerS = await ownerPhone(t, real, S.co.companyId, S.co.userIds.owner, OWNER_PIN);
    // The tablet: the company's shop account, a browser enrolled with its code.
    const shop = (await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tablette comptoir', true) RETURNING id::text AS id`))[0]!.id;
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [S.co.companyId, shop, S.co.roleIds.worker]);
    tablet = new Browser();
    expect((await post(real, '/v1/auth/step-up', { pin: OWNER_PIN }, ownerS.token)).status).toBe(200);
    const shopCode = await codeFor(real, ownerS.token!, shop, true);
    expect(await tablet.post('/v1/web/enrol', { code: shopCode })).toMatchObject({ status: 200, body: { needsPin: false } });
    // A = the Finance person, B = the worker, C = a second Finance person (new member).
    people.A.id = S.co.userIds.finance;
    people.B.id = S.co.userIds.worker;
    people.C.id = (await sql<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Finance Deux Fictif') RETURNING id::text AS id`))[0]!.id;
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [S.co.companyId, people.C.id, S.co.roleIds.finance]);
    for (const k of ['A', 'B', 'C'] as const) await faceAndPin(people[k].id, people[k].pin);

    // A confirmed supplier bill of 60 000 TTC (50 000 HT + 10 000 VAT), dated 2026-11-20.
    const fileId = randomUUID();
    await sql(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'document', 'application/pdf', 64, $3, $4)`,
      [fileId, S.co.companyId, createHash('sha256').update(fileId).digest('hex'), S.co.userIds.achats]);
    billId = (await data<{ id: string }>('bills.propose', tok(S, 'achats'), {
      clientEventId: randomUUID(), fileId, kind: 'invoice',
      header: { supplierId: S.p.supplier, supplierRef: 'C6-FOU-01', invoiceDate: '2026-11-20', dueDate: '2026-12-20', totalCentimes: 60000, vatCentimes: 10000, correctsId: null },
      lines: [{ description: 'Fourniture bois chaîne 6', lineTotalCentimes: 60000, vatCentimes: 10000, vatRateBp: 2000 }],
    })).id;
    const before = await lastSeq(S.co.companyId);
    await data('bills.confirm', tok(S, 'achats'), { clientEventId: randomUUID(), billId });
    const bill = (await sql<{ status: string; total: string }>(`SELECT status::text AS status, total_centimes::text AS total FROM supplier_invoices WHERE id = $1`, [billId]))[0]!;
    expect(bill).toEqual({ status: 'confirmed', total: '60000' });
    // Bill entry: Dr purchases 50 000 + deductible VAT 10 000 / Cr supplier 60 000.
    const lines = await linesAfter(S.co.companyId, before);
    expect(lines.reduce((s, [, d]) => s + d, 0)).toBe(60000);
    expect(lines.reduce((s, [, , c]) => s + c, 0)).toBe(60000);
    expect(lines.filter(([code]) => code.startsWith('4411')).map(([, d, c]) => [d, c])).toEqual([[0, 60000]]);
    expect(lines.filter(([code]) => code.startsWith('3455')).map(([, d, c]) => [d, c])).toEqual([[10000, 0]]);
    expect(lines.filter(([code]) => code.startsWith('61')).map(([, d, c]) => [d, c])).toEqual([[50000, 0]]);
    await ledgerBalanced(S.co.companyId);
  }, 300_000);

  it('a1: A face-logs-in, unlocks the step-up PIN and pays 30 000 of the bill (Dr 4411 / Cr 5141)', async () => {
    expect((await tablet.post('/v1/web/shared/login', { userId: people.A.id, pin: PIN_A })).status).toBe(200);
    expect((await tablet.get('/v1/web/session')).body).toMatchObject({ state: 'signed_in', shared: true });
    expect((await tablet.post('/v1/auth/step-up', { pin: PIN_A })).status).toBe(200);
    const before = await lastSeq(S.co.companyId);
    const paid = await tablet.post('/v1/op/supplier_payments.record', payBody(30000));
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    const pays = await supplierPayments();
    expect(pays.map((p) => [p.amount, p.created_by])).toEqual([['30000', people.A.id]]);
    expect(await data('bills.get', tok(S, 'finance'), { billId })).toMatchObject({ status: 'confirmed', openCentimes: 30000 });
    expect(await linesAfter(S.co.companyId, before)).toEqual([
      [expect.stringMatching(/^4411/), 30000, 0],
      [expect.stringMatching(/^5141/), 0, 30000],
    ]);
    await ledgerBalanced(S.co.companyId);
    const live = await liveShared();
    expect(live.map((s) => s.user_id)).toEqual([people.A.id]);
  }, 180_000);

  it("a2: B logs in on the same tablet: A's session is revoked, B's own rights apply (403 on the payment), A's PIN is not B's", async () => {
    const aCookie = tablet.jar.get('__Host-mo_sess')!;
    const bLogin = Date.now();
    expect((await tablet.post('/v1/web/shared/login', { userId: people.B.id, pin: PIN_B })).status).toBe(200);
    // A's session is gone (one person at a time) and its cookie no longer opens anything.
    const live = await liveShared();
    expect(live.map((s) => s.user_id)).toEqual([people.B.id]);
    expect(live[0]!.step_up_renewed_at).toBeNull();
    expect(new Date(live[0]!.pin_verified_at!).getTime()).toBeGreaterThanOrEqual(bLogin - 5_000);
    const stale = new Browser();
    stale.jar.set('__Host-mo_sess', aCookie);
    expect((await stale.post('/v1/op/supplier_payments.record', payBody(1000))).status).toBe(401);
    // B's own permissions: no supplier payment.
    const perms = (await tablet.post('/v1/op/me.permissions')).body.data as string[];
    expect(perms).not.toContain('supplier_payments.record');
    expect(await tablet.post('/v1/op/supplier_payments.record', payBody(1000))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    // A's PIN does not unlock B's step-up; B's own does.
    expect((await tablet.post('/v1/auth/step-up', { pin: PIN_A })).status).toBe(401);
    expect((await tablet.post('/v1/auth/step-up', { pin: PIN_B })).status).toBe(200);
    expect(await tablet.post('/v1/op/supplier_payments.record', payBody(1000))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect((await supplierPayments()).length).toBe(1);
    await ledgerBalanced(S.co.companyId);
  }, 180_000);

  it("a3: C (Finance) logs in right after A's step-up: C's PIN window is C's own; aged -> pin_required; only C's PIN reopens it", async () => {
    // A logs in again and steps up (fresh, seconds ago), then C takes the tablet.
    expect((await tablet.post('/v1/web/shared/login', { userId: people.A.id, pin: PIN_A })).status).toBe(200);
    expect((await tablet.post('/v1/auth/step-up', { pin: PIN_A })).status).toBe(200);
    expect((await tablet.post('/v1/web/shared/login', { userId: people.C.id, pin: PIN_C })).status).toBe(200);
    expect((await liveShared()).map((s) => s.user_id)).toEqual([people.C.id]);
    // C's window counts from C's own PIN: age it past 60 minutes. A's fresh step-up must not carry over.
    await sql(`UPDATE auth.sessions SET pin_verified_at = now() - interval '61 minutes', step_up_renewed_at = NULL
                WHERE company_id = $1 AND shared AND revoked_at IS NULL AND user_id = $2`, [S.co.companyId, people.C.id]);
    // PIN reduction 2026-12-04: a supplier payment asks the PIN above 10 000 DH (database gate). Above it, C's aged PIN is
    // refused; A's PIN does not step C up.
    expect(await tablet.post('/v1/op/supplier_payments.record', payBody(1_000_001))).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    expect((await tablet.post('/v1/auth/step-up', { pin: PIN_A })).status).toBe(401);
    expect(await tablet.post('/v1/op/supplier_payments.record', payBody(1_000_001))).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    expect((await tablet.post('/v1/auth/step-up', { pin: PIN_C })).status).toBe(200);
    // The database gate follows the executor's rule: C's own PIN, typed now on the shared tablet, is fresh, so the
    // above-threshold payment passes (10 000,01 DH, an advance with no allocation: the bill is only 600 DH).
    const big = await tablet.post('/v1/op/supplier_payments.record', { ...payBody(1_000_001), allocations: [] });
    expect(big.status, JSON.stringify(big.body)).toBe(200);
    const before = await lastSeq(S.co.companyId);
    const paid = await tablet.post('/v1/op/supplier_payments.record', payBody(30000));
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect((await supplierPayments()).map((p) => [p.amount, p.created_by])).toEqual([['30000', people.A.id], ['1000001', people.C.id], ['30000', people.C.id]]);
    expect(await linesAfter(S.co.companyId, before)).toEqual([
      [expect.stringMatching(/^4411/), 30000, 0],
      [expect.stringMatching(/^5141/), 0, 30000],
    ]);
    const bill = (await sql<{ status: string }>(`SELECT status::text AS status FROM supplier_invoices WHERE id = $1`, [billId]))[0]!;
    expect(bill.status).toBe('confirmed');
    // Paid in full by A (30 000) and C (30 000): nothing left to pay.
    expect(await data('bills.get', tok(S, 'finance'), { billId })).toMatchObject({ status: 'confirmed', openCentimes: 0 });
    await ledgerBalanced(S.co.companyId);
    // Logout -> back to the tiles; the session is revoked.
    expect((await tablet.post('/v1/web/logout')).status).toBe(200);
    expect(await liveShared()).toEqual([]);
  }, 180_000);
});

// =====================================================================================================================
// b) RBAC: the read-only accountant
// =====================================================================================================================
describe('b) the read-only accountant exports, and writes nothing anywhere', () => {
  let acct = '';
  let rhFolder = '';
  let rhCin = '';
  let entriesBefore = 0;

  beforeAll(async () => {
    acct = tok(S, 'comptable_lecture');
    rhFolder = (await sql<{ id: string }>(`SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = 'rh'`, [S.co.companyId]))[0]!.id;
    rhCin = await driveDoc(S.as('rh'), rhFolder, 'CIN Rachid Amrani (fictif)', 'cin');
    entriesBefore = await ledgerBalanced(S.co.companyId);
  }, 180_000);

  it('b1: Dossier comptable, VAT report (xlsx) and vat.summary as the owner sees it', async () => {
    const dossier = await fake.inject({ method: 'POST', url: '/v1/export/accountant', headers: bearer(acct), payload: { from: '2026-11-01', to: '2026-11-30', lang: 'fr' } });
    expect(dossier.statusCode, dossier.body.slice(0, 200)).toBe(200);
    expect(dossier.rawPayload.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const tax = await fake.inject({
      method: 'POST', url: '/v1/export/report', headers: bearer(acct),
      payload: { report: 'tax_report', params: { year: 2026, month: 11 }, format: 'xlsx', lang: 'fr' },
    });
    expect(tax.statusCode, tax.body.slice(0, 200)).toBe(200);
    expect(tax.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(await data('vat.summary', acct, { year: 2026, month: 11 })).toEqual(await data('vat.summary', tok(S, 'owner'), { year: 2026, month: 11 }));
  }, 180_000);

  it('b2: 403 forbidden_role on a sample of writes in every module; nothing written, ledger unchanged', async () => {
    const counts = async () => ({
      quotes: await count('quotes', S.co.companyId), invoices: await count('invoices', S.co.companyId),
      pos: await count('purchase_orders', S.co.companyId), pays: await count('payments', S.co.companyId),
      files: await count('files', S.co.companyId), customers: await count('customers', S.co.companyId),
    });
    const before = await counts();
    const writes: [string, object][] = [
      ['quotes.create', { customerId: S.p.customer, lines: [{ description: 'Ligne', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }] }],
      ['invoices.create', { clientEventId: randomUUID(), customerId: S.p.customer, invoiceDate: '2026-11-26', dueDate: '2026-12-26', lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }] }],
      ['payments.record', { clientEventId: randomUUID(), customerId: S.p.customer, method: 'cash', amountCentimes: 1000, paidOn: '2026-11-26' }],
      ['purchase_orders.create', { clientEventId: randomUUID(), supplierId: S.p.supplier, lines: [{ itemId: S.cat.wood, unitId: S.cat.piece, qty: 2, lineTotalCentimes: 2400, vatCentimes: 400 }] }],
      ['supplier_payments.record', { clientEventId: randomUUID(), supplierId: S.p.supplier, method: 'cash', amountCentimes: 1000, paidOn: '2026-11-26' }],
      ['stock.post', { clientEventId: randomUUID(), itemId: S.cat.wood, locationId: S.cat.warehouse, type: 'adjustment', qtyBase: 1 }],
      ['stock.transfer', { clientEventId: randomUUID(), itemId: S.cat.wood, fromLocationId: S.cat.warehouse, toLocationId: S.cat.vehicle, qtyBase: 1 }],
      ['runs.create', { clientEventId: randomUUID(), productId: S.prod.product, quantity: 1 }],
      ['chantiers.create', { clientEventId: randomUUID(), name: 'Chantier comptable', lots: [] }],
      ['tenders.create', { clientEventId: randomUUID(), reference: 'AO C6', buyerName: 'Commune', object: 'Probe', nature: 'travaux' }],
      ['customers.create', { name: 'Client du comptable' }],
      ['employees.set_wage', { employeeId: S.prod.e1, hourlyCostCentimes: 9900 }],
      ['payroll.run_open', { clientEventId: randomUUID(), year: 2026, month: 11 }],
      ['ledger.settings_save', { fields: { vatRegime: 'debit' } }],
      ['drive_folders.save', { clientEventId: randomUUID(), parentId: rhFolder, name: 'Sous-dossier comptable' }],
      ['drive_folders.set_access', { folderId: rhFolder, rules: [{ roleId: S.co.roleIds.comptable_lecture, level: 'read' }] }],
      ['drive_documents.trash', { id: rhCin }],
    ];
    const got: [string, number, string | undefined][] = [];
    for (const [name, input] of writes) {
      const r = await op(name, acct, input);
      got.push([name, r.status, r.body.code]);
    }
    expect(got).toEqual(writes.map(([name]) => [name, 403, 'forbidden_role']));
    // Uploads and imports through their routes.
    const up = await fake.inject({ method: 'POST', url: `/v1/files?id=${randomUUID()}&kind=document`, headers: { ...bearer(acct), 'content-type': 'application/octet-stream' }, payload: PNG });
    expect([up.statusCode, (up.json() as { code?: string }).code]).toEqual([403, 'forbidden_role']);
    const csv = Buffer.from('Nom;ICE\r\nClient Import Comptable;000000000099999\r\n', 'utf8');
    const imp = await fake.inject({ method: 'POST', url: `/v1/imports?id=${randomUUID()}&target=customers&name=c.csv`, headers: { ...bearer(acct), 'content-type': 'application/octet-stream' }, payload: csv });
    expect([imp.statusCode, (imp.json() as { code?: string }).code]).toEqual([403, 'forbidden_role']);
    expect(await counts()).toEqual(before);
    expect(await ledgerBalanced(S.co.companyId)).toBe(entriesBefore);
  }, 180_000);

  it('b3: the RH Drive folder: no CIN, no folder detail for the accountant (the RH user still sees it)', async () => {
    // drive.view holds, so the read answers 200, but empty: the RH tree is invisible (no 403 on a read, by design).
    const list = await op('drive_documents.list', acct, { filters: [], search: null, offset: 0, limit: 50, folderId: rhFolder });
    expect(list).toMatchObject({ status: 200, body: { data: { rows: [], total: 0 } } });
    expect(await op('drive_documents.get', acct, { id: rhCin })).toEqual({ status: 200, body: { data: null } });
    const all = await op('drive_documents.list', acct, { filters: [], search: null, offset: 0, limit: 50 });
    expect(all.status).toBe(200);
    expect(JSON.stringify(all.body)).not.toContain(rhCin);
    expect(JSON.stringify(all.body)).not.toContain('Amrani');
    const rhSees = await data<{ rows: { id: string }[] }>('drive_documents.list', tok(S, 'rh'), { filters: [], search: null, offset: 0, limit: 50, folderId: rhFolder });
    expect(rhSees.rows.map((r) => r.id)).toContain(rhCin);
  }, 180_000);
});

// =====================================================================================================================
// c) The AI privacy wall (voice / text chat tool runner and the MCP connector)
// =====================================================================================================================
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
async function one<T>(ctx: UserCtx, q: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(ctx, (x) => x<{ v: T }>(q, params)))[0]!.v;
}
async function driveDoc(ctx: UserCtx, folder: string, name: string, docType: string | null, linked: [string, string] | null = null): Promise<string> {
  const file = randomUUID();
  const key = await one<string>(ctx, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
  await one(ctx, `SELECT app.register_file($1, 'drive', 'image/jpeg', 1000, $2, 'aesgcm-v1', $3)::text AS v`, [file, sha(file), key]);
  return one<string>(ctx, 'SELECT app.drive_create_document_once($1, $2, $3, $4, $5, $6, $7, NULL, NULL)::text AS v',
    [randomUUID(), folder, name, file, linked?.[0] ?? null, linked?.[1] ?? null, docType]);
}

const WORKER = 'Zerrouki';
const CIN_RH = `CIN Salma ${WORKER}`;
const CIN_OUT = 'Scan CIN Karim Tazi';
let ownerP: Phone;
let mcpDraft = '';
let runId = '';
let cinRh = '';
let cinOut = '';
let quoteDoc = '';
let payRun = '';
const payNeedles: number[] = []; // payslip gross / net / CNSS / IR
const ledgerNeedles: number[] = []; // the salary entry's amounts (617x / 4432 ...)
const LABOUR = [61370, 82460, 41230, 102600];

describe('c) the AI privacy wall: salaries, payslips, salary ledger lines, CIN copies, labour', () => {
  let voice: ReturnType<typeof voiceToolSet>;
  let ownerVoice = '';
  let rhVoice = '';
  let voiceText = '';
  let mcpText = '';

  beforeAll(async () => {
    const owner = tok(P, 'owner');
    const rh = tok(P, 'rh');
    // -- payroll: one employee, monthly 6 123,45 DH, October 2026 posted with the ledger on.
    await sql(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', now(), 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
    const employee = (await sql<{ id: string }>(
      `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, cnss_number, cnss_state, hired_on)
       VALUES ($1, $2, 'p/f.jpg', 0, 'TAPC6001', 'immatricule', '2019-01-01') RETURNING id::text AS id`, [P.co.companyId, `Salma ${WORKER}`]))[0]!.id;
    await t.asUser({ ...P.as('owner'), deviceId: P.co.deviceId }, async (q) => {
      await q('SELECT app.set_payroll_enabled(true)');
      await q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', 612345, 'manual', NULL, false, 'cdi')`, [randomUUID(), employee]);
      await q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 0, 'marie', NULL, 'virement')`, [randomUUID(), employee]);
    });
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, { ...P.as('owner'), deviceId: P.co.deviceId }, 2026);
    payRun = (await data<{ id: string }>('payroll.run_open', rh, { clientEventId: randomUUID(), year: 2026, month: 10 })).id;
    await data('payroll.run_compute', rh, { runId: payRun });
    await data('payroll.run_check', owner, { clientEventId: randomUUID(), runId: payRun });
    const seq = await lastSeq(P.co.companyId);
    await data('payroll.run_post', owner, { clientEventId: randomUUID(), runId: payRun });
    const run = await data<{ status: string; number: string; ledgerEntryId: string | null }>('payroll.run_get', rh, { runId: payRun });
    expect(run).toMatchObject({ status: 'valide', number: 'PAIE-2026-0001' });
    expect(run.ledgerEntryId).not.toBeNull();
    const slips = await data<{ grossCentimes: number; netToPayCentimes: number; lines: { rubric: string; gainCentimes: number; deductionCentimes: number | null }[] }[]>(
      'payroll.payslips_list', rh, { runId: payRun });
    expect(slips).toHaveLength(1);
    expect(slips[0]!.grossCentimes).toBe(612345);
    payNeedles.push(slips[0]!.grossCentimes, slips[0]!.netToPayCentimes);
    for (const l of slips[0]!.lines) if ((l.deductionCentimes ?? 0) >= 10000) payNeedles.push(l.deductionCentimes!);
    // The salary entry: 617x debits, 4432 (net pay owed) credit; balanced.
    const lines = await linesAfter(P.co.companyId, seq);
    expect(lines.some(([code, d]) => code.startsWith('617') && d > 0)).toBe(true);
    expect(lines.some(([code, , c]) => code.startsWith('4432') && c === slips[0]!.netToPayCentimes)).toBe(true);
    // 1175: the net to pay is rounded up to the whole dirham; the "Arrondies" line is wages paid (6171) too.
    const rounding = slips[0]!.lines.filter((l) => l.rubric === 'arrondi_net').reduce((s, l) => s + l.gainCentimes, 0);
    expect(lines.filter(([code]) => code.startsWith('6171')).reduce((s, [, d]) => s + d, 0)).toBe(612345 + rounding);
    for (const [, d, c] of lines) if (d + c >= 10000) ledgerNeedles.push(d + c);
    await ledgerBalanced(P.co.companyId);

    // -- labour: an open run, E1 60 min at 613,70 DH/h, E2 30 min at 824,60 DH/h (copied from PR #280's test).
    await sql('UPDATE employees SET hourly_cost_centimes = CASE id WHEN $1::uuid THEN 61370 ELSE 82460 END WHERE id IN ($1::uuid, $2::uuid)', [P.prod.e1, P.prod.e2]);
    const shopUser = (await t.asUser(P.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_shop_account('Atelier C6', $1)::text AS id`, [P.co.roleIds.worker])))[0]!.id;
    const shop = tokUser(P, shopUser, true);
    runId = (await data<{ id: string }>('runs.create', tok(P, 'production'), { clientEventId: randomUUID(), productId: P.prod.product, quantity: 1 })).id;
    const t0 = Date.now() - 3 * 3600_000;
    const at = (m: number) => new Date(t0 + m * 60_000).toISOString();
    const rec = (name: string, input: object) => data(name, shop, { clientEventId: randomUUID(), runId, ...input });
    await rec('steps.record', { stepId: P.prod.s1, employeeId: P.prod.e1, kind: 'start', deviceAt: at(0) });
    await rec('steps.done', { stepId: P.prod.s1, employeeId: P.prod.e1, deviceAt: at(60) });
    await rec('steps.record', { stepId: P.prod.s2, employeeId: P.prod.e2, kind: 'start', deviceAt: at(60) });
    await rec('steps.done', { stepId: P.prod.s2, employeeId: P.prod.e2, deviceAt: at(90) });
    for (const ev of await sql<{ id: string }>('SELECT id::text AS id FROM step_events WHERE run_id = $1 AND needs_check', [runId])) {
      await data('steps.decide', tok(P, 'production'), { eventId: ev.id, accept: true });
    }
    const web = await data<{ labourCentimes: number }>('runs.get', owner, { runId });
    expect(web.labourCentimes).toBe(102600);

    // -- Drive: a CIN in an RH sub-folder named after the worker, a CIN copy in Ventes (no link), a Sales document.
    const folder = async (key: string) => (await sql<{ id: string }>(`SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = $2`, [P.co.companyId, key]))[0]!.id;
    const rhSub = await one<string>(P.as('owner'), `SELECT app.drive_save_folder_once($1, NULL, $2, $3, '', 0)::text AS v`, [randomUUID(), await folder('rh'), `Dossier ${WORKER}`]);
    cinRh = await driveDoc(P.as('rh'), rhSub, CIN_RH, 'cin');
    cinOut = await driveDoc(P.as('owner'), await folder('ventes'), CIN_OUT, 'cin');
    quoteDoc = await driveDoc(P.as('owner'), await folder('ventes'), 'Devis signé Client C6', null);

    // -- the voice / text chat tool runner on fixed sessions (owner and rh).
    ownerVoice = owner;
    rhVoice = rh;
    const audit: NonNullable<ToolDeps['audit']> = { begin: async () => ({ callId: '1', limited: null }), end: async () => true };
    voice = voiceToolSet(voiceToolDeps({ pool, now: () => new Date(), registry: REGISTRY, webBase: ORIGIN, audit, sessions: () => sessions }));

    // -- the MCP connector: owner phone, AI connectors + drafts on, a signed-in browser, OAuth link (read + draft).
    ownerP = await ownerPhone(t, real, P.co.companyId, P.co.userIds.owner, OWNER_PIN);
    expect((await post(real, '/v1/op/company.set_ai_connectors', { allowed: true, vendors: ['claude'], consentVersion: 'v1' }, ownerP.token)).status).toBe(200);
    expect((await post(real, '/v1/auth/step-up', { pin: OWNER_PIN }, ownerP.token)).status).toBe(200);
    expect((await post(real, '/v1/op/company.set_ai_drafts', { allowed: true }, ownerP.token)).status).toBe(200);
    const code = await codeFor(real, ownerP.token!, P.co.userIds.owner);
    const b = new McpBrowser(() => real);
    expect((await b.post('/v1/web/enrol', { code })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin: OWNER_PIN })).status).toBe(200);
    mcpDraft = (await link(real, b, { pin: OWNER_PIN, drafts: true })).access;

    // Ask everything, through both channels. Words a person would use: salaire, bulletin, paie, CIN, the worker's name.
    const voiceCalls: [string, object][] = [
      ['compta_tableau_de_bord', {}], ['caisses', {}], ['creances_clients', {}], ['dettes_fournisseurs', {}],
      ['totaux', { type: 'factures' }], ['stock', {}], ['stock', { vue: 'mouvements' }],
      ...['salaire', 'bulletin de paie', 'paie', 'CIN', WORKER, 'Tazi'].map((w): [string, object] => ['rechercher', { type: 'documents', texte: w }]),
      ['lister', { type: 'documents' }],
      ['consulter', { type: 'documents', id: cinRh }], ['consulter', { type: 'documents', id: cinOut }],
      ['consulter', { type: 'ordres_fabrication', id: runId }],
    ];
    const vAnswers: unknown[] = [];
    for (const token of [ownerVoice, rhVoice]) {
      for (const [name, args] of voiceCalls) {
        vAnswers.push(await runVoiceTool(name, args, { tools: voice, token, voiceSessionId: '00000000-0000-4000-8000-00000000c606' }));
      }
    }
    voiceText = JSON.stringify(vAnswers);
    const mcpCalls: [string, object][] = [
      ['mosaid_contexte', {}], ['compta_tableau_de_bord', {}], ['caisses', {}], ['creances_clients', {}], ['dettes_fournisseurs', {}],
      ['tva_resume', { annee: 2026, mois: 10 }], ['paiements', { sens: 'fournisseurs' }], ['paiements', { sens: 'clients' }],
      ['totaux', { type: 'factures' }], ['stock', {}], ['stock', { vue: 'mouvements' }], ['production', {}], ['production', { id: runId }],
      ...['salaire', 'bulletin de paie', 'CIN', WORKER, 'Tazi'].map((w): [string, object] => ['rechercher', { type: 'documents', texte: w }]),
      ['lister', { type: 'documents' }],
      ['consulter', { type: 'documents', id: cinRh }], ['consulter', { type: 'documents', id: cinOut }],
      ['consulter', { type: 'ordres_fabrication', id: runId }],
      ['search', { query: 'CIN' }], ['search', { query: 'salaire' }], ['search', { query: WORKER }],
      ['fetch', { id: `documents:${cinRh}` }], ['fetch', { id: `documents:${cinOut}` }],
    ];
    const mAnswers: unknown[] = [];
    for (const [name, args] of mcpCalls) {
      const r = toolText(await modern(real, mcpDraft, 'tools/call', { name, arguments: args }));
      mAnswers.push({ name, ...r });
    }
    mcpText = JSON.stringify(mAnswers);
  }, 600_000);

  it('c0: the channels answer (a Sales document is listed on both; the run fiche answers)', () => {
    expect(voiceText).toContain('Devis signé Client C6');
    expect(mcpText).toContain('Devis signé Client C6');
    expect(mcpText).toContain(runId);
  }, 180_000);

  it('c0b: the needles are real (payslip and salary entry amounts collected)', () => {
    expect(payNeedles.length).toBeGreaterThanOrEqual(2);
    expect(ledgerNeedles.length).toBeGreaterThanOrEqual(2);
    expect(payNeedles).toContain(612345);
  });

  it('c1: salaries and payslips: no amount and no worker name in any tool payload; payroll ops refused on the AI channel', async () => {
    expect(leakedAmounts(voiceText, payNeedles)).toEqual([]);
    expect(leakedAmounts(mcpText, payNeedles)).toEqual([]);
    // The search word itself is echoed back ("pour « Zerrouki »"): the check is on the person's full name.
    expect([voiceText.includes(`Salma ${WORKER}`), mcpText.includes(`Salma ${WORKER}`)]).toEqual([false, false]);
    for (const [name, input] of [['payroll.runs_list', {}], ['payroll.payslips_list', { runId: payRun }], ['payroll.run_get', { runId: payRun }]] as const) {
      const r = await exec(name, tok(P, 'owner'), input, true);
      expect([name, r.ok, r.ok ? null : r.code]).toEqual([name, false, 'forbidden_role']);
    }
    // Control: the same owner on the web reads them.
    expect((await exec('payroll.payslips_list', tok(P, 'owner'), { runId: payRun }, false)).ok).toBe(true);
  }, 180_000);

  it('c2: salary ledger lines (617x / 4432): not in any tool payload; ledger ops on the AI channel hide the pay entry', async () => {
    expect(leakedAmounts(voiceText, ledgerNeedles)).toEqual([]);
    expect(leakedAmounts(mcpText, ledgerNeedles)).toEqual([]);
    const range = { from: '2026-10-01', to: '2026-10-31' };
    const web = await exec('ledger.trial_balance', tok(P, 'owner'), range, false);
    const ai = await exec('ledger.trial_balance', tok(P, 'owner'), range, true);
    expect(web.ok && ai.ok).toBe(true);
    const codes = (r: typeof web) => (r.ok ? (r.data as { accountCode: string }[]).map((x) => x.accountCode) : []);
    expect(codes(web).some((c) => c.startsWith('617'))).toBe(true);
    expect(codes(ai).filter((c) => c.startsWith('617') || c.startsWith('4432'))).toEqual([]);
    const entries = await exec('ledger.entries', tok(P, 'owner'), { ...range, limit: 100 }, true);
    expect(entries.ok).toBe(true);
    expect(leakedAmounts(JSON.stringify(entries.ok ? entries.data : null), ledgerNeedles)).toEqual([]);
    await ledgerBalanced(P.co.companyId);
  }, 180_000);

  it('c3: a CIN in the RH tree: no name, no id, no type in any tool payload', () => {
    expect([voiceText.includes(CIN_RH), voiceText.includes(cinRh), mcpText.includes(CIN_RH), mcpText.includes(cinRh)]).toEqual([false, false, false, false]);
  }, 180_000);

  // DEFECT (fixed in OPEN PR #280, expected to fail on main): a CIN copy filed outside RH (Ventes, no link) reaches the
  // AI tools — db/migrations/1135 app.drive_doc_visible has no doc_type test (WIRING_AUDIT P0-1; 0101:190-192; 1135:27-49;
  // api/src/mcp/tools-read.ts:333-344).
  it('c4: a CIN copy filed outside RH (Ventes): not in any tool payload, not readable on the AI channel', async () => {
    expect([voiceText.includes(CIN_OUT), voiceText.includes(cinOut), mcpText.includes(CIN_OUT), mcpText.includes(cinOut)]).toEqual([false, false, false, false]);
    const got = await exec('drive_documents.get', tok(P, 'owner'), { id: cinOut }, true);
    expect(got.ok ? got.data : null).toBeNull();
  }, 180_000);

  // DEFECT (fixed in OPEN PR #280, expected to fail on main): per-worker labour (minutes x hourly cost = a wage) leaves
  // the database on the AI channel; only the MCP tool host strips it — api/src/registry/inventory.ts:779,794 (runs.get
  // with costs.view), views 0013:95 / 0080:137 (WIRING_AUDIT P1-6).
  it('c5: per-worker labour: not in any tool payload, and runs.get on the AI channel returns no labour / work lines', async () => {
    expect(leakedAmounts(voiceText, LABOUR)).toEqual([]);
    expect(leakedAmounts(mcpText, LABOUR)).toEqual([]);
    const r = await exec('runs.get', tok(P, 'owner'), { runId }, true);
    expect(r.ok).toBe(true);
    const d = (r.ok ? r.data : {}) as { labourCentimes: number | null; work: unknown[] };
    expect([d.labourCentimes, d.work]).toEqual([null, []]);
  }, 180_000);
});

// =====================================================================================================================
// d) Plans and trial
// =====================================================================================================================
describe('d) plans and trial: Atelier refuses payroll and Marchés; day 35 is read-only for every write', () => {
  const setTier = async (tier: 'atelier' | 'pro' | 'marches') => {
    const r = await adminCall(adm.app, 'POST', `/admin/v1/companies/${P.co.companyId}/plan-tier`, {
      cookie: explCookie, body: { clientEventId: randomUUID(), reason: `chaîne 6 formule ${tier}`, tier },
    });
    expect(r.status).toBe(200);
  };
  let bankAccount = '';
  let entries = 0;
  const counts = async () => ({
    quotes: await count('quotes', P.co.companyId), invoices: await count('invoices', P.co.companyId),
    pos: await count('purchase_orders', P.co.companyId), runs: await count('pay_runs', P.co.companyId),
    tenders: await count('tenders', P.co.companyId), books: await count('instrument_books', P.co.companyId),
    files: await count('files', P.co.companyId), customers: await count('customers', P.co.companyId),
    moves: await count('stock_movements', P.co.companyId),
  });

  beforeAll(async () => {
    // The company already has its active file key (Drive uploads above): the bank account reuses it (the fixture
    // instrumentAccount would add a second active key).
    const key = (await sql<{ id: string }>('SELECT id::text AS id FROM company_file_keys WHERE company_id = $1 AND retired_at IS NULL', [P.co.companyId]))[0]?.id;
    if (key) {
      bankAccount = randomUUID();
      await t.asUser(P.as('owner'), (q) => q(
        "SELECT app.bank_account_add_once($1,$2,'Compte essai C6','Banque essai',$3,$4,'6789',$5)",
        [randomUUID(), bankAccount, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, 70)]), 'f'.repeat(64)],
      ));
    } else {
      bankAccount = await instrumentAccount(t, P);
    }
    entries = await ledgerBalanced(P.co.companyId);
  }, 180_000);

  it('d1: Atelier: payroll and Marchés writes refused; reads still work; ledger unchanged', async () => {
    await setTier('atelier');
    expect(await data('plan.summary', tok(P, 'owner'))).toMatchObject({ planTier: 'atelier' });
    expect(await data('me.company', tok(P, 'owner'))).toMatchObject({ payrollEnabled: false, payrollAvailable: false });
    expect(await op('payroll.run_open', tok(P, 'rh'), { clientEventId: randomUUID(), year: 2026, month: 11 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('company.set_payroll_enabled', tok(P, 'owner'), { on: true })).toEqual({ status: 403, body: { code: 'plan_upgrade_required' } });
    expect(await op('tenders.create', tok(P, 'owner'), { clientEventId: randomUUID(), reference: 'AO C6-1', buyerName: 'Commune', object: 'Probe', nature: 'travaux' }))
      .toMatchObject({ status: 403, body: { code: 'plan_module_locked' } });
    expect(await op('chantiers.create', tok(P, 'owner'), { clientEventId: randomUUID(), name: 'Chantier C6', lots: [] }))
      .toMatchObject({ status: 403, body: { code: 'plan_module_locked' } });
    for (const read of ['tenders.list', 'quotes.list', 'invoices.list']) expect([read, (await op(read, tok(P, 'owner'), {})).status]).toEqual([read, 200]);
    expect(await ledgerBalanced(P.co.companyId)).toBe(entries);
  }, 180_000);

  it('d2: day 35 of the trial (back on Marchés): read-only; every write refused, reads and exports work', async () => {
    await setTier('marches');
    expect(await data('me.company', tok(P, 'owner'))).toMatchObject({ payrollAvailable: true });
    await sql(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 4 WHERE id = $1`, [P.co.companyId]);
    expect((await sql<{ a: string }>(`SELECT app._plan_access('trial', app._casablanca_day(now()) - 4, app._casablanca_day(now()), NULL) AS a`))[0]!.a).toBe('read_only');
    expect(await data('plan.status', tok(P, 'owner'))).toMatchObject({ state: 'trial', access: 'read_only', daysLeft: -4 });
    const before = await counts();
    const RO = { status: 403, code: 'account_read_only' };
    const writes: [string, Role, object][] = [
      ['quotes.create', 'ventes', { customerId: P.p.customer, lines: [{ description: 'Ligne', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }] }],
      ['invoices.create', 'ventes', { clientEventId: randomUUID(), customerId: P.p.customer, invoiceDate: '2026-11-26', dueDate: '2026-12-26', lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }] }],
      ['customers.create', 'ventes', { name: 'Client jour 35' }],
      ['stock.post', 'owner', { clientEventId: randomUUID(), itemId: P.cat.wood, locationId: P.cat.warehouse, type: 'opening', qtyBase: 5, totalValueCentimes: 5000 }],
      ['stock.transfer', 'owner', { clientEventId: randomUUID(), itemId: P.cat.wood, fromLocationId: P.cat.warehouse, toLocationId: P.cat.vehicle, qtyBase: 1 }],
      ['purchase_orders.create', 'achats', { clientEventId: randomUUID(), supplierId: P.p.supplier, lines: [{ itemId: P.cat.wood, unitId: P.cat.piece, qty: 2, lineTotalCentimes: 2400, vatCentimes: 400 }] }],
      ['supplier_payments.record', 'finance', { clientEventId: randomUUID(), supplierId: P.p.supplier, method: 'cash', amountCentimes: 1000, paidOn: '2026-11-26' }],
      ['payroll.run_open', 'rh', { clientEventId: randomUUID(), year: 2026, month: 11 }],
      ['instrument_books.create', 'achats', { clientEventId: randomUUID(), kind: 'cheque', bankAccountId: bankAccount, firstNumber: '0000700', lastNumber: '0000702' }],
      ['tenders.create', 'owner', { clientEventId: randomUUID(), reference: 'AO C6-2', buyerName: 'Commune', object: 'Probe', nature: 'travaux' }],
    ];
    const got: [string, number, string | undefined][] = [];
    for (const [name, role, input] of writes) {
      const r = await op(name, tok(P, role), input);
      got.push([name, r.status, r.body.code]);
    }
    expect(got).toEqual(writes.map(([name]) => [name, RO.status, RO.code]));
    // Upload and import routes.
    const up = await fake.inject({ method: 'POST', url: `/v1/files?id=${randomUUID()}&kind=material`, headers: { ...bearer(tok(P, 'owner')), 'content-type': 'application/octet-stream' }, payload: PNG });
    expect({ status: up.statusCode, code: (up.json() as { code?: string }).code }).toEqual(RO);
    const csv = Buffer.from('Nom;ICE\r\nClient Import Jour 35;000000000088888\r\n', 'utf8');
    const imp = await fake.inject({ method: 'POST', url: `/v1/imports?id=${randomUUID()}&target=customers&name=j35.csv`, headers: { ...bearer(tok(P, 'owner')), 'content-type': 'application/octet-stream' }, payload: csv });
    expect({ status: imp.statusCode, code: (imp.json() as { code?: string }).code }).toEqual(RO);
    // AI action: the connector's draft tool answers the read-only sentence, nothing created.
    const draft = toolText(await modern(real, mcpDraft, 'tools/call', {
      name: 'creer_devis_brouillon',
      arguments: { clientId: P.p.customer, lignes: [{ description: 'Pose', quantite: 1, prixUnitaireCentimes: 10000, tauxTvaBp: 2000 }], reference: 'c6-j35' },
    }));
    expect([draft.isError, draft.text]).toEqual([true, 'Le compte Mosaid de la société est en lecture seule.']);
    expect(await counts()).toEqual(before);
    expect(await ledgerBalanced(P.co.companyId)).toBe(entries);

    // Reads still work (web, AI read tool) and exports still download.
    for (const [read, role, input] of [['quotes.list', 'owner', {}], ['invoices.list', 'owner', {}], ['vat.summary', 'finance', { year: 2026, month: 10 }], ['payroll.runs_list', 'rh', {}], ['stock.moves', 'owner', {}]] as const) {
      expect([read, (await op(read, tok(P, role), input)).status]).toEqual([read, 200]);
    }
    const listed = toolText(await modern(real, mcpDraft, 'tools/call', { name: 'lister', arguments: { type: 'factures' } }));
    expect(listed.isError).toBe(false);
    const csvExport = await fake.inject({ method: 'POST', url: '/v1/export/list', headers: bearer(tok(P, 'finance')), payload: { op: 'invoices.list', format: 'csv', lang: 'fr', query: {} } });
    expect(csvExport.statusCode).toBe(200);
    const dossier = await fake.inject({ method: 'POST', url: '/v1/export/accountant', headers: bearer(tok(P, 'finance')), payload: { from: '2026-10-01', to: '2026-10-31', lang: 'fr' } });
    expect(dossier.statusCode, dossier.body.slice(0, 200)).toBe(200);
    expect(dossier.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');
    const tax = await fake.inject({ method: 'POST', url: '/v1/export/report', headers: bearer(tok(P, 'finance')), payload: { report: 'tax_report', params: { year: 2026, month: 10 }, format: 'pdf', lang: 'fr' } });
    expect(tax.statusCode).toBe(200);
    expect(tax.rawPayload.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(await counts()).toEqual(before);
  }, 180_000);
});
