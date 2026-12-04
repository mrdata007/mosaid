// 0098 (MCP plan M1): the database lock of an AI connector session.
//   - for EVERY template role: through a connector device, has_permission(code) = the role holds it AND
//     the code is connector-safe (owner included); require_permission raises forbidden_role for the rest;
//     my_permissions is filtered the same way; is_owner is false;
//   - the same people on their phone / browser device: unchanged (role's codes, owner = every code);
//   - device kind: connector rows never take a device secret; kind only moves phone -> web | shop;
//   - company switches are owner-only (a connector owner is refused); the AI log is ai_log.view only.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, PERMISSION_CODES, TEMPLATE_ROLES } from '../src/permissions.js';
import { ROLES, seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
/** A connector device per role of A. */
const connector: Partial<Record<Role, string>> = {};

const SAFE = new Set(PERMISSIONS.filter((p) => p.connectorSafe).map((p) => p.code));
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const ctx = (role: Role, deviceId?: string): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId, ...(deviceId ? { deviceId } : {}) });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  await t.asAdmin(async (q) => {
    for (const role of ROLES) {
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

describe('connector_safe catalogue', () => {
  it('the safe list: reads + sales.manage / purchases.manage / draft codes; never a post, a payment, stock, people, company, connectors.link', () => {
    expect([...SAFE].sort()).toEqual(
      [
        'cash.view',
        'costs.view',
        'drive.view',
        'expenses.view',
        'numbering.view',
        'partners.view',
        'payments.view',
        // 1300: a draft code (a PROPOSED customer payment; payments.record stays refused, confirm needs it + PIN)
        'payments.propose',
        'purchase_prices.view',
        'purchases.draft',
        'purchases.manage',
        'purchases.view',
        'sale_prices.view',
        'sales.manage',
        'sales.view',
        // 0145: reading the pipeline
        'crm.view',
        'crm.view_all',
        'site_requests.draft',
        'sites.view',
        'sites.view_all',
        'stock.view_movements',
        'stock_value.view',
        'supplier_payments.view',
        'tenders.view', // 0161 (MCP M2: the marches read tool)
        'vat.view',
      ].sort(),
    );
    for (const c of PERMISSION_CODES) {
      if (/\.(post|record|edit|confirm|correct)$/.test(c) || /^(wages|employees|users|company|connectors)\./.test(c) || c === 'cash.manage') {
        expect([c, SAFE.has(c)]).toEqual([c, false]);
      }
    }
    expect(PERMISSIONS.find((p) => p.code === 'connectors.link')).toEqual({ code: 'connectors.link', requires: [], shopSafe: false, connectorSafe: false });
    for (const role of ROLES.filter((r) => r !== 'owner')) expect([role, TEMPLATE_ROLES[role].includes('connectors.link')]).toEqual([role, false]);
  });
});

describe('every template role through a connector device', () => {
  for (const role of ROLES) {
    it(`${role}: has_permission = held AND connector-safe; require_permission refuses the rest; my_permissions filtered; is_owner false`, async () => {
      const held = new Set(TEMPLATE_ROLES[role]);
      const got = await t.asUser(ctx(role, connector[role]), (q) =>
        q<{ code: string; ok: boolean }>('SELECT p.code, app.has_permission(p.code) AS ok FROM permissions p ORDER BY p.code'),
      );
      const want = PERMISSION_CODES.map((c) => ({ code: c, ok: held.has(c) && SAFE.has(c) })).sort((a, b) => (a.code < b.code ? -1 : 1));
      // Sorted here: Postgres 16's collation orders '_' and '.' unlike PGlite / JS.
      expect([...got].sort((a, b) => (a.code < b.code ? -1 : 1))).toEqual(want);
      for (const c of PERMISSION_CODES.filter((x) => !SAFE.has(x))) {
        await expect(t.asUser(ctx(role, connector[role]), (q) => q('SELECT app.require_permission($1)', [c])), `${role} ${c}`).rejects.toThrow(/forbidden_role/);
      }
      const mine = await t.asUser(ctx(role, connector[role]), (q) => q<{ p: string[] }>('SELECT app.my_permissions() AS p'));
      expect(mine[0]!.p).toEqual(want.filter((w) => w.ok).map((w) => w.code).sort());
      const owner = await t.asUser(ctx(role, connector[role]), (q) => q<{ o: boolean; c: boolean }>('SELECT app.is_owner() AS o, app.is_connector() AS c'));
      expect(owner[0]).toEqual({ o: false, c: true });
    });

    it(`${role}: on the seeded phone device and with no device, unchanged (the role's codes; owner every code)`, async () => {
      const held = new Set(TEMPLATE_ROLES[role]);
      for (const deviceId of [A.deviceId, undefined]) {
        const got = await t.asUser(ctx(role, deviceId), (q) =>
          q<{ code: string; ok: boolean }>('SELECT p.code, app.has_permission(p.code) AS ok FROM permissions p ORDER BY p.code'),
        );
        expect(got.filter((g) => g.ok).map((g) => g.code).sort()).toEqual([...held].sort());
        const o = await t.asUser(ctx(role, deviceId), (q) => q<{ o: boolean }>('SELECT app.is_owner() AS o'));
        expect(o[0]!.o).toBe(role === 'owner');
      }
    });
  }

  it('owner through a connector: owner-only functions refuse (devices, people, roles, company switches)', async () => {
    const c = ctx('owner', connector.owner);
    for (const sql of [
      'SELECT * FROM app.list_devices()',
      'SELECT * FROM app.list_members()',
      `SELECT app.set_ai_connectors(true, ARRAY['claude'], 'v1')`,
      'SELECT app.set_ai_drafts(true)',
      'SELECT app.set_company_lock_confirmed_orders(true)',
    ]) {
      await expect(t.asUser(c, (q) => q(sql)), sql).rejects.toThrow(/forbidden_role/);
    }
    // A connector cannot cut connections through "Mes connexions IA" either.
    await expect(t.asUser(c, (q) => q('SELECT app.revoke_my_ai_connection($1)', [connector.owner]))).rejects.toThrow(/forbidden_role/);
  });
});

describe('Drive: no owner shortcut through a connector (review M1)', () => {
  it('owner phone: write everywhere; owner connector: the normal path (no rule -> read, a rule without the owner role -> none)', async () => {
    const owner = ctx('owner', A.deviceId);
    const via = ctx('owner', connector.owner);
    const folder = (
      await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.drive_save_folder_once(gen_random_uuid(), NULL, NULL, 'Probe IA', '', 0)::text AS id`))
    )[0]!.id;
    const level = (c: UserCtx) => t.asUser(c, (q) => q<{ l: string }>('SELECT app.drive_level($1) AS l', [folder])).then((r) => r[0]!.l);
    expect(await level(owner)).toBe('write');
    expect(await level(via)).toBe('read');
    await t.asUser(owner, (q) => q('SELECT app.drive_set_folder_access($1, $2::jsonb)', [folder, JSON.stringify([{ role_id: A.roleIds.ventes, level: 'write' }])]));
    expect(await level(owner)).toBe('write');
    expect(await level(via)).toBe('none');
  });
});

describe('device kind (0098)', () => {
  it('a connector device never takes a device secret; kind never moves back or to connector', async () => {
    await expect(
      t.asAdmin((q) => q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false)`, [connector.ventes, sha(randomUUID())])),
    ).rejects.toThrow(/invalid_event/);
    const phone = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by) VALUES ($1, 'p', $2, $2) RETURNING id::text AS id, kind`, [
        A.companyId,
        A.userIds.ventes,
      ]),
    );
    const id = phone[0]!.id;
    await expect(t.asAdmin((q) => q(`UPDATE enrolled_devices SET kind = 'connector' WHERE id = $1`, [id]))).rejects.toThrow(/immutable_row/);
    await t.asAdmin((q) => q(`UPDATE enrolled_devices SET kind = 'web' WHERE id = $1`, [id]));
    await expect(t.asAdmin((q) => q(`UPDATE enrolled_devices SET kind = 'phone' WHERE id = $1`, [id]))).rejects.toThrow(/immutable_row/);
    // A shop secret marks its device 'shop'.
    const shop = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by) VALUES ($1, 's', $2, $2) RETURNING id::text AS id`, [
        A.companyId,
        A.userIds.worker,
      ]),
    );
    await t.asAdmin((q) => q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, true)`, [shop[0]!.id, sha(randomUUID())]));
    const k = await t.asAdmin((q) => q<{ kind: string }>('SELECT kind FROM enrolled_devices WHERE id = $1', [shop[0]!.id]));
    expect(k[0]!.kind).toBe('shop');
  });
});

describe('switches and the AI log', () => {
  it('owner (phone) turns connectors on with vendors + consent; others refused; bad input refused', async () => {
    const owner = ctx('owner', A.deviceId);
    await expect(t.asUser(ctx('admin', A.deviceId), (q) => q(`SELECT app.set_ai_connectors(true, ARRAY['claude'], 'v1')`))).rejects.toThrow(/forbidden_role/);
    await expect(t.asUser(owner, (q) => q(`SELECT app.set_ai_connectors(true, ARRAY[]::text[], 'v1')`))).rejects.toThrow(/invalid_event/);
    await expect(t.asUser(owner, (q) => q(`SELECT app.set_ai_connectors(true, ARRAY['cursor'], 'v1')`))).rejects.toThrow(/invalid_event/);
    await expect(t.asUser(owner, (q) => q(`SELECT app.set_ai_connectors(true, ARRAY['claude'], ' ')`))).rejects.toThrow(/invalid_event/);
    await t.asUser(owner, (q) => q(`SELECT app.set_ai_connectors(true, ARRAY['chatgpt', 'claude', 'claude'], 'cgu-ia-v1')`));
    await expect(t.asUser(ctx('worker', A.deviceId), (q) => q('SELECT * FROM app.ai_connector_settings()'))).rejects.toThrow(/forbidden_role/);
    const s = await t.asUser(owner, (q) => q<Record<string, unknown>>('SELECT * FROM app.ai_connector_settings()'));
    expect(s[0]).toMatchObject({ connectors_allowed: true, drafts_allowed: false, vendors: ['chatgpt', 'claude'], consent_version: 'cgu-ia-v1' });
    await t.asUser(owner, (q) => q('SELECT app.set_ai_connectors(false, NULL, NULL)'));
    const off = await t.asUser(owner, (q) => q<Record<string, unknown>>('SELECT * FROM app.ai_connector_settings()'));
    expect(off[0]).toMatchObject({ connectors_allowed: false, vendors: ['chatgpt', 'claude'], consent_version: 'cgu-ia-v1' });
  });

  it('ai_tool_calls: no app_user write; read only with ai_log.view; a final row never changes', async () => {
    const id = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO ai_tool_calls (company_id, user_id, device_id, event, result) VALUES ($1, $2, $3, 'linked', 'ok') RETURNING id::text AS id`, [
        A.companyId,
        A.userIds.owner,
        connector.owner,
      ]),
    );
    await expect(t.asUser(ctx('owner', A.deviceId), (q) => q(`INSERT INTO ai_tool_calls (company_id, event, result) VALUES ($1, 'linked', 'ok')`, [A.companyId]))).rejects.toThrow(
      /permission denied/,
    );
    const ownerSees = await t.asUser(ctx('owner', A.deviceId), (q) => q('SELECT id FROM ai_tool_calls'));
    expect(ownerSees.length).toBeGreaterThan(0);
    expect(await t.asUser(ctx('ventes', A.deviceId), (q) => q('SELECT id FROM ai_tool_calls'))).toEqual([]);
    // Through a connector even the owner reads nothing (ai_log.view is not connector-safe).
    expect(await t.asUser(ctx('owner', connector.owner), (q) => q('SELECT id FROM ai_tool_calls'))).toEqual([]);
    await expect(t.asAdmin((q) => q(`UPDATE ai_tool_calls SET result = 'x' WHERE id = $1`, [id[0]!.id]))).rejects.toThrow(/immutable_row/);
    await expect(t.asAdmin((q) => q('DELETE FROM ai_tool_calls WHERE id = $1', [id[0]!.id]))).rejects.toThrow(/immutable_row/);
  });
});
