import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { seedCompany, seedPartners } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';

let t: TestDb;
const staged = mkdtempSync(join(tmpdir(), 'mosaid-wave1-upgrade-'));
const stage = (name: string) => copyFileSync(join(MIGRATIONS_DIR, name), join(staged, name));

beforeAll(async () => {
  for (const name of readdirSync(MIGRATIONS_DIR)) {
    if (/^\d{4}_.*\.sql$/.test(name) && name.slice(0, 4) <= '0564') stage(name);
  }
  t = await createTestDb(staged);
});

afterAll(async () => {
  await t?.db.close();
  rmSync(staged, { recursive: true, force: true });
});

it('upgrades duplicate 0564 employee links and preserves existing quote and order lines', async () => {
  expect(await t.db.query('SELECT max(version) AS version FROM schema_migrations')).toEqual([{ version: '0564' }]);
  const co = await seedCompany(t, 'Atelier migration');
  const owner = { companyId: co.companyId, userId: co.userIds.owner, deviceId: co.deviceId };
  const member = { ...owner, userId: co.userIds.production };
  const save = async (payload: object) =>
    (await t.asUser(owner, (q) => q<{ id: string }>('SELECT app.save_employee($1::jsonb) AS id', [JSON.stringify(payload)])))[0]!.id;
  const employee = (name: string) => ({ display_name: name, face_photo_path: 'placeholder:face', user_id: member.userId });
  const original = await save(employee('Première fiche'));
  await save({ id: original, active: false });
  const second = await save(employee('Deuxième fiche'));
  await save({ id: original, active: true });
  const archived = await save({ ...employee('Fiche archivée'), active: false });
  // Make the age ordering explicit even on clocks with millisecond resolution.
  await t.db.query("UPDATE employees SET created_at = '2020-01-01' WHERE id = $1", [original]);
  const links = () => t.db.query<{ id: string; user_id: string | null; active: boolean }>(
    'SELECT id, user_id, active FROM employees WHERE company_id = $1 AND id = ANY($2::uuid[]) ORDER BY display_name',
    [co.companyId, [original, second, archived]]);
  expect((await links()).filter((e) => e.active && e.user_id === member.userId)).toHaveLength(2);

  const project = (await t.asUser(owner, q => q<{ id: string }>("SELECT app.create_project('Chantier', 'test/p.jpg') AS id")))[0]!.id;
  const logMoi = async () => (await t.asUser(member, q => q<{ id: string }>(
    "SELECT app.timesheet_log_once(gen_random_uuid(), NULL, $1, NULL, app.today(), 15, 'Moi') AS id", [project])))[0]!.id;
  const { customer } = await seedPartners(t, co);
  const oldQuote = (await t.asUser(owner, q => q<{ id: string }>('SELECT app.create_quote($1, $2::jsonb) AS id', [customer,
    JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 10000, vat_rate_bp: 2000 }])])))[0]!.id;
  const oldOrder = (await t.asUser(owner, q => q<{ id: string }>('SELECT app.confirm_quote($1) AS id', [oldQuote])))[0]!.id;

  stage('0565_small_dead_ends.sql');
  expect(await migrate(t.db, staged)).toEqual(['0565']);
  expect(await links()).toEqual([
    { id: second, user_id: null, active: true },
    { id: archived, user_id: member.userId, active: false },
    { id: original, user_id: member.userId, active: true },
  ]);
  const line = await logMoi();
  expect(await t.db.query('SELECT employee_id FROM timesheet_lines WHERE id = $1', [line])).toEqual([{ employee_id: original }]);
  expect(await t.db.query('SELECT id FROM employees WHERE company_id = $1 AND active AND user_id = $2',
    [co.companyId, member.userId])).toEqual([{ id: original }]);

  stage('0566_sales_line_price_source.sql');
  expect(await migrate(t.db, staged)).toEqual(['0566']);
  expect(await t.db.query('SELECT price_source FROM quote_lines WHERE quote_id = $1', [oldQuote])).toEqual([{ price_source: 'catalog' }]);
  expect(await t.db.query('SELECT price_source FROM sales_order_lines WHERE sales_order_id = $1', [oldOrder])).toEqual([{ price_source: 'catalog' }]);
});
