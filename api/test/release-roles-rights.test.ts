// Release-bar API flow tests: ROLES & RIGHTS
// Covers workflow catalogue gaps for:
//   - Every built-in role on origin/main (owner, admin, achats, ventes, finance, rh, magasin, production, checker,
//     worker, rep, driver, chef_chantier, comptable_lecture, plus legacy office): positive daily ops + 403 refusals, costs.view wall
//     excluding admin, RH/wages privacy wall, rep own-customer scope, and cross-tenant isolation
//   - Drive RH folder access boundary (#111)
// Synthetic Moroccan test values only.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let dir: string;
let app: ReturnType<typeof buildServer>;
let siteA = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role): string => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
const tokUser = (c: InvoicingCo, userId: string): string => {
  const k = `${c.co.companyId}.u.${userId}`;
  contexts.set(k, { userId, companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Société Droits A (test wholesaler)', { live: true });
  B = await seedInvoicing(t, 'Société Droits B (test wholesaler)', { live: true });
  await t.asUser(A.as('owner'), async (q) => {
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 50, 500000, 'test', NULL)`, [A.cat.wood, A.cat.warehouse]);
    await q('SELECT app.set_customer_salesperson($1, $2)', [A.p.customer, A.co.userIds.rep]);
  });
  dir = mkdtempSync(join(tmpdir(), 'erp-rel-rights-'));
  pool = poolFor(t, 4);
  app = buildServer({
    db: pool,
    config: testConfig({ filesDir: dir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 't1')! }),
    sessions: mirrorSessions(sessions),
  });
  await app.ready();

  siteA = (await data<{ id: string }>('chantiers.create', tok(A, 'owner'), { clientEventId: randomUUID(), name: 'Chantier Droits', lots: [] })).id;
  await data('chantiers.set_members', tok(A, 'owner'), {
    projectId: siteA,
    members: [{ userId: A.co.userIds.chef_chantier, role: 'chef' }],
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('release-roles-rights: built-in roles and legacy office, costs.view wall, RH privacy, and tenant isolation', () => {
  it('enforces real allow + 403 deny boundaries for every built-in role on origin/main', async () => {
    const quoteBody = { customerId: A.p.customer, lines: [{ description: 'Ligne', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }] };
    const poBody = { clientEventId: randomUUID(), supplierId: A.p.supplier, lines: [{ itemId: A.cat.wood, unitId: A.cat.piece, qty: 2, lineTotalCentimes: 2400, vatCentimes: 400 }] };

    // 1. owner: full access including costs.view, stock_value.view, users.manage, vat.view, employees/wages
    expect((await op('quotes.margin_analysis', tok(A, 'owner'), { rows: 'status' })).status).toBe(200);
    expect((await op('vat.summary', tok(A, 'owner'), { year: 2026, month: 1 })).status).toBe(200);
    expect((await op('employees.list', tok(A, 'owner'))).status).toBe(200);

    // 2. admin: manages operations & users, but EXCLUDED from costs.view & stock_value.view & ledger.view (403 / redacted)
    expect((await op('quotes.create', tok(A, 'admin'), quoteBody)).status).toBe(200);
    expect((await op('people.list', tok(A, 'admin'))).status).toBe(200);
    expect(await op('quotes.margin_analysis', tok(A, 'admin'), { rows: 'status' })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    const admStock = await data<{ valueCentimes: number | null; unitCostCentimes: number | null }[]>('stock.by_location', tok(A, 'admin'), {
      itemIds: [A.cat.wood],
    });
    expect(admStock[0]).toMatchObject({ valueCentimes: null, unitCostCentimes: null });

    // 3. achats: creates POs, refused sales quotes & VAT & employees (403)
    expect((await op('purchase_orders.create', tok(A, 'achats'), poBody)).status).toBe(200);
    expect(await op('quotes.create', tok(A, 'achats'), quoteBody)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('vat.summary', tok(A, 'achats'), { year: 2026, month: 1 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('employees.list', tok(A, 'achats'))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 4. ventes: creates quotes, refused POs & VAT & costs.view & employees (403)
    expect((await op('quotes.create', tok(A, 'ventes'), quoteBody)).status).toBe(200);
    expect(await op('purchase_orders.list', tok(A, 'ventes'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('vat.summary', tok(A, 'ventes'), { year: 2026, month: 1 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('quotes.margin_analysis', tok(A, 'ventes'), { rows: 'status' })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 5. finance: reads VAT, costs/margin, aging, cash; refused creating quotes or editing wages or managing users (403)
    expect((await op('vat.summary', tok(A, 'finance'), { year: 2026, month: 1 })).status).toBe(200);
    expect((await op('quotes.margin_analysis', tok(A, 'finance'), { rows: 'status' })).status).toBe(200);
    expect(await op('quotes.create', tok(A, 'finance'), quoteBody)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('employees.set_wage', tok(A, 'finance'), { employeeId: A.prod.e1, hourlyCostCentimes: 7000 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 6. rh: reads & edits employees & wages; refused sales, purchases, cash, VAT (403)
    expect((await op('employees.list', tok(A, 'rh'))).status).toBe(200);
    expect((await op('employees.set_wage', tok(A, 'rh'), { employeeId: A.prod.e1, hourlyCostCentimes: 6500 })).status).toBe(200);
    expect(await op('quotes.list', tok(A, 'rh'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('cash.registers', tok(A, 'rh'))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 7. magasin (draft-only): drafts receipts & reads stock movements, refused posting receipts, stock transfer, sales, prices (403)
    expect((await op('receipts.draft', tok(A, 'magasin'), { clientEventId: randomUUID(), supplierId: A.p.supplier, lines: [{ itemId: A.cat.wood, qty: 1 }] })).status).toBe(200);
    expect((await op('stock.moves', tok(A, 'magasin'), {})).status).toBe(200);
    expect(await op('purchase_orders.list', tok(A, 'magasin'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('stock.transfer', tok(A, 'magasin'), { clientEventId: randomUUID(), itemId: A.cat.wood, fromLocationId: A.cat.warehouse, toLocationId: A.cat.vehicle, qtyBase: 1 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 8. production: launches production runs & posts stock, refused sales quotes, VAT, wages (403)
    expect((await op('runs.create', tok(A, 'production'), { clientEventId: randomUUID(), productId: A.prod.product, quantity: 1 })).status).toBe(200);
    expect(await op('quotes.create', tok(A, 'production'), quoteBody)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('vat.summary', tok(A, 'production'), { year: 2026, month: 1 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 9. checker: reads waiting checks & quotes, refused creating quotes, POs, or posting invoices (403)
    expect((await op('checks.waiting', tok(A, 'checker'))).status).toBe(200);
    expect((await op('quotes.list', tok(A, 'checker'), {})).status).toBe(200);
    expect(await op('quotes.create', tok(A, 'checker'), quoteBody)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('purchase_orders.list', tok(A, 'checker'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 10. worker (draft-only): reads open runs/stock on-hand (no prices), refused sales, stock moves, employees, purchases (403)
    expect((await op('shopfloor.board', tok(A, 'worker'))).status).toBe(200);
    expect(await op('quotes.list', tok(A, 'worker'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('stock.moves', tok(A, 'worker'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('employees.list', tok(A, 'worker'))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 11. rep: sees own assigned customer via rep.customers, refused global quotes.list / purchases / credit_hold write (403)
    const repCusts = await data<{ id: string }[]>('rep.customers', tok(A, 'rep'));
    expect(repCusts.map((c) => c.id)).toContain(A.p.customer);
    expect(await op('quotes.list', tok(A, 'rep'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('purchase_orders.list', tok(A, 'rep'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 12. driver: reads shopfloor.board, refused sales, purchases, cash, employees (403)
    expect((await op('shopfloor.board', tok(A, 'driver'))).status).toBe(200);
    expect(await op('quotes.list', tok(A, 'driver'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('cash.registers', tok(A, 'driver'))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 13. chef_chantier: reads assigned site & drafts site requests, refused sales, purchases.list, employees, wages (403)
    expect((await op('chantiers.get', tok(A, 'chef_chantier'), { projectId: siteA })).status).toBe(200);
    expect(await op('quotes.list', tok(A, 'chef_chantier'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('purchase_orders.list', tok(A, 'chef_chantier'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('employees.list', tok(A, 'chef_chantier'))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 14. legacy office: manages sales & employees, refused costs.view & VAT & cash.manage (403)
    expect((await op('quotes.create', tok(A, 'office'), quoteBody)).status).toBe(200);
    expect((await op('employees.list', tok(A, 'office'))).status).toBe(200);
    expect(await op('quotes.margin_analysis', tok(A, 'office'), { rows: 'status' })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('vat.summary', tok(A, 'office'), { year: 2026, month: 1 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // Read-only accountants can read accounting reports while common writes and HR remain blocked.
    const accountant = tok(A, 'comptable_lecture');
    expect(await data('vat.summary', accountant, { year: 2026, month: 1 }))
      .toEqual(await data('vat.summary', tok(A, 'owner'), { year: 2026, month: 1 }));
    expect(await op('quotes.create', accountant, quoteBody)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('employees.list', accountant)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // Cross-tenant isolation check: Company B owner sees none of Company A's stock, site, or customers
    expect(await data('chantiers.get', tok(B, 'owner'), { projectId: siteA })).toBeNull();
    expect(await data<unknown[]>('stock.by_location', tok(B, 'owner'), { itemIds: [A.cat.wood] })).toEqual([]);
  });
});

describe('release-roles-rights: Drive folder permissions', () => {
  // GitHub #111 [S1]: Drive: non-owner with drive.manage can self-grant access to RH (CIN/PII) and private folders
  it('#111: refuses non-owner with drive.manage (without employees.edit) from self-granting access to the restricted RH folder', async () => {
    const owner = tok(A, 'owner');
    const rhFolder = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = 'rh'`, [A.co.companyId]),
      )
    )[0]!.id;

    // Create a non-owner role with drive.view + drive.manage ONLY (NO employees.edit)
    const roleId = (await t.asUser(A.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_role('Drive Manager Only')::text AS id`)))[0]!.id;
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, ARRAY['drive.view', 'drive.manage'])`, [roleId]));
    const driveMgrId = (
      await t.asUser(A.as('owner'), (q) =>
        q<{ id: string }>(`SELECT app.create_member('Gest Drive', '+212600088202', $1, $2)::text AS id`, [roleId, `file:${randomUUID()}`]),
      )
    )[0]!.id;

    // Confirm owner sees RH folder
    expect(rhFolder).toBeTruthy();
    expect((await op('drive_folders.list', owner)).status).toBe(200);

    // Non-owner drive.manage tries to self-grant write access to the RH folder -> MUST be refused (403 forbidden_role)
    const escalate = await op('drive_folders.set_access', tokUser(A, driveMgrId), {
      folderId: rhFolder,
      rules: [{ roleId, level: 'write' }],
    });
    expect(escalate).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
  });
});
