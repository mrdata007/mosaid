import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type SeededCompany, type Role } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let db: TestDb;
let a: SeededCompany;
let b: SeededCompany;
const as = (co: SeededCompany, role: Role = 'owner'): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
async function id(ctx: UserCtx, sql: string, params: unknown[]) {
  return (await db.asUser(ctx, q => q<{ id: string }>(sql, params)))[0]!.id;
}
beforeAll(async () => {
  db = await createTestDb();
  a = await seedCompany(db, 'Contacts A');
  b = await seedCompany(db, 'Contacts B');
  await db.db.exec(readFileSync(new URL('../migrations/1555_contact_phone_once.sql', import.meta.url), 'utf8'));
}, 600_000);
afterAll(async () => { await db?.db.close(); });

it.each(['customer', 'supplier'] as const)('guards and replays only the approved %s phone', async kind => {
  const key = randomUUID();
  const create = (co: SeededCompany) => id(as(co),
    `SELECT app.create_${kind}('Atlas', 'ph/demo', '{}'::jsonb) AS id`, []);
  const partner = await create(a);
  const edit = (ctx: UserCtx, event: string | null, phone = '0612345678', previous: string | null = null,
    target = partner, name = 'Atlas') => id(ctx, 'SELECT app.contact_phone_once($1,$2,$3,$4,$5,$6) AS id',
    [event, kind, target, name, previous, phone]);
  const read = () => db.asUser(as(a), q => q<{ name: string; phone: string | null; legal_rev: number; active: boolean }>(
    `SELECT name, phone, legal_rev, active FROM public.${kind}s WHERE id=$1`, [partner]));
  const before = (await read())[0]!;
  await expect(edit(as(b), key)).rejects.toThrow('not_found');
  await expect(edit(as(a, 'worker'), key)).rejects.toThrow('forbidden_role');
  await expect(edit(as(a), null)).rejects.toThrow('invalid_event');
  await expect(edit(as(a), key, '0612345678', null, partner, 'Changed')).rejects.toThrow('invalid_transition');
  for (const bad of ['', 'abc', '1234', '0612345678 0712345678'])
    await expect(edit(as(a), key, bad)).rejects.toThrow('invalid_event');
  expect(await read()).toEqual([before]);
  expect(await edit(as(a), key)).toBe(partner);
  expect(await read()).toEqual([{ ...before, phone: '0612345678' }]);
  await expect(edit(as(a), key, '0712345678')).rejects.toThrow('invalid_event');
  await expect(edit(as(a, 'admin'), key)).rejects.toThrow('invalid_event');
  await expect(edit(as(a), randomUUID(), '0712345678')).rejects.toThrow('invalid_transition');
  expect(await edit(as(a), randomUUID(), '+212712345678', '0612345678')).toBe(partner);
  expect(await edit(as(a), key)).toBe(partner);
  expect(await read()).toEqual([{ ...before, phone: '+212712345678' }]);
  const other = await create(b);
  expect(await edit(as(b), key, '0522000000', null, other)).toBe(other);
  await db.asUser(as(a), q => q(`SELECT app.update_${kind}($1, '{"active":false}'::jsonb)`, [partner]));
  await expect(edit(as(a), randomUUID(), '0612345678', '+212712345678')).rejects.toThrow('not_found');
});
