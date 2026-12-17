// Credential onboarding S3 (plan §6, T11) through the CLI functions and HTTP: create-company with two
// people (owner asleep, admin with his sheet), the admin's first connection (password -> set-up -> PIN ->
// session), the limits the admin meets on the owner's seat (set_role to owner, a sheet for the owner,
// role permissions), issue-credentials on the owner seat and that sheet logging in, the owner's admins
// notice, the --confirm gates, same_phone, and the old --link path. Invented people and numbers only.
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../db/src/db.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { makePinHasher } from '../src/auth/pin.js';
import { makePasswordHasher } from '../src/auth/password.js';
import { runCreateCompany, type CliDeps } from '../src/cli/create-company.js';
import { runIssueCredentials } from '../src/cli/issue-credentials.js';
import { createCompanyWithSeats, issueStaffSheet } from '../src/cli/onboarding.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { PEPPER } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';

const ORIGIN = 'https://app.test.ma';
const APP_URL = 'https://app.test.ma/';

let t: TestDb;
let pool: DbPool;
let app: FastifyInstance;
const passwords = makePasswordHasher(PEPPER);
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  app = buildServer({
    db: pool,
    config: testConfig({ pinPepper: PEPPER, passwordIpMax: 10_000 }),
    pins: makePinHasher(PEPPER, { cost: 1024 }),
    passwords,
  });
  await app.ready();
}, 60_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

// ---- a tiny browser (cookie jar) -------------------------------------------------------------------

class Browser {
  jar = new Map<string, string>();
  async post(url: string, payload: object = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    const headers: Record<string, string> = { 'x-mosaid-web': '1', origin: ORIGIN };
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.inject({ method: 'POST', url, headers, payload });
    const raw = res.headers['set-cookie'];
    for (const r of raw === undefined ? [] : Array.isArray(raw) ? raw : [String(raw)]) {
      const first = r.split(';')[0]!;
      const i = first.indexOf('=');
      if (/Max-Age=0\b/i.test(r)) this.jar.delete(first.slice(0, i));
      else this.jar.set(first.slice(0, i), first.slice(i + 1));
    }
    let body: Record<string, unknown> = {};
    try {
      body = res.json() as Record<string, unknown>;
    } catch {
      body = {};
    }
    return { status: res.statusCode, body };
  }
}

let phoneSeq = 72_000_000;
const newPhone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
let pinSeq = 0;
const PINS = ['274813', '583926', '639152', '718364', '827491'];

/** Sheet -> password login -> set-up -> PIN -> signed in. */
async function activate(login: string, temporaryPassword: string, emailTag: string): Promise<Browser> {
  const b = new Browser();
  expect(await b.post('/v1/web/password/login', { login, password: temporaryPassword })).toMatchObject({ status: 200, body: { next: 'setup' } });
  const s = await b.post('/v1/web/setup', { email: `${emailTag}@exemple.ma`, password: `Trois mots faciles ${emailTag} soleil-vert` });
  expect(s).toMatchObject({ status: 200, body: { needsPin: true } });
  const pin = PINS[pinSeq++ % PINS.length]!;
  expect((await b.post('/v1/web/pin', { pin })).status).toBe(200);
  expect((await b.post('/v1/web/login', { pin })).status).toBe(200);
  return b;
}

/** CLI dependencies over the test database (never closed by the command). */
function cli(): CliDeps & { lines: string[]; opened: number } {
  const lines: string[] = [];
  const shared: Db = { exec: (s) => t.db.exec(s), query: (s, p) => t.db.query(s, p), close: async () => {} };
  const d = {
    lines,
    opened: 0,
    openDb: async () => {
      d.opened++;
      return shared;
    },
    hasher: async () => passwords,
    appUrl: APP_URL,
    out: (l: string) => lines.push(l),
  };
  return d;
}
const valueOf = (lines: string[], label: string) => lines.find((l) => l.includes(label))?.split(': ').slice(1).join(': ').trim();

describe('create-company with two people (T11)', () => {
  let made: Awaited<ReturnType<typeof createCompanyWithSeats>>;
  let ownerPhone: string;
  let adminPhone: string;
  let adminBrowser: Browser;

  beforeAll(async () => {
    ownerPhone = newPhone();
    adminPhone = newPhone();
    made = await createCompanyWithSeats(t.db, passwords, {
      company: 'Menuiserie Deux Places',
      owner: { name: 'Driss Proprietaire', phone: ownerPhone },
      admin: { name: 'Sanaa Employee', phone: adminPhone },
    });
  }, 60_000);

  it('owner: no device, no password, no PIN; admin: only his sheet', async () => {
    expect(made.sheet.login).toBe(adminPhone);
    expect(made.sheet.temporaryPassword).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(new Date(made.sheet.expiresAt).getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    expect(made.trialEndsOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const o = await sql<{ pw: string | null; pin: string | null; dev: number; enrol: number }>(
      `SELECT c.pw_hash AS pw, c.pin_hash AS pin,
              (SELECT count(*)::int FROM enrolled_devices d WHERE d.user_id = c.user_id) AS dev,
              (SELECT count(*)::int FROM auth.enrolments e WHERE e.for_user_id = c.user_id) AS enrol
         FROM auth.credentials c WHERE c.user_id = $1`,
      [made.ownerUserId],
    );
    expect(o).toEqual([{ pw: null, pin: null, dev: 0, enrol: 0 }]);
    // The clear temporary password is nowhere in the database: only its argon2id hash.
    const stored = await sql<{ pw: string }>('SELECT pw_hash AS pw FROM auth.credentials WHERE user_id = $1', [made.adminUserId]);
    expect(stored[0]!.pw).toMatch(/^argon2id\$/);
    const dump = JSON.stringify(await sql(`SELECT * FROM auth.events WHERE company_id = $1`, [made.companyId]));
    expect(dump).not.toContain(made.sheet.temporaryPassword);
  });

  it("the admin's sheet logs in: password -> set-up -> PIN -> session", async () => {
    adminBrowser = await activate(made.sheet.login, made.sheet.temporaryPassword, 'sanaa.essai');
    expect((await adminBrowser.post('/v1/op/notices.mine', {})).status).toBe(200);
  });

  it('the admin cannot make anyone owner, cannot issue a sheet for the owner, cannot edit roles', async () => {
    const roles = await sql<{ id: string; is_owner: boolean; key: string }>(
      `SELECT id::text AS id, is_owner, template_key AS key FROM company_roles WHERE company_id = $1`,
      [made.companyId],
    );
    const ownerRole = roles.find((r) => r.is_owner)!.id;
    const adminRole = roles.find((r) => r.key === 'admin')!.id;
    const workerRole = roles.find((r) => r.key === 'worker')!.id;
    // A worker the admin may manage: still never given the owner role.
    const w = await sql<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Ouvrier Essai') RETURNING id::text AS id`);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [made.companyId, w[0]!.id, workerRole]);
    await sql('INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2)', [w[0]!.id, newPhone()]);
    const toOwner = await adminBrowser.post('/v1/op/people.set_role', { userId: w[0]!.id, roleId: ownerRole });
    expect(toOwner.status).toBe(403);
    const self = await adminBrowser.post('/v1/op/people.set_role', { userId: made.adminUserId, roleId: ownerRole });
    expect(self.status).toBe(403);
    const demote = await adminBrowser.post('/v1/op/people.set_role', { userId: made.ownerUserId, roleId: workerRole });
    expect(demote.status).toBe(403);
    const sheet = await adminBrowser.post('/v1/auth/credentials', { userId: made.ownerUserId });
    expect(sheet).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    const perms = await adminBrowser.post('/v1/op/roles.set_permissions', { roleId: adminRole, codes: ['users.manage', 'roles.manage'] });
    expect(perms.status).toBe(403);
    expect((await adminBrowser.post('/v1/op/roles.list', {})).status).toBe(403);
    // Nothing moved on the owner's seat.
    const o = await sql<{ owner: boolean; pw: string | null }>(
      `SELECT r.is_owner AS owner, c.pw_hash AS pw FROM memberships m JOIN company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
         JOIN auth.credentials c ON c.user_id = m.user_id WHERE m.company_id = $1 AND m.user_id = $2`,
      [made.companyId, made.ownerUserId],
    );
    expect(o).toEqual([{ owner: true, pw: null }]);
    // He may still give a sheet to the worker he manages.
    expect((await adminBrowser.post('/v1/auth/credentials', { userId: w[0]!.id })).status).toBe(200);
  });

  it("issue-credentials on the owner seat: --confirm gate, then the sheet logs in and the owner sees the admins", async () => {
    const args = ['--company', made.companyId, '--user', made.ownerUserId];
    const dry = cli();
    expect(await runIssueCredentials(args, dry)).toBe(2);
    expect(dry.lines.join('\n')).toContain(ownerPhone);
    expect(dry.lines.join('\n')).toContain('OWNER');
    expect(dry.lines.join('\n')).toMatch(/call/i);
    expect(dry.lines.join('\n')).not.toMatch(/Mot de passe provisoire/);
    expect((await sql<{ pw: string | null }>('SELECT pw_hash AS pw FROM auth.credentials WHERE user_id = $1', [made.ownerUserId]))[0]!.pw).toBeNull();

    // Owner seat: --confirm alone is not enough; the last 4 digits of the called-back number must match.
    const noTail = cli();
    expect(await runIssueCredentials([...args, '--confirm'], noTail)).toBe(1);
    expect(noTail.lines.find((l) => l.startsWith('refused:'))).toMatch(/--confirm-phone-tail/);
    const wrongTail = cli();
    const wrong = String((Number(ownerPhone.slice(-4)) + 1) % 10_000).padStart(4, '0');
    expect(await runIssueCredentials([...args, '--confirm', '--confirm-phone-tail', wrong], wrongTail)).toBe(1);
    expect(wrongTail.lines.find((l) => l.startsWith('refused:'))).toMatch(/does not match/);
    expect(await runIssueCredentials([...args, '--confirm', '--confirm-phone-tail', '12a4'], cli())).toBe(1);
    expect((await sql<{ pw: string | null }>('SELECT pw_hash AS pw FROM auth.credentials WHERE user_id = $1', [made.ownerUserId]))[0]!.pw).toBeNull();

    const real = cli();
    expect(await runIssueCredentials([...args, '--confirm', '--confirm-phone-tail', ownerPhone.slice(-4)], real)).toBe(0);
    const login = valueOf(real.lines, 'Identifiant')!;
    const temp = valueOf(real.lines, 'Mot de passe provisoire')!;
    expect(login).toBe(ownerPhone);
    expect(valueOf(real.lines, "Adresse de l'application")).toBe('https://app.test.ma');
    expect(real.lines.join('\n')).toMatch(/usage unique/);
    const owner = await activate(login, temp, 'driss.essai');
    expect((await owner.post('/v1/op/notices.mine', {})).status).toBe(200);
    // The first-connection notice: who holds an admin role, since when.
    const n = await t.asUser({ userId: made.ownerUserId, companyId: made.companyId }, (q) =>
      q<{ user_id: string; display_name: string }>(`SELECT user_id::text AS user_id, display_name FROM app.owner_admins_notice()`),
    );
    expect(n).toEqual([{ user_id: made.adminUserId, display_name: 'Sanaa Employee' }]);
    // The owner, now awake, may give a sheet himself (his PIN is fresh).
    expect((await owner.post('/v1/auth/credentials', { userId: made.adminUserId })).status).toBe(200);
  });

  it('issue-credentials on a non-owner seat needs no phone tail', async () => {
    const d = cli();
    expect(await runIssueCredentials(['--company', made.companyId, '--user', made.adminUserId, '--confirm'], d)).toBe(0);
    expect(valueOf(d.lines, 'Identifiant')).toBe(adminPhone);
  });

  it('issueStaffSheet: a new sheet kills the previous one; wrong company -> not_found', async () => {
    const first = await issueStaffSheet(t.db, passwords, { companyId: made.companyId, userId: made.adminUserId });
    const second = await issueStaffSheet(t.db, passwords, { companyId: made.companyId, userId: made.adminUserId });
    expect(second.temporaryPassword).not.toBe(first.temporaryPassword);
    expect((await new Browser().post('/v1/web/password/login', { login: first.login, password: first.temporaryPassword })).status).toBe(401);
    const other = await createCompanyWithSeats(t.db, passwords, {
      company: 'Autre Atelier',
      owner: { name: 'Autre Proprietaire', phone: newPhone() },
      admin: { name: 'Autre Employe', phone: newPhone() },
    });
    await expect(issueStaffSheet(t.db, passwords, { companyId: other.companyId, userId: made.adminUserId })).rejects.toThrow('not_found');
  });
});

describe('the create-company command', () => {
  // 0727: a new company values its stock without VAT; --outside-vat puts it on TTC. The basis is printed back.
  it('prints the basis: hors taxe by default, TTC with --outside-vat (both paths, the database agrees)', async () => {
    const basisOf = async (id: string) => (await sql<{ b: string }>('SELECT cost_basis::text AS b FROM companies WHERE id = $1', [id]))[0]!.b;
    // the created id line ("company <uuid>"), not the echo of the name ("company : ...")
    const companyOf = (lines: string[]) => /^company ([0-9a-f-]{36})$/.exec(lines.find((l) => /^company [0-9a-f-]{36}$/.test(l)) ?? '')![1]!;
    const plain = cli();
    expect(await runCreateCompany(['--name', 'Atelier HT CLI', '--owner', 'Patron HT', '--owner-phone', newPhone(), '--admin', 'Employe HT', '--admin-phone', newPhone(), '--confirm'], plain)).toBe(0);
    expect(plain.lines.join('\n')).toMatch(/hors taxe/);
    expect(await basisOf(companyOf(plain.lines))).toBe('ht');
    const outside = cli();
    expect(
      await runCreateCompany(['--name', 'Auto-entrepreneur CLI', '--owner', 'Patron TTC', '--owner-phone', newPhone(), '--admin', 'Employe TTC', '--admin-phone', newPhone(), '--outside-vat', '--confirm'], outside),
    ).toBe(0);
    expect(outside.lines.join('\n')).toMatch(/TTC/);
    expect(await basisOf(companyOf(outside.lines))).toBe('ttc');
    const link = cli();
    expect(await runCreateCompany(['--link', '--name', 'Lien TTC CLI', '--owner', 'Patron Lien', '--phone', newPhone(), '--outside-vat'], link)).toBe(0);
    expect(link.lines.join('\n')).toMatch(/TTC/);
    expect(await basisOf(companyOf(link.lines))).toBe('ttc');
  });

  it('without --confirm: prints both people back, opens no database, creates nothing', async () => {
    const o = newPhone();
    const a = newPhone();
    const d = cli();
    const before = (await sql<{ n: number }>('SELECT count(*)::int AS n FROM companies'))[0]!.n;
    const code = await runCreateCompany(['--name', 'Atelier Gate', '--owner', 'Patron Gate', '--owner-phone', o, '--admin', 'Employe Gate', '--admin-phone', a], d);
    expect(code).toBe(2);
    expect(d.opened).toBe(0);
    const text = d.lines.join('\n');
    expect(text).toContain(o);
    expect(text).toContain(a);
    expect(text).toMatch(/--confirm/);
    expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM companies'))[0]!.n).toBe(before);
  });

  it('same_phone and bad numbers refused before anything; missing arguments refused', async () => {
    const p = newPhone();
    const d = cli();
    expect(await runCreateCompany(['--name', 'X', '--owner', 'O', '--owner-phone', p, '--admin', 'A', '--admin-phone', p, '--confirm'], d)).toBe(1);
    expect(d.lines[0]).toMatch(/same_phone/);
    expect(d.opened).toBe(0);
    const bad = cli();
    expect(await runCreateCompany(['--name', 'X', '--owner', 'O', '--owner-phone', '0612345678', '--admin', 'A', '--admin-phone', p, '--confirm'], bad)).toBe(1);
    expect(bad.lines[0]).toMatch(/invalid_phone/);
    const old = cli();
    expect(await runCreateCompany(['--name', 'X', '--owner', 'O', '--phone', p], old)).toBe(1);
    expect(old.lines[0]).toMatch(/--link/);
    expect(await runCreateCompany(['--name', 'X'], cli())).toBe(1);
  });

  it('with --confirm: company, trial line, and only the admin access sheet (which logs in)', async () => {
    const o = newPhone();
    const a = newPhone();
    const d = cli();
    const code = await runCreateCompany(
      ['--name', 'Atelier Confirme', '--owner', 'Patron Confirme', '--owner-phone', o, '--admin', 'Employe Confirme', '--admin-phone', a, '--confirm'],
      d,
    );
    expect(code).toBe(0);
    const text = d.lines.join('\n');
    expect(text).toMatch(/^company [0-9a-f-]{36}$/m);
    expect(text).toMatch(/free trial: read-only from \d{4}-\d{2}-\d{2}/);
    expect(valueOf(d.lines, 'Identifiant')).toBe(a);
    expect(text.match(/Mot de passe provisoire/g)).toHaveLength(1);
    expect(text).toMatch(/Valable jusqu'au/);
    // A taken number on a second run: refused, nothing more created.
    const again = cli();
    expect(
      await runCreateCompany(['--name', 'Atelier Bis', '--owner', 'Patron Bis', '--owner-phone', newPhone(), '--admin', 'Employe Bis', '--admin-phone', a, '--confirm'], again),
    ).toBe(1);
    expect(again.lines.find((l) => l.startsWith('refused:'))).toMatch(/phone_taken/);
    await activate(a, valueOf(d.lines, 'Mot de passe provisoire')!, 'employe.confirme');
  });

  it('--link keeps the old path: owner only, 10-minute enrolment code and link', async () => {
    const d = cli();
    expect(await runCreateCompany(['--link', '--name', 'Atelier Lien', '--owner', 'Patron Lien', '--phone', newPhone()], d)).toBe(0);
    const text = d.lines.join('\n');
    expect(text).toMatch(/^erp-enrol:[A-Za-z0-9_-]{43}$/m);
    expect(text).toMatch(/^https:\/\/app\.test\.ma\/enrol#c=/m);
    expect(text).not.toMatch(/Mot de passe provisoire/);
  });

  it('issue-credentials --sleeping lists owners asleep 30 days or more', async () => {
    const m = await createCompanyWithSeats(t.db, passwords, {
      company: 'Atelier Endormi',
      owner: { name: 'Patron Endormi', phone: newPhone() },
      admin: { name: 'Employe Eveille', phone: newPhone() },
    });
    await sql(`UPDATE memberships SET created_at = now() - interval '40 days' WHERE company_id = $1`, [m.companyId]);
    const d = cli();
    expect(await runIssueCredentials(['--sleeping'], d)).toBe(0);
    const text = d.lines.join('\n');
    expect(text).toContain("n'a pas encore activé son compte");
    expect(text).toContain(`--company ${m.companyId} --user ${m.ownerUserId}`);
    expect(await runIssueCredentials(['--company', 'pas-un-id', '--user', m.ownerUserId], cli())).toBe(1);
  });
});
