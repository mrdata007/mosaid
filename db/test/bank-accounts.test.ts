import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let a: SeededCompany;
let b: SeededCompany;
let keyA: string;
let keyB: string;

const owner = (c: SeededCompany): UserCtx => ({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId });
const query = <T>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (q) => q<T>(sql, args));
const wrapped = 'test:' + Buffer.alloc(60, 65).toString('base64');
const encrypted = Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, 70)]);
const fingerprint = 'f'.repeat(64);

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Essai banque A');
  b = await seedCompany(t, 'Essai banque B');
  // Fake wrapped-key shape only. The HTTP test uses the real crypto with fake keys.
  keyA = randomUUID();
  keyB = randomUUID();
  await t.asAdmin(async (q) => {
    await q('INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES ($1, $2, $3), ($4, $5, $3)',
      [keyA, a.companyId, wrapped, keyB, b.companyId]);
  });
});
afterAll(async () => {
  await t?.db.close();
});

const addSql = 'SELECT app.bank_account_add_once($1, $2, $3, $4, $5, $6, $7, $8)::text AS id';
const addArgs = (id: string, key: string, label: string, event = randomUUID()) =>
  [event, id, label, 'Banque fictive', key, encrypted, '6789', fingerprint];
const add = (company: SeededCompany, key: string, label: string) => {
  const id = randomUUID();
  return query<{ id: string }>(owner(company), addSql, addArgs(id, key, label)).then(([r]) => r!.id);
};
const list = (ctx: UserCtx) => query<Record<string, unknown>>(ctx, 'SELECT * FROM app.bank_accounts_list()');
const setDefault = (ctx: UserCtx, id: string, event = randomUUID()) =>
  query<{ id: string }>(ctx, 'SELECT app.bank_account_set_default_once($1, $2)::text AS id', [event, id]);
const deactivate = (ctx: UserCtx, id: string, event = randomUUID()) =>
  query<{ id: string }>(ctx, 'SELECT app.bank_account_deactivate_once($1, $2)::text AS id', [event, id]);

it('keeps one active default per company and retains a deactivated row', async () => {
  const first = await add(a, keyA, 'Compte fictif 1');
  const second = await add(a, keyA, 'Compte fictif 2');
  const other = await add(b, keyB, 'Compte fictif B');
  const event = randomUUID();
  await setDefault(owner(a), first, event);
  await expect(setDefault(owner(a), first, event)).resolves.toEqual([{ id: first }]);
  await expect(setDefault(owner(a), second, event)).rejects.toThrow('invalid_event');
  await setDefault(owner(a), second);
  await setDefault(owner(b), other);

  const own = await list(owner(a));
  expect(own.filter((row) => row.is_default)).toEqual([
    { id: second, label: 'Compte fictif 2', bank_name: 'Banque fictive', rib_last4: '6789', is_default: true, active: true },
  ]);
  expect((await list(owner(b))).map((row) => row.id)).toEqual([other]);
  await expect(setDefault(owner(b), second)).rejects.toThrow('not_found');
  const remove = randomUUID();
  await deactivate(owner(a), second, remove);
  await expect(deactivate(owner(a), second, remove)).resolves.toEqual([{ id: second }]);
  expect((await list(owner(a))).find((row) => row.id === second)).toMatchObject({ active: false, is_default: false });
  await expect(setDefault(owner(a), second)).rejects.toThrow('not_found');
});

it('guards list, writes and internal key access with cash.manage, and grants no direct table access', async () => {
  const worker = { ...owner(a), userId: a.userIds.worker };
  const id = randomUUID();
  for (const [sql, params] of [
    ['SELECT * FROM app.bank_accounts_list()', []],
    ['SELECT * FROM app.bank_account_key($1, $2)', [randomUUID(), wrapped]],
    [addSql, addArgs(id, keyA, 'Refus')],
    ['SELECT app.bank_account_edit_once($1, $2, $3, $4, NULL, NULL, NULL, NULL)', [randomUUID(), id, 'Refus', 'Banque fictive']],
    ['SELECT app.bank_account_deactivate_once($1, $2)', [randomUUID(), id]],
    ['SELECT app.bank_account_set_default_once($1, $2)', [randomUUID(), id]],
  ] as const) {
    await expect(query(worker, sql, [...params])).rejects.toThrow('forbidden_role');
  }
  for (const sql of ['SELECT rib_enc FROM public.bank_accounts', 'SELECT wrapped_key FROM public.company_file_keys', 'DELETE FROM public.bank_accounts']) {
    await expect(query(owner(a), sql)).rejects.toMatchObject({ code: '42501' });
  }
  const keys = await query(owner(a), 'SELECT key_id::text, company_id::text FROM app.bank_account_key($1, $2)', [randomUUID(), wrapped]);
  expect(keys).toEqual([{ key_id: keyA, company_id: a.companyId }]);
  await expect(query(owner(a), addSql, addArgs(id, keyB, 'Autre société'))).rejects.toMatchObject({ code: '23503' });
});

it('protects the default invariant and prevents administrative delete', async () => {
  const first = await add(a, keyA, 'Premier défaut');
  const second = await add(a, keyA, 'Deuxième défaut');
  await setDefault(owner(a), first);
  await expect(t.asAdmin((q) => q('UPDATE public.bank_accounts SET is_default = true WHERE id = $1', [second])))
    .rejects.toMatchObject({ code: '23505' });
  await expect(t.asAdmin((q) => q('DELETE FROM public.bank_accounts WHERE id = $1', [first])))
    .rejects.toThrow('immutable_row');
});

it.skipIf(!process.env.TEST_DATABASE_URL)('serializes concurrent switches and replays the first result without switching again', async () => {
  const original = await add(a, keyA, 'Défaut initial');
  await setDefault(owner(a), original);
  const targets = [
    { id: await add(a, keyA, 'Défaut concurrent 1'), event: randomUUID() },
    { id: await add(a, keyA, 'Défaut concurrent 2'), event: randomUUID() },
  ];
  const connections: Db[] = [];
  try {
    for (const _ of targets) connections.push(await openPg(t.url!));
    await Promise.all(connections.map(async (conn) => {
      await conn.exec('BEGIN');
      await conn.exec('SET LOCAL ROLE app_user');
      await conn.query(
        `SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`,
        [a.userIds.owner, a.companyId],
      );
    }));
    const results = await Promise.allSettled(connections.map(async (conn, index) => {
      const { event, id } = targets[index]!;
      try {
        const [row] = await conn.query<{ id: string }>(
          'SELECT app.bank_account_set_default_once($1, $2)::text AS id', [event, id],
        );
        await conn.exec('COMMIT');
        return row!.id;
      } catch (err) {
        await conn.exec('ROLLBACK');
        throw err;
      }
    }));
    expect(results).toEqual(targets.map(({ id }) => ({ status: 'fulfilled', value: id })));
    const defaults = (await list(owner(a))).filter((row) => row.is_default);
    expect(defaults).toHaveLength(1);
    const winner = defaults[0]!.id;
    const older = targets.find(({ id }) => id !== winner)!;
    await expect(setDefault(owner(a), older.id, older.event)).resolves.toEqual([{ id: older.id }]);
    expect((await list(owner(a))).filter((row) => row.is_default)).toEqual(defaults);
  } finally {
    await Promise.all(connections.map((conn) => conn.close()));
  }
});
