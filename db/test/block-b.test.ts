// Block B database tests (migrations 0771-0774):
//   B1: app.finance_alerts_list keeps 0709 per-row filtering (no blanket guard)
//   B3: comptable_lecture template role backfilled on pre-0771 companies, read-only, no wages.view
//   B4: auth.web_device_is_owner distinguishes owner vs staff personal web devices
//   B5: invoice_missing_checks, request_customer_check, post_invoice detail, text_checks_page priority+desc
//   B6: is_valid_ice rejects repeated single-digit ICE; decide_company_legal_check
//   B7: create_member allows NULL face photo (rejects '' / whitespace); no-photo members stay off shared face_tiles
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { TEMPLATE_ROLES } from '../src/permissions.js';
import { seedCatalog, seedCompany, type Role, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing } from './fixtures/invoicing.js';

let t: TestDb;
let A: SeededCompany;
let cat: SeededCatalog;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ctx = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId });
const asAuth = <R>(db: TestDb, fn: (q: Db['query']) => Promise<R>): Promise<R> =>
  db.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Block B');
  cat = await seedCatalog(t, A.companyId);
});

afterAll(async () => {
  await t.db.close();
});

describe('Block B1: app.finance_alerts_list keeps 0709 per-row filtering', () => {
  it('allows owner, finance, comptable_lecture, ventes and production without throwing forbidden_role', async () => {
    for (const role of ['owner', 'finance', 'comptable_lecture', 'ventes', 'production'] as const) {
      const r = await t.asUser(ctx(A, role), (q) => q<{ v: { total: number } }>(`SELECT app.finance_alerts_list('test') AS v`));
      expect(r[0]?.v.total).toBe(0);
    }
  });
});

describe('Block B3 (0771): comptable_lecture backfilled on pre-migration companies', () => {
  it('adds comptable_lecture to a company created before migration 0771 with read-only permissions and no wages.view', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'erp-pre0771-'));
    for (const f of readdirSync(MIGRATIONS_DIR)) {
      if (/^\d{4}_/.test(f) && f.slice(0, 4) < '0771') copyFileSync(join(MIGRATIONS_DIR, f), join(tmp, f));
    }
    const pre = await createTestDb(tmp);
    try {
      const coId = (
        await pre.asAdmin((q) => q<{ id: string }>(`INSERT INTO companies (name) VALUES ('Ancienne Société') RETURNING id::text AS id`))
      )[0]!.id;
      await pre.asAdmin((q) => q('SELECT app.create_template_roles($1)', [coId]));
      const before = await pre.asAdmin((q) =>
        q<{ n: number }>(`SELECT count(*)::int AS n FROM company_roles WHERE company_id = $1 AND template_key = 'comptable_lecture'`, [coId]),
      );
      expect(before[0]!.n).toBe(0);

      await migrate(pre.db, MIGRATIONS_DIR);
      const role = (
        await pre.asAdmin((q) =>
          q<{ id: string; name: string; is_owner: boolean; draft_only: boolean }>(
            `SELECT id::text, name, is_owner, draft_only FROM company_roles WHERE company_id = $1 AND template_key = 'comptable_lecture'`,
            [coId],
          ),
        )
      )[0];
      expect(role).toBeDefined();
      expect(role!.name).toBe('Comptable (lecture seule)');
      expect(role!.is_owner).toBe(false);
      expect(role!.draft_only).toBe(false);

      const perms = (
        await pre.asAdmin((q) =>
          q<{ code: string }>('SELECT permission_code AS code FROM role_permissions WHERE company_id = $1 AND role_id = $2 ORDER BY 1', [
            coId,
            role!.id,
          ]),
        )
      ).map((r) => r.code);
      expect([...perms].sort()).toEqual([...TEMPLATE_ROLES.comptable_lecture].sort());
      expect(perms).not.toContain('wages.view');
      expect(perms).not.toContain('employees.view');
      expect(perms.some((c) => /\.(manage|post|edit|record|confirm|draft|correct|close|approve|submit|import|reconcile|check)$/.test(c))).toBe(false);
    } finally {
      await pre.db.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 360_000);
});

describe('Block B4 (0772): auth.web_device_is_owner', () => {
  it('returns true for an active owner personal device and false for a staff personal device', async () => {
    const enrollWeb = async (userId: string) => {
      const secretHash = sha(randomBytes(32).toString('base64url'));
      await t.asAdmin(async (q) => {
        const d = await q<{ id: string }>(
          `INSERT INTO enrolled_devices (company_id, user_id, label, kind, enrolled_by)
           VALUES ($1, $2, 'Browser', 'web', $3) RETURNING id::text AS id`,
          [A.companyId, userId, A.userIds.owner],
        );
        await q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false)`, [d[0]!.id, secretHash]);
      });
      return secretHash;
    };
    const ownerHash = await enrollWeb(A.userIds.owner);
    const staffHash = await enrollWeb(A.userIds.ventes);
    const [o] = await asAuth(t, (q) => q<{ ok: boolean }>('SELECT auth.web_device_is_owner($1) AS ok', [ownerHash]));
    const [s] = await asAuth(t, (q) => q<{ ok: boolean }>('SELECT auth.web_device_is_owner($1) AS ok', [staffHash]));
    expect(o!.ok).toBe(true);
    expect(s!.ok).toBe(false);
  });
});

describe('Block B5 (0773): invoice missing checks & queue priority ordering', () => {
  it('reports exact missing checks in invoice_missing_checks and post_invoice DETAIL, and orders text_checks_page company_legal -> invoice -> rest desc', async () => {
    const invCo = await seedInvoicing(t, 'Atelier B5');
    // Create a brand new customer (its customer check is waiting, not approved)
    const custId = (
      await t.asUser(invCo.as('ventes'), (q) =>
        q<{ id: string }>(
          `SELECT app.create_customer('Client Neuf SARL', 'ph/c.jpg', '{"legal_name":"Client Neuf SARL","ice":"001234567890009","address":"1 rue","city":"Rabat","is_company":true}'::jsonb)::text AS id`,
        ),
      )
    )[0]!.id;
    const invId = (
      await t.asUser(invCo.as('ventes'), (q) =>
        q<{ id: string }>(
          `SELECT app.create_invoice($1, $2::jsonb, app.today(), app.today() + 30)::text AS id`,
          [custId, JSON.stringify([{ description: 'Table', qty: 1, unit_price_centimes: 100000, vat_rate_bp: 2000 }])],
        ),
      )
    )[0]!.id;

    // Missing checks: customer is waiting, first invoice is none
    const missing = (
      await t.asUser(invCo.as('ventes'), (q) => q<{ v: Record<string, unknown> }>('SELECT app.invoice_missing_checks($1) AS v', [invId]))
    )[0]!.v;
    expect(missing).toMatchObject({
      companyLegal: false,
      customer: true,
      customerStatus: 'waiting',
      firstInvoice: true,
      firstInvoiceStatus: 'none',
      customerId: custId,
    });

    // post_invoice raises check_required naming customer,invoice in detail
    let detail: string | undefined;
    try {
      await t.asUser(invCo.as('ventes'), (q) => q('SELECT app.post_invoice($1)', [invId]));
    } catch (e) {
      expect(String(e)).toMatch(/check_required/);
      detail = (e as { detail?: string }).detail;
    }
    expect(detail).toBe('customer,invoice');

    // Request invoice check + bump company legal details (so company_legal, invoice, and customer checks are all waiting)
    await t.asUser(invCo.as('ventes'), (q) => q('SELECT app.request_invoice_check($1)', [invId]));
    await t.asUser(invCo.as('owner'), (q) => q(`SELECT app.set_company_legal_details('{"phone":"0522112244"}'::jsonb)`));
    // Add an older customer and a newer customer so we verify desc ordering among non-priority checks
    const custNew = (
      await t.asUser(invCo.as('ventes'), (q) => q<{ id: string }>(`SELECT app.create_customer('Client Recent', 'ph/c2.jpg', '{}'::jsonb)::text AS id`))
    )[0]!.id;
    await t.asAdmin((q) =>
      q(`UPDATE text_checks SET requested_at = now() - interval '2 days' WHERE company_id = $1 AND subject_type = 'customer' AND subject_id = $2`, [
        invCo.co.companyId,
        custId,
      ]),
    );
    await t.asAdmin((q) =>
      q(`UPDATE text_checks SET requested_at = now() - interval '1 hour' WHERE company_id = $1 AND subject_type = 'customer' AND subject_id = $2`, [
        invCo.co.companyId,
        custNew,
      ]),
    );

    const page = (
      await t.asUser(invCo.as('checker'), (q) =>
        q<{ p: { rows: { subjectType: string; subjectId: string }[] } }>(
          `SELECT app.text_checks_page('waiting', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'desc', 0, 50) AS p`,
        ),
      )
    )[0]!.p;
    expect(page.rows[0]!.subjectType).toBe('company_legal');
    expect(page.rows[1]!.subjectType).toBe('invoice');
    const restCustomers = page.rows.filter((r) => r.subjectType === 'customer').map((r) => r.subjectId);
    expect(restCustomers.indexOf(custNew)).toBeLessThan(restCustomers.indexOf(custId));

    // Also test request_customer_check on a customer with no check row for current legal_rev
    await t.asAdmin((q) => q(`DELETE FROM text_checks WHERE company_id = $1 AND subject_type = 'customer' AND subject_id = $2`, [invCo.co.companyId, custNew]));
    const reopened = (
      await t.asUser(invCo.as('ventes'), (q) => q<{ id: string }>('SELECT app.request_customer_check($1)::text AS id', [custNew]))
    )[0]!.id;
    expect(reopened).toBeTruthy();
    await t.asUser(invCo.as('checker'), (q) => q('SELECT app.decide_text_check($1, true, NULL)', [reopened]));
  });
});

describe('Block B6 (0774): ICE repeated single digit & decide_company_legal_check', () => {
  it('rejects repeated single-digit ICEs and accepts valid 15-digit ICE', async () => {
    for (let d = 0; d <= 9; d++) {
      const r = await t.asAdmin((q) => q<{ ok: boolean }>('SELECT app.is_valid_ice($1) AS ok', [String(d).repeat(15)]));
      expect(r[0]!.ok).toBe(false);
    }
    const valid = await t.asAdmin((q) => q<{ ok: boolean }>(`SELECT app.is_valid_ice('001234567890123') AS ok`));
    expect(valid[0]!.ok).toBe(true);
    await expect(
      t.asUser(ctx(A, 'owner'), (q) => q(`SELECT app.set_company_legal_details('{"ice":"000000000000000"}'::jsonb)`)),
    ).rejects.toThrow('invalid_ice');
  });

  it('decide_company_legal_check approves company_legal and refuses non-company_legal checks', async () => {
    await t.asUser(ctx(A, 'owner'), (q) => q(`SELECT app.set_company_legal_details('{"legal_name":"Atelier B6 SARL","ice":"001234567890123"}'::jsonb)`));
    const legalChk = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text FROM text_checks WHERE company_id = $1 AND subject_type = 'company_legal' AND status = 'waiting'`, [A.companyId]),
      )
    )[0]!.id;
    const custId = (
      await t.asUser(ctx(A, 'ventes'), (q) => q<{ id: string }>(`SELECT app.create_customer('Client B6', 'ph/c.jpg', '{}'::jsonb)::text AS id`))
    )[0]!.id;
    const custChk = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text FROM text_checks WHERE company_id = $1 AND subject_type = 'customer' AND subject_id = $2`, [A.companyId, custId]),
      )
    )[0]!.id;

    await expect(
      t.asUser(ctx(A, 'checker'), (q) => q('SELECT app.decide_company_legal_check($1, true, NULL, 1)', [custChk])),
    ).rejects.toThrow('invalid_event');
    await t.asUser(ctx(A, 'checker'), (q) => q('SELECT app.decide_company_legal_check($1, true, NULL, 1)', [legalChk]));
    const st = (
      await t.asAdmin((q) => q<{ status: string }>('SELECT status::text FROM text_checks WHERE id = $1', [legalChk]))
    )[0]!.status;
    expect(st).toBe('approved');
  });
});

describe('Block B7 (0772): optional face photo on create_member', () => {
  it('creates a member without a face photo (NULL only; rejects empty/blank string) and keeps them off shared face_tiles', async () => {
    await expect(
      t.asUser(ctx(A, 'owner'), (q) =>
        q(`SELECT app.create_member('Vide', '+212600009975', $1, '')`, [A.roleIds.comptable_lecture]),
      ),
    ).rejects.toThrow('invalid_event');
    await expect(
      t.asUser(ctx(A, 'owner'), (q) =>
        q(`SELECT app.create_member('Blanc', '+212600009976', $1, '   ')`, [A.roleIds.comptable_lecture]),
      ),
    ).rejects.toThrow('invalid_event');

    const uid = (
      await t.asUser(ctx(A, 'owner'), (q) =>
        q<{ id: string }>(`SELECT app.create_member('Comptable Externe', '+212600009977', $1, NULL)::text AS id`, [A.roleIds.comptable_lecture]),
      )
    )[0]!.id;

    // Give the no-photo member a PIN hash and enroll a shared shop device
    const shopSecretHash = sha(randomBytes(32).toString('base64url'));
    await t.asAdmin(async (q) => {
      await q(`UPDATE auth.credentials SET pin_hash = 'hash', pin_salt = 'salt' WHERE user_id = $1`, [uid]);
      const shopUser = (
        await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Shop B7', true) RETURNING id::text AS id`)
      )[0]!.id;
      await q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [A.companyId, shopUser, A.roleIds.magasin]);
      const dev = (
        await q<{ id: string }>(
          `INSERT INTO enrolled_devices (company_id, user_id, label, kind, enrolled_by)
           VALUES ($1, $2, 'Tablette Atelier', 'shop', $3) RETURNING id::text AS id`,
          [A.companyId, shopUser, A.userIds.owner],
        )
      )[0]!.id;
      await q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, true)`, [dev, shopSecretHash]);
    });

    // No-photo members sign in on their own phone/browser and do NOT appear on shared face_tiles or face-login.
    const tiles = await asAuth(t, (q) =>
      q<{ user_id: string; display_name: string; face_file_id: string }>(
        'SELECT user_id::text, display_name, face_file_id::text FROM auth.face_tiles($1)',
        [shopSecretHash],
      ),
    );
    expect(tiles.find((r) => r.user_id === uid)).toBeUndefined();

    const begun = await asAuth(t, (q) =>
      q<{ user_id: string; locked: boolean }>('SELECT user_id::text, locked FROM auth.begin_face_login($1, $2)', [shopSecretHash, uid]),
    );
    expect(begun).toEqual([]);
    expect(cat.warehouse).toBeTruthy();
    expect(randomUUID()).toBeTruthy();
  });
});
