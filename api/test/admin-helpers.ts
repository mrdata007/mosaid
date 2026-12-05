// Helpers for the admin program tests: config, a server with a counting hasher and captured logs,
// staff made by the real CLI functions (e-mail + temporary password, D1-bis), cookie handling.
import { Writable } from 'node:stream';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type { TestDb } from '../../db/src/testing.js';
import type { AdminConfig } from '../src/admin/config.js';
import { makeStaffHasher, type StaffHasher } from '../src/admin/secrets.js';
import { buildAdminServer, type AdminServerDeps } from '../src/admin/server.js';
import { createStaff, type StaffRoleArg } from '../src/cli/staff.js';
import type { DbPool } from '../src/db.js';

export const STAFF_PEPPER = 'staff-test-pepper-' + 's'.repeat(32);
export const ADMIN_ORIGIN = 'https://admin.test.ma';
export const ADMIN_DOMAIN = 'admin.test.ma';

export function adminTestConfig(over: Partial<AdminConfig> = {}): AdminConfig {
  return {
    databaseUrl: 'postgres://unused/in-tests',
    host: '127.0.0.1',
    port: 0,
    dbPoolMax: 2,
    logLevel: 'silent',
    trustProxy: false,
    staffPepper: STAFF_PEPPER,
    pinPepper: null,
    appUrl: 'https://app.test.ma',
    adminOrigin: ADMIN_ORIGIN,
    adminDomain: ADMIN_DOMAIN,
    allowIps: null,
    loginIpMax: 10_000,
    loginEmailMax: 10_000,
    ipMax: 10_000,
    activationSeal: null,
    activationJob: false,
    ...over,
  };
}

/** Counts scrypt work: verify (a real comparison) and dummy (equal work, nothing compared). */
export interface CountingHasher extends StaffHasher {
  verifies: number;
  dummies: number;
}
export function countingStaffHasher(inner: StaffHasher): CountingHasher {
  const h: CountingHasher = {
    verifies: 0,
    dummies: 0,
    hash: (p) => inner.hash(p),
    async verify(p, hash, salt) {
      h.verifies++;
      return inner.verify(p, hash, salt);
    },
    async dummy() {
      h.dummies++;
      return inner.dummy();
    },
  };
  return h;
}

/** Low scrypt cost to keep tests fast. */
export const testHasher = () => makeStaffHasher(STAFF_PEPPER, { cost: 1024 });
export const fastHasher = () => countingStaffHasher(testHasher());

export interface AdminApp {
  app: FastifyInstance;
  hasher: CountingHasher;
  logs: string[];
}

export async function adminApp(pool: DbPool, over: Partial<AdminConfig> = {}, logLevel: AdminConfig['logLevel'] = 'silent', extra: Partial<AdminServerDeps> = {}): Promise<AdminApp> {
  const logs: string[] = [];
  const hasher = fastHasher();
  const app = buildAdminServer({
    db: pool,
    config: adminTestConfig({ logLevel, ...over }),
    hasher,
    ...extra,
    logStream: new Writable({
      write(chunk, _enc, cb) {
        logs.push(String(chunk));
        cb();
      },
    }),
  });
  await app.ready();
  return { app, hasher, logs };
}

/** The headers our own admin page sends. */
export const H = (extra: Record<string, string> = {}): Record<string, string> => ({
  host: ADMIN_DOMAIN,
  origin: ADMIN_ORIGIN,
  'x-mosaid-admin': '1',
  'sec-fetch-site': 'same-origin',
  ...extra,
});

export interface Staff {
  id: string;
  email: string;
  password: string;
}

export const staffEmail = (name: string) => `${name.replace(/_/g, '-')}@mosaid.test`;

/** A staff member made by the CLI function (temporary password unless `temporary: false`). */
export async function newStaff(t: TestDb, name: string, role: StaffRoleArg, o: { temporary?: boolean } = {}): Promise<Staff> {
  const s = await createStaff(t.db, testHasher(), { email: staffEmail(name), name: `Staff ${name}`, role });
  if (o.temporary === false) await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [s.id]);
  return { id: s.id, email: s.email, password: s.temporaryPassword };
}

export interface Res {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, unknown>;
  raw: string;
}

export async function call(app: FastifyInstance, method: 'GET' | 'POST', url: string, o: { body?: object; cookie?: string; headers?: Record<string, string>; remoteAddress?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(o.headers ?? H()) };
  if (o.cookie) headers.cookie = o.cookie;
  const opts: InjectOptions = { method, url, headers, ...(o.body ? { payload: o.body } : {}), ...(o.remoteAddress ? { remoteAddress: o.remoteAddress } : {}) };
  const res = await app.inject(opts);
  let body: Record<string, unknown> = {};
  try {
    body = res.json() as Record<string, unknown>;
  } catch {
    body = {};
  }
  return { status: res.statusCode, body, headers: res.headers as Record<string, unknown>, raw: res.body };
}

/** The __Host-mo_adm=<token> pair from a Set-Cookie answer, or null. */
export function sessionCookie(r: Res): string | null {
  const sc = r.headers['set-cookie'];
  const all = Array.isArray(sc) ? (sc as string[]) : typeof sc === 'string' ? [sc] : [];
  for (const c of all) {
    const m = /^(__Host-mo_adm=[A-Za-z0-9_-]{43});/.exec(c);
    if (m) return m[1] as string;
  }
  return null;
}

export const loginCall = (app: FastifyInstance, email: string, password: string, o: { remoteAddress?: string } = {}) =>
  call(app, 'POST', '/admin/v1/login', { body: { email, password }, ...o });

/** Logs in through HTTP; returns the cookie pair. */
export async function login(app: FastifyInstance, _t: TestDb, s: Staff, password = s.password): Promise<string> {
  const r = await loginCall(app, s.email, password);
  const c = sessionCookie(r);
  if (r.status !== 200 || !c) throw new Error(`login ${r.status} ${JSON.stringify(r.body)}`);
  return c;
}
