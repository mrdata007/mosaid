// T03-001: cash.create_register — admin only (cash.manage), PIN step-up required, replay-safe (clientEventId).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let pool: ReturnType<typeof poolFor>;
let app: ReturnType<typeof buildServer>;
let A: SeededCompany;
let B: SeededCompany;
const now = new Date('2026-11-21T16:00:00Z');

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Caisse A');
  B = await seedCompany(t, 'Atelier Caisse B');
  pool = poolFor(t, 4);
  const ctx = (c: SeededCompany, role: 'admin' | 'office' | 'worker', fresh = true) => ({
    companyId: c.companyId,
    userId: c.userIds[role],
    deviceId: c.deviceId,
    pinVerifiedAt: fresh ? now : new Date(now.getTime() - 61 * 60_000),
  });
  app = buildServer({
    db: pool,
    now: () => now,
    config: testConfig(),
    sessions: fakeSessions({
      adminA: ctx(A, 'admin', true),
      staleAdminA: ctx(A, 'admin', false),
      officeA: ctx(A, 'office', true),
      workerA: ctx(A, 'worker', true),
      adminB: ctx(B, 'admin', true),
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

async function op(name: string, token: string | null, payload: object = {}) {
  const headers = token ? bearer(token) : undefined;
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers, payload });
  return { status: res.statusCode, body: res.json() as { code?: string; data?: unknown } };
}

describe('cash.create_register', () => {
  it('refuses unauthenticated (401), stale PIN (401 pin_required), and non-cash.manage roles (403 forbidden_role)', async () => {
    const payload = { clientEventId: randomUUID(), name: 'Caisse refusée' };
    expect(await op('cash.create_register', null, payload)).toEqual({ status: 401, body: { code: 'no_session' } });
    expect(await op('cash.create_register', 'unknown-token', payload)).toEqual({ status: 401, body: { code: 'no_session' } });
    expect(await op('cash.create_register', 'staleAdminA', payload)).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await op('cash.create_register', 'officeA', payload)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('cash.create_register', 'workerA', payload)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });

  it('rejects blank name and overly long name with 400', async () => {
    expect(await op('cash.create_register', 'adminA', { clientEventId: randomUUID(), name: '   ' })).toEqual({
      status: 400,
      body: { code: 'invalid_input' },
    });
    expect(await op('cash.create_register', 'adminA', { clientEventId: randomUUID(), name: 'x'.repeat(121) })).toEqual({
      status: 400,
      body: { code: 'invalid_input' },
    });
  });

  it('admin with fresh PIN creates register, appears in cash.registers, writes audit_log, replays idempotently, rejects conflicts, and isolates companies', async () => {
    const clientEventId = randomUUID();
    const photoPath = `file:${randomUUID()}`;
    const payload = { clientEventId, name: 'Caisse principale', photoPath };

    const created = await op('cash.create_register', 'adminA', payload);
    expect(created.status).toBe(200);
    const id = (created.body.data as { id: string }).id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    // Appears in cash.registers
    const listA = await op('cash.registers', 'officeA');
    expect(listA).toEqual({
      status: 200,
      body: {
        data: [{ id, name: 'Caisse principale', photoPath, active: true, isDefault: false, balanceCentimes: 0 }],
      },
    });

    // audit_log written
    const audit = await t.asAdmin((q) =>
      q<{ action: string; user_id: string; device_id: string; new_row: { name: string; photo_path: string } }>(
        `SELECT action, user_id::text, device_id::text, new_row
           FROM public.audit_log
          WHERE company_id = $1 AND table_name = 'cash_registers' AND row_id = $2`,
        [A.companyId, id],
      ),
    );
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'insert',
        user_id: A.userIds.admin,
        device_id: A.deviceId,
        new_row: expect.objectContaining({ name: 'Caisse principale', photo_path: photoPath }),
      }),
    ]);

    // Replay with same clientEventId & same payload -> same id, still only 1 row
    const replayed = await op('cash.create_register', 'adminA', payload);
    expect(replayed).toEqual({ status: 200, body: { data: { id } } });
    const countRows = await t.asAdmin((q) =>
      q<{ n: number }>('SELECT count(*)::int AS n FROM public.cash_registers WHERE company_id = $1', [A.companyId]),
    );
    expect(countRows[0]!.n).toBe(1);

    // Replay with same clientEventId & different name -> 400 invalid_event
    expect(await op('cash.create_register', 'adminA', { ...payload, name: 'Autre caisse' })).toEqual({
      status: 400,
      body: { code: 'invalid_event' },
    });

    // Cross-company isolation: B sees no registers from A, and can create its own with the same clientEventId
    expect(await op('cash.registers', 'adminB')).toEqual({ status: 200, body: { data: [] } });
    const createdB = await op('cash.create_register', 'adminB', { clientEventId, name: 'Caisse B' });
    expect(createdB.status).toBe(200);
    const idB = (createdB.body.data as { id: string }).id;
    expect(idB).not.toBe(id);
    expect(await op('cash.registers', 'adminB')).toEqual({
      status: 200,
      body: {
        data: [{ id: idB, name: 'Caisse B', photoPath: null, active: true, isDefault: false, balanceCentimes: 0 }],
      },
    });
  });
});
