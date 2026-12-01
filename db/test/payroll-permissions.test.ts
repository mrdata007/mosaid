import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';

let t: TestDb;
let existing: SeededCompany;
let fresh: SeededCompany;
let connector: string;
const codes = ['payroll.check', 'payroll.declare', 'payroll.pay', 'payroll.post', 'payroll.prepare', 'payroll.view'];

beforeAll(async () => {
  const beforePayroll = await mkdtemp(join(tmpdir(), 'mosaid-payroll-upgrade-'));
  try {
    const older = (await readdir(MIGRATIONS_DIR)).filter((name) => /^\d{4}_.*\.sql$/.test(name) && name < '0950');
    for (const name of older) await copyFile(join(MIGRATIONS_DIR, name), join(beforePayroll, name));
    t = await createTestDb(beforePayroll);
    existing = await seedCompany(t, 'Société fictive existante');
  } finally {
    await rm(beforePayroll, { recursive: true, force: true });
  }
  await migrate(t.db, MIGRATIONS_DIR);
  fresh = await seedCompany(t, 'Société fictive nouvelle');
  const [device] = await t.asAdmin((q) => q<{ id: string }>(
    `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind)
     VALUES ($1, 'Connecteur de test', $2, $2, 'connector') RETURNING id::text AS id`,
    [fresh.companyId, fresh.userIds.owner],
  ));
  connector = device!.id;
}, 240_000);

afterAll(async () => { await t?.db.close(); });

function as(company: SeededCompany, role: Role, deviceId = company.deviceId) {
  return { userId: company.userIds[role], companyId: company.companyId, deviceId };
}

const rights = (company: SeededCompany, role: Role, deviceId = company.deviceId) =>
  t.asUser(as(company, role, deviceId), (q) => q<{ code: string }>(
    'SELECT code FROM unnest($1::text[]) AS code WHERE app.has_permission(code) ORDER BY code', [codes],
  )).then((rows) => rows.map((r) => r.code));

it('declares six payroll codes with their prerequisites and denies all six to shared shop phones and connectors', async () => {
  const rows = await t.asAdmin((q) => q<{ code: string; requires: string[]; shop_safe: boolean; connector_safe: boolean }>(
    "SELECT code, requires, shop_safe, connector_safe FROM permissions WHERE code LIKE 'payroll.%' ORDER BY code",
  ));
  expect(rows.map((r) => r.code)).toEqual(codes);
  expect(rows.every((r) => !r.shop_safe && !r.connector_safe)).toBe(true);
  expect(Object.fromEntries(rows.map((r) => [r.code, [...r.requires].sort()]))).toEqual({
    'payroll.check': ['payroll.view'],
    'payroll.declare': ['payroll.view'],
    'payroll.pay': ['payroll.view'],
    'payroll.post': ['payroll.view'],
    'payroll.prepare': ['employees.edit', 'payroll.view', 'wages.edit'],
    'payroll.view': ['wages.view'],
  });
});

it('preserves installed roles during upgrade and gives only new RH templates four payroll rights', async () => {
  expect(await rights(existing, 'owner')).toEqual(codes);
  expect(await rights(existing, 'rh')).toEqual([]);
  expect(await rights(fresh, 'owner')).toEqual(codes);
  expect(await rights(fresh, 'rh')).toEqual(['payroll.declare', 'payroll.pay', 'payroll.prepare', 'payroll.view']);
  for (const role of ['admin', 'finance', 'comptable_lecture', 'worker'] as const) {
    expect(await rights(fresh, role)).toEqual([]);
  }
});

// 0972 (Ali, 2026-12-01): payroll follows the plan. Both seeded companies are on Marches, so payroll starts ON for
// each of them (was: off until the owner opted in); the owner's switch now records an opt-out, still per company.
it('starts on for every Marches company and only the owner may change the current company switch', async () => {
  const owner = as(existing, 'owner');
  const enabled = (company: SeededCompany) =>
    t.asUser(as(company, 'owner'), (q) => q('SELECT app.payroll_enabled() AS enabled'));
  expect(await enabled(existing)).toEqual([{ enabled: true }]);
  expect(await enabled(fresh)).toEqual([{ enabled: true }]);
  await t.asUser(owner, (q) => q('SELECT app.require_payroll_enabled()'));
  for (const role of ['admin', 'rh', 'worker'] as const) {
    await expect(t.asUser(as(existing, role), (q) => q('SELECT app.set_payroll_enabled(false)'))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(as(existing, role), (q) => q('SELECT app.set_payroll_enabled(true)'))).rejects.toThrow('forbidden_role');
  }
  await expect(t.asUser(owner, (q) => q('SELECT app.set_payroll_enabled(NULL)'))).rejects.toThrow('invalid_event');
  for (const column of ['payroll_enabled', 'payroll_opt_out']) {
    await expect(t.asUser(owner, (q) => q(`UPDATE companies SET ${column} = true WHERE id = $1`, [existing.companyId])))
      .rejects.toMatchObject({ code: '42501' });
  }
  await t.asUser(owner, (q) => q('SELECT app.set_payroll_enabled(false)'));
  expect(await enabled(existing)).toEqual([{ enabled: false }]);
  expect(await enabled(fresh)).toEqual([{ enabled: true }]);
  await expect(t.asUser(owner, (q) => q('SELECT app.require_payroll_enabled()'))).rejects.toThrow('forbidden_role');
  await t.asUser(owner, (q) => q('SELECT app.set_payroll_enabled(true)'));
  expect(await enabled(existing)).toEqual([{ enabled: true }]);
  await t.asUser(owner, (q) => q('SELECT app.require_payroll_enabled()'));
});

it('blocks a connector owner and an AI call on the owner web session, independent of the company switch', async () => {
  const owner = as(fresh, 'owner');
  const aiDevice = as(fresh, 'owner', connector);
  await t.asUser(owner, (q) => q('SELECT app.set_payroll_enabled(true)'));
  expect(await rights(fresh, 'owner', connector)).toEqual([]);
  for (const sql of ['SELECT app._payroll_wall()', 'SELECT app.require_payroll_enabled()', 'SELECT app.set_payroll_enabled(false)']) {
    await expect(t.asUser(aiDevice, (q) => q(sql))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(owner, async (q) => {
      await q("SELECT set_config('app.ai_channel', '1', true)");
      return q(sql);
    })).rejects.toThrow('forbidden_role');
  }
  await t.asUser(owner, (q) => q('SELECT app.require_payroll_enabled()'));
});
