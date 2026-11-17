// Plan 4 Task 5 (0040): the files table (photos) — written only by app.register_file (idempotent on
// the id), read under RLS: company AND (catalog / material for every member, document only with
// purchases.view, sales.view or expenses.view).
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let shopUser = '';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ctx = (c: SeededCompany, r: Role): UserCtx => ({ userId: c.userIds[r], companyId: c.companyId });
const register = (c: UserCtx, id: string, kind: string, mime = 'image/jpeg', bytes = 1000, hash = sha('a')) =>
  t.asUser(c, (q) => q<{ id: string }>('SELECT app.register_file($1, $2, $3, $4, $5)::text AS id', [id, kind, mime, bytes, hash]));
const visible = async (c: UserCtx, id: string) =>
  (await t.asUser(c, (q) => q('SELECT id FROM files WHERE id = $1', [id]))).length === 1;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop A', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
  });
});

afterAll(async () => {
  await t.db.close();
});

describe('0040 files: register_file', () => {
  it('any member registers; same id + same hash again -> same id, one row; other hash / other company -> invalid_event', async () => {
    const id = randomUUID();
    expect(await register(ctx(A, 'worker'), id, 'material')).toEqual([{ id }]);
    expect(await register(ctx(A, 'worker'), id, 'material')).toEqual([{ id }]);
    const rows = await t.asAdmin((q) => q<{ company_id: string; created_by: string }>('SELECT company_id::text, created_by::text FROM files WHERE id = $1', [id]));
    expect(rows).toEqual([{ company_id: A.companyId, created_by: A.userIds.worker }]);
    await expect(register(ctx(A, 'worker'), id, 'material', 'image/jpeg', 1000, sha('b'))).rejects.toThrow('invalid_event');
    await expect(register(ctx(A, 'worker'), id, 'catalog')).rejects.toThrow('invalid_event');
    await expect(register(ctx(B, 'owner'), id, 'material')).rejects.toThrow('invalid_event');
  });

  it('bad kind, mime, size or hash -> invalid_event; a PDF only as a document', async () => {
    const w = ctx(A, 'worker');
    await expect(register(w, randomUUID(), 'avatar')).rejects.toThrow('invalid_event');
    await expect(register(w, randomUUID(), 'catalog', 'image/gif')).rejects.toThrow('invalid_event');
    await expect(register(w, randomUUID(), 'catalog', 'image/jpeg', 0)).rejects.toThrow('invalid_event');
    await expect(register(w, randomUUID(), 'catalog', 'image/jpeg', 5 * 1024 * 1024 + 1)).rejects.toThrow('invalid_event');
    await expect(register(w, randomUUID(), 'catalog', 'image/jpeg', 10, 'not-a-hash')).rejects.toThrow('invalid_event');
    await expect(register(w, randomUUID(), 'catalog', 'application/pdf')).rejects.toThrow('invalid_event');
    const pdf = randomUUID();
    expect(await register(ctx(A, 'achats'), pdf, 'document', 'application/pdf')).toEqual([{ id: pdf }]);
  });

  it('app_user cannot write the table directly; no company context -> not_member', async () => {
    await expect(
      t.asUser(ctx(A, 'owner'), (q) =>
        q(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'catalog', 'image/png', 1, $3, $4)`, [
          randomUUID(),
          A.companyId,
          sha('x'),
          A.userIds.owner,
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(register({ userId: A.userIds.owner, companyId: B.companyId }, randomUUID(), 'catalog')).rejects.toThrow('not_member');
  });
});

describe('0040 files: who sees what (RLS)', () => {
  let catalog = '';
  let material = '';
  let document = '';

  beforeAll(async () => {
    catalog = randomUUID();
    material = randomUUID();
    document = randomUUID();
    await register(ctx(A, 'office'), catalog, 'catalog', 'image/png');
    await register({ userId: shopUser, companyId: A.companyId }, material, 'material', 'image/webp');
    await register({ userId: shopUser, companyId: A.companyId }, document, 'document');
  });

  it('every member of A sees catalog and material files, the shop account included; B sees none', async () => {
    for (const c of [ctx(A, 'worker'), ctx(A, 'rh'), { userId: shopUser, companyId: A.companyId }]) {
      expect(await visible(c, catalog)).toBe(true);
      expect(await visible(c, material)).toBe(true);
    }
    for (const id of [catalog, material, document]) expect(await visible(ctx(B, 'owner'), id)).toBe(false);
  });

  it('a document needs purchases.view, sales.view or expenses.view (the shop phone that sent it cannot read it back)', async () => {
    for (const r of ['owner', 'achats', 'ventes', 'finance', 'admin'] as const) expect([r, await visible(ctx(A, r), document)]).toEqual([r, true]);
    for (const r of ['worker', 'rh', 'magasin', 'production', 'driver'] as const) expect([r, await visible(ctx(A, r), document)]).toEqual([r, false]);
    expect(await visible({ userId: shopUser, companyId: A.companyId }, document)).toBe(false);
  });
});
