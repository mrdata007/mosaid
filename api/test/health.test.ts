// Task 1: health check, uniform error bodies, config validation.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { loadConfig } from '../src/config.js';
import { singleConnectionPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { lastMigrationName, testConfig } from './helpers.js';

let t: TestDb;
let app: ReturnType<typeof buildServer>;

beforeAll(async () => {
  t = await createTestDb();
  app = buildServer({ db: singleConnectionPool(t.db), config: testConfig() });
  // A route that throws, to see the 500 body (registered before ready()).
  app.get('/boom', async () => {
    throw new Error('SELECT secret FROM somewhere; stack details');
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await t.db.close();
});

describe('health', () => {
  it('GET /healthz answers ok with the last applied migration', async () => {
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, migrations: lastMigrationName() });
    expect(lastMigrationName()).toBe('0263_mask_employee_audit_and_guard_bank_history');
  });

  it('unknown route -> 404 { code: not_found }', async () => {
    const res = await app.inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'not_found' });
  });

  it('a thrown error -> 500 { code: internal } with no stack or SQL in the body', async () => {
    const res = await app.inject({ method: 'GET', url: '/boom' });
    expect(res.statusCode).toBe(500);
    const body = res.json() as Record<string, unknown>;
    expect(body.code).toBe('internal');
    expect(res.body).not.toMatch(/SELECT|stack|somewhere|at /);
  });
});

describe('config', () => {
  it('missing DATABASE_URL -> throws naming the variable, never a value', () => {
    expect(() => loadConfig({ PIN_PEPPER: 'x'.repeat(40) })).toThrow(/DATABASE_URL/);
  });

  it('a bad value is named without echoing it', () => {
    let msg = '';
    try {
      loadConfig({ DATABASE_URL: 'postgres://u:pw-very-secret@h/db', PORT: 'not-a-port' });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/PORT/);
    expect(msg).not.toMatch(/pw-very-secret|not-a-port/);
  });
});
