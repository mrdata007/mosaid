// Helpers for the login tests: a phone (secret made on the device), an app with a counting PIN
// hasher, and the owner's first phone enrolled the way the create-company CLI does it.
import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { TestDb } from '../../db/src/testing.js';
import { makePinHasher, type PinHasher } from '../src/auth/pin.js';
import { adminEnrolment } from '../src/cli/create-company.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { bearer, testConfig } from './helpers.js';

export const PEPPER = 'test-pepper-' + 'p'.repeat(40);

export const newSecret = () => randomBytes(32).toString('base64url');

/** Wraps a hasher and counts real comparisons (dummy work for unknown / locked is not counted). */
export function countingHasher(inner: PinHasher): PinHasher & { verifies: number } {
  const h = {
    verifies: 0,
    hash: (pin: string) => inner.hash(pin),
    async verify(pin: string, hash: string, salt: string) {
      h.verifies++;
      return inner.verify(pin, hash, salt);
    },
    dummy: () => inner.dummy(),
  };
  return h;
}

export interface AuthApp {
  app: FastifyInstance;
  pins: PinHasher & { verifies: number };
  logs: string[];
}

export async function authApp(
  pool: DbPool,
  over: { authIpMax?: number; authDeviceMax?: number; enrolFailMax?: number; now?: () => Date } = {},
): Promise<AuthApp> {
  const logs: string[] = [];
  const logStream = new Writable({
    write(chunk, _enc, cb) {
      logs.push(String(chunk));
      cb();
    },
  });
  // Low scrypt cost to keep tests fast; the production cost is checked in auth.test.ts.
  const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));
  const app = buildServer({
    db: pool,
    config: testConfig({ logLevel: 'trace', pinPepper: PEPPER, authIpMax: over.authIpMax ?? 10_000, authDeviceMax: over.authDeviceMax ?? 10_000, enrolFailMax: over.enrolFailMax ?? 10_000 }),
    pins,
    logStream,
    ...(over.now ? { now: over.now } : {}),
  });
  await app.ready();
  return { app, pins, logs };
}

export interface Phone {
  secret: string;
  deviceId: string;
  token?: string;
}

export async function post(app: FastifyInstance, url: string, payload: object, token?: string) {
  const res = await app.inject({ method: 'POST', url, payload, headers: token ? bearer(token) : {} });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

/** Owner's first phone: a code from the admin side (as the CLI does), redeemed, PIN set, logged in. */
export async function ownerPhone(t: TestDb, app: FastifyInstance, companyId: string, ownerId: string, pin: string): Promise<Phone> {
  const code = await adminEnrolment(t.db, { companyId, userId: ownerId, isShop: false, label: 'owner phone' });
  return enrolAndLogin(app, code, pin);
}

export async function enrolAndLogin(app: FastifyInstance, code: string, pin: string): Promise<Phone> {
  const secret = newSecret();
  const e = await post(app, '/v1/auth/enrol', { code, deviceSecret: secret });
  if (e.status !== 200) throw new Error(`enrol ${e.status} ${JSON.stringify(e.body)}`);
  const p = await post(app, '/v1/auth/pin', { deviceSecret: secret, pin });
  if (p.status !== 200) throw new Error(`pin ${p.status} ${JSON.stringify(p.body)}`);
  const l = await post(app, '/v1/auth/login', { deviceSecret: secret, pin });
  if (l.status !== 200) throw new Error(`login ${l.status} ${JSON.stringify(l.body)}`);
  return { secret, deviceId: String(e.body.deviceId), token: String(l.body.token) };
}

/** Owner (logged in, PIN fresh) makes a code for someone through the API. */
export async function codeFor(app: FastifyInstance, ownerToken: string, forUserId: string, isShop = false): Promise<string> {
  const r = await post(app, '/v1/auth/enrolments', { forUserId, isShop, label: isShop ? 'shop' : 'phone' }, ownerToken);
  if (r.status !== 200) throw new Error(`enrolments ${r.status} ${JSON.stringify(r.body)}`);
  return String(r.body.code);
}
