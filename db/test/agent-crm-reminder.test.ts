import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { seedCompany, type SeededCompany, type Role } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let db: TestDb;
let a: SeededCompany;
let b: SeededCompany;
let card: string;
let reminder: string;
const as = (co: SeededCompany, role: Role = 'owner'): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
async function id(ctx: UserCtx, sql: string, params: unknown[]) {
  return (await db.asUser(ctx, q => q<{ id: string }>(sql, params)))[0]!.id;
}
const kind = (co: SeededCompany, key: string) => id(as(co),
  'SELECT id FROM app.list_activity_types() WHERE key=$1', [key]);
const create = (ctx: UserCtx, event: string | null, type = reminder, days = 1) => id(ctx,
  'SELECT app.crm_reminder_once($1,$2,$3,app.today()+$4::integer) AS id', [event, card, type, days]);

beforeAll(async () => {
  db = await createTestDb();
  a = await seedCompany(db, 'CRM A');
  b = await seedCompany(db, 'CRM B');
  card = await id(as(a), "SELECT app.opportunity_create_once($1, 'Cuisine', NULL, '{}'::jsonb) AS id", [randomUUID()]);
  reminder = await kind(a, 'reminder');
}, 600_000);
afterAll(async () => { await db?.db.close(); });

it('keeps one self-assigned reminder across direct migration and event replay', async () => {
  const key = randomUUID();
  const saved = await create(as(a), key);
  await db.db.exec(readFileSync(new URL('../migrations/1554_crm_reminder_once.sql', import.meta.url), 'utf8'));
  expect(await create(as(a), key)).toBe(saved);
  await expect(create(as(a), key, reminder, 2)).rejects.toThrow('invalid_event');
  await expect(create(as(a, 'admin'), key)).rejects.toThrow('invalid_event');
  expect(await db.asAdmin(q => q(
    'SELECT id, record_id, assigned_user_id, created_by, state, note, summary FROM record_activities WHERE company_id=$1 AND client_event_id=$2',
    [a.companyId, key],
  ))).toEqual([{ id: saved, record_id: card, assigned_user_id: a.userIds.owner, created_by: a.userIds.owner,
    state: 'planned', note: '', summary: '' }]);
});

it('rejects other companies, missing rights, wrong activity types and invalid dates', async () => {
  await expect(create(as(b), randomUUID(), await kind(b, 'reminder'))).rejects.toThrow('not_found');
  await expect(create(as(a, 'worker'), randomUUID())).rejects.toThrow('forbidden_role');
  await expect(create(as(a), randomUUID(), await kind(a, 'call'))).rejects.toThrow('not_found');
  await expect(create(as(a), randomUUID(), await kind(b, 'reminder'))).rejects.toThrow('not_found');
  await expect(create(as(a), null)).rejects.toThrow('invalid_event');
  for (const days of [-1, 1900]) await expect(create(as(a), randomUUID(), reminder, days)).rejects.toThrow('invalid_date');
});

it('does not adopt an earlier activities.plan event or schedule on an archived opportunity', async () => {
  const key = randomUUID();
  await id(as(a), "SELECT app.plan_activity('opportunity',$1,$2,'Other','',app.today(),$3,$4) AS id",
    [card, reminder, a.userIds.owner, key]);
  await expect(create(as(a), key)).rejects.toThrow('invalid_event');
  await db.asAdmin(q => q('UPDATE opportunities SET archived=true WHERE company_id=$1 AND id=$2', [a.companyId, card]));
  await expect(create(as(a), randomUUID())).rejects.toThrow('invalid_transition');
});
