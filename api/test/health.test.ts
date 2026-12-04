// Task 1: health check, uniform error bodies, config validation.
import { readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
    // Highest migration file by name (no pinned name: lanes add migrations without touching this line)
    const files = readdirSync(resolve(import.meta.dirname, '../../db/migrations')).filter((f) => /^\d{4}_[A-Za-z0-9_-]+\.sql$/.test(f)).map((f) => f.slice(0, -4)).sort();
    expect(lastMigrationName()).toBe(files[files.length - 1]);
  });

  it('unknown route -> 404 { code: not_found }', async () => {
    const res = await app.inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'not_found' });
  });

  it('serves register freshness, timer and restore state without disrupting database liveness', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mosaid-register-health-'));
    const observed = 1_800_000_000;
    let clock = observed;
    const monitored = buildServer({
      db: singleConnectionPool(t.db), config: testConfig({ issueRegisterHealthDir: directory }),
      now: () => new Date(clock * 1000),
    });
    async function expectStatus(status: string) {
      const response = await monitored.inject({ method: 'GET', url: '/healthz' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ok: true, migrations: lastMigrationName(), issueRegister: { status } });
    }
    try {
      await expectStatus('unverified');
      await writeFile(join(directory, 'timer-state'), 'active\n');
      await expectStatus('unverified');
      await writeFile(join(directory, 'last-ok'), `${observed}\n`);
      clock += 900;
      await expectStatus('healthy');
      clock++;
      await expectStatus('stale');
      await writeFile(join(directory, 'last-ok'), String(clock));
      await writeFile(join(directory, 'timer-state'), 'stopped\n');
      await expectStatus('timer_stopped');
      await writeFile(join(directory, 'held'), '');
      await expectStatus('held');
      await rm(join(directory, 'held'));
      await writeFile(join(directory, 'timer-state'), 'active');
      await writeFile(join(directory, 'last-ok'), String(clock + 1));
      await expectStatus('unverified');
      await writeFile(join(directory, 'last-ok'), 'unparseable sample');
      await expectStatus('unverified');
    } finally {
      await monitored.close();
      await rm(directory, { recursive: true, force: true });
    }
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
