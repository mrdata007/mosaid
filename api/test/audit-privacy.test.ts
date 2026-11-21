import { afterAll, beforeAll, expect, it } from 'vitest';
import { defineOp, z } from '@erp/contract';
import { auditPrivacySql, auditPrivacyTables, seedAuditPrivacy } from '../../db/test/fixtures/audit-privacy.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { registerOp, REGISTRY, type Registry } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

const probe = defineOp({ name: 'test.audit_privacy', input: z.strictObject({}), output: z.unknown() });

let t: TestDb;
let fixture: Awaited<ReturnType<typeof seedAuditPrivacy>>;
let pool: ReturnType<typeof poolFor>;
let app: ReturnType<typeof buildServer>;

beforeAll(async () => {
  t = await createTestDb();
  fixture = await seedAuditPrivacy(t);
  pool = poolFor(t);
  const registry: Registry = new Map(REGISTRY);
  registry.set(probe.name, registerOp(probe, {
    sql: auditPrivacySql,
    params: () => [auditPrivacyTables],
    guard: 'member',
    map: (rows) => rows,
  }));
  app = buildServer({ db: pool, config: testConfig(), registry, sessions: fakeSessions(fixture) });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

it('applies audit RLS and sends masked CIN and wage snapshots through the HTTP executor', async () => {
  const request = async (token: keyof typeof fixture) => {
    const response = await app.inject({ method: 'POST', url: `/v1/op/${probe.name}`, headers: bearer(token), payload: {} });
    expect(response.statusCode).toBe(200);
    return response.json<{ data: {
      company_id: string; table_name: string; new_row: Record<string, unknown> | null;
    }[] }>().data;
  };

  const reader = await request('reader');
  expect(reader.map((row) => row.table_name)).toEqual([
    'test_audit_open', 'employees', 'test_audit_masked', 'test_audit_masked', 'test_audit_masked',
  ]);
  const masked = { id_number: '[masqué]', day_rate_centimes: '[masqué]' };
  expect(reader.find((row) => row.table_name === 'test_audit_masked')?.new_row).toMatchObject(masked);
  expect(await request('employeeEditor')).toEqual([]);
  const owner = await request('owner');
  expect(owner.map((row) => row.table_name)).toContain('test_audit_restricted');
  expect(owner.find((row) => row.table_name === 'test_audit_masked')?.new_row).toMatchObject(masked);
  expect(owner.every((row) => row.company_id === fixture.owner.companyId)).toBe(true);
  const ownerB = await request('ownerB');
  expect(ownerB.map((row) => row.table_name)).toEqual(['test_audit_open', 'test_audit_restricted', 'employees']);
  expect(ownerB.every((row) => row.company_id === fixture.ownerB.companyId)).toBe(true);
});

it('masks all three private fields in real snapshots and keeps ordinary employee chatter', async () => {
  const employee = await t.asAdmin(async (q) => {
    await q("SELECT set_config('app.user_id', $1, true), set_config('app.device_id', $2, true)",
      [fixture.owner.userId, fixture.owner.deviceId]);
    const [created] = await q<{ id: string }>(`
      INSERT INTO public.employees (company_id, display_name, face_photo_path, hourly_cost_centimes, day_rate_centimes, id_number)
      VALUES ($1, 'Employé fictif', 'test/chatter.jpg', 1111, 3333, 'TESTCIN4') RETURNING id::text
    `, [fixture.owner.companyId]);
    await q(`
      UPDATE public.employees SET hourly_cost_centimes = 2222, day_rate_centimes = 4444, id_number = 'TESTCIN5'
      WHERE id = $1
    `, [created!.id]);
    await q("UPDATE public.employees SET display_name = 'Employé fictif renommé' WHERE id = $1", [created!.id]);
    return created!.id;
  });

  const rows = await t.asUser(fixture.owner, (q) => q<{
    action: string; old_row: unknown; new_row: unknown; at: string;
  }>(`SELECT row_id, user_id::text, device_id::text, action, old_row, new_row, at::text
       FROM public.audit_log WHERE table_name = 'employees' AND row_id = $1 ORDER BY id`, [employee]));
  expect(rows.map((row) => row.action)).toEqual(['insert', 'update', 'update']);
  const masked = { id_number: '[masqué]', hourly_cost_centimes: '[masqué]', day_rate_centimes: '[masqué]' };
  for (const row of rows) {
    expect(row).toMatchObject({ row_id: employee, user_id: fixture.owner.userId, device_id: fixture.owner.deviceId });
    expect(Number.isFinite(Date.parse(row.at))).toBe(true);
    expect(row.new_row).toMatchObject(masked);
    if (row.action === 'update') expect(row.old_row).toMatchObject(masked);
  }
  for (const token of ['employeeEditor', 'employeeViewer'] as const) {
    const response = await app.inject({
      method: 'POST', url: '/v1/op/chatter.thread', headers: bearer(token),
      payload: { recordType: 'employee', recordId: employee, limit: 10 },
    });
    expect(response.statusCode).toBe(200);
    const items = response.json<{ data: { items: { kind: string; labelKey: string | null }[] } }>().data.items;
    expect(items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'created' })]));
    expect(response.body).not.toContain('TESTCIN');
    const tracking = items.filter((item) => item.kind === 'tracking');
    expect(tracking).toEqual([expect.objectContaining({
      labelKey: 'name', oldValue: 'Employé fictif', newValue: 'Employé fictif renommé',
    })]);
  }
});
