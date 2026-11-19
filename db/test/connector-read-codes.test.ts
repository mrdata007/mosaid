// 0161 (MCP plan M2): tenders.view is connector-safe (the read tool "marches"); its write codes and
// projects.manage stay refused through a connector; phone sessions unchanged.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../src/permissions.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
const connector: Partial<Record<Role, string>> = {};
const ctx = (role: Role, deviceId?: string): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId, ...(deviceId ? { deviceId } : {}) });
const has = (c: UserCtx, code: string) => t.asUser(c, (q) => q<{ ok: boolean }>('SELECT app.has_permission($1) AS ok', [code])).then((r) => r[0]!.ok);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier 0161');
  await t.asAdmin(async (q) => {
    for (const role of ['owner', 'admin', 'checker', 'magasin'] as const) {
      const d = await q<{ id: string }>(
        `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind) VALUES ($1, 'Claude — x', $2, $2, 'connector') RETURNING id::text AS id`,
        [A.companyId, A.userIds[role]],
      );
      connector[role] = d[0]!.id;
    }
  });
});

afterAll(async () => {
  await t.db.close();
});

describe('0161 connector read codes', () => {
  it('the catalogue row: tenders.view connector-safe; tenders.manage / submit and projects.manage not', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ code: string; connector_safe: boolean }>(
        `SELECT code, connector_safe FROM permissions WHERE code IN ('tenders.view', 'tenders.manage', 'tenders.submit', 'projects.manage') ORDER BY code`,
      ),
    );
    expect(Object.fromEntries(rows.map((r) => [r.code, r.connector_safe]))).toEqual({
      'projects.manage': false,
      'tenders.manage': false,
      'tenders.submit': false,
      'tenders.view': true,
    });
    expect(PERMISSIONS.find((p) => p.code === 'tenders.view')?.connectorSafe).toBe(true);
  });

  it('through a connector: owner and a holder (checker) read tenders, a non-holder (magasin) does not; tenders.manage refused even for the owner', async () => {
    expect(await has(ctx('owner', connector.owner), 'tenders.view')).toBe(true);
    expect(await has(ctx('checker', connector.checker), 'tenders.view')).toBe(true);
    expect(await has(ctx('magasin', connector.magasin), 'tenders.view')).toBe(false);
    expect(await has(ctx('owner', connector.owner), 'tenders.manage')).toBe(false);
    expect(await has(ctx('admin', connector.admin), 'tenders.manage')).toBe(false);
    expect(await has(ctx('owner', connector.owner), 'projects.manage')).toBe(false);
  });

  it('a tender write through a connector is still refused by the database', async () => {
    await expect(
      t.asUser(ctx('owner', connector.owner), (q) =>
        q(`SELECT app.tender_create_once($1, $2::jsonb)`, [randomUUID(), JSON.stringify({ reference: 'AO 1', buyerName: 'Commune', object: 'Objet', nature: 'travaux' })]),
      ),
    ).rejects.toThrow(/forbidden_role/);
  });

  it('phone sessions unchanged: admin holds tenders.manage on the seeded phone', async () => {
    expect(await has(ctx('admin', A.deviceId), 'tenders.manage')).toBe(true);
    expect(await has(ctx('magasin', A.deviceId), 'tenders.view')).toBe(false);
  });
});
