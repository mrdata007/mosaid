import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb, a: SeededCompany, b: SeededCompany;
beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Exports A');
  b = await seedCompany(t, 'Exports B');
});
afterAll(async () => {
  await t?.db.close();
});
const ctx = (c: SeededCompany, who: 'owner' | 'worker') => ({ companyId: c.companyId, userId: c.userIds[who] });
it('logs the real caller, time, parameters and count and confines audit reads to that company and audit.view', async () => {
  await t.asUser(ctx(a, 'worker'), (q) =>
    q("SELECT app.log_export('list','customers.list',$1,'csv','ar',3)", [{ filters: ['active'] }]),
  );
  const read = (c: SeededCompany, who: 'owner' | 'worker') =>
    t.asUser(ctx(c, who), (q) => q('SELECT * FROM public.export_log'));
  expect(await read(a, 'owner')).toEqual([
    expect.objectContaining({
      company_id: a.companyId,
      user_id: a.userIds.worker,
      created_at: expect.anything(),
      kind: 'list',
      target: 'customers.list',
      params: { filters: ['active'] },
      format: 'csv',
      lang: 'ar',
      row_count: 3,
    }),
  ]);
  expect(await read(a, 'worker')).toEqual([]);
  expect(await read(b, 'owner')).toEqual([]);
});
it('denies direct insert, update and delete even to a company owner', async () => {
  for (const sql of [
    'INSERT INTO public.export_log DEFAULT VALUES',
    'UPDATE public.export_log SET row_count = 0',
    'DELETE FROM public.export_log',
  ]) {
    await expect(t.asUser(ctx(a, 'owner'), (q) => q(sql))).rejects.toMatchObject({ code: '42501' });
  }
});
