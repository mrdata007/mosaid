// Test seed: one company with one active user per role and one enrolled device.
// Runs as admin (superuser), so it is not limited by RLS. Test data only — never production.
//
// seedCompany seeds a company AS IT STANDS AFTER UPGRADING FROM BEFORE 0036: the templates of
// app.create_template_roles (department roles included) PLUS the legacy `office` role (copied from
// its template_role_permissions rows, as 0012/0019 gave it), and prices typed WITH VAT (the old
// default). A company created after 0036 has no office role and prices without VAT
// (test/departments-and-pricing.test.ts).
import type { TestDb } from './testing.js';

export const ROLES = [
  'owner',
  'admin',
  'achats',
  'ventes',
  'finance',
  'rh',
  'magasin',
  'production',
  'checker',
  'worker',
  'rep',
  'driver',
  'office',
  'chef_chantier',
  'comptable_lecture',
] as const;
export type Role = (typeof ROLES)[number];

/**
 * The display name of each seeded user: one realistic Moroccan name per role (UI sweep 2026-12-11: a seeded company showed
 * "<company> chef_chantier" in the header, in Vendeur / Acheteur columns and in the people lists). Logins and ids are
 * unchanged; the same name in two companies is fine (a display name is not unique).
 */
export const SEED_DISPLAY_NAMES: Record<Role, string> = {
  owner: 'Youssef El Idrissi',
  admin: 'Salma Benjelloun',
  achats: 'Hicham Tazi',
  ventes: 'Nadia Berrada',
  finance: 'Khadija Lahlou',
  rh: 'Meryem Chraibi',
  magasin: 'Omar Zniber',
  production: 'Rachid Alaoui',
  checker: 'Imane Fassi',
  worker: 'Hamza Ouazzani',
  rep: 'Anas Kettani',
  driver: 'Mustapha Bennani',
  office: 'Zineb Sekkat',
  chef_chantier: 'Abdelilah Tounsi',
  comptable_lecture: 'Loubna Amrani',
};

export interface SeededCompany {
  companyId: string;
  userIds: Record<Role, string>;
  /** The company's template role ids (company_roles.template_key = role). */
  roleIds: Record<Role, string>;
  deviceId: string;
}

/**
 * Cost basis of the companies this test file seeds ('ht' like a real new company, 0727). A suite that models an
 * outside-VAT company (stock valued TTC: its pinned numbers include the VAT) calls useSeedCostBasis('ttc') once at
 * the top of the file; vitest isolates modules per file, so no other suite is touched.
 */
let seedBasis: 'ht' | 'ttc' = 'ht';
export function useSeedCostBasis(basis: 'ht' | 'ttc'): void {
  seedBasis = basis;
}

export async function seedCompany(t: TestDb, name: string, opts: { acceptAiData?: boolean } = {}): Promise<SeededCompany> {
  return t.asAdmin(async (q) => {
    // Prices typed with VAT, the default before 0036 (the column exists from 0028 on), and stock valued HT
    // (S4): like a real company created after 0727, a VAT payer that recovers the VAT on its purchases. Set at
    // insert time so the audit trail shows no company update, and so a later default change cannot move the
    // pinned numbers. A test that needs an outside-VAT company sets 'ttc' itself (set_company_cost_basis).
    const columns = await q<{ c: string }>(
      `SELECT column_name AS c FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'companies'
          AND column_name IN ('prices_include_vat', 'plan_tier', 'cost_basis')`,
    );
    const has = (c: string) => columns.some((r) => r.c === c);
    // plans: test-seeded companies have 14 template roles and exercise all modules including Marchés.
    const extra = [
      ...(has('prices_include_vat') ? [['prices_include_vat', 'true']] : []),
      ...(has('prices_include_vat') && has('plan_tier') ? [['plan_tier', "'marches'"]] : []),
      ...(has('cost_basis') ? [['cost_basis', `'${seedBasis}'`]] : []),
    ];
    const company = await q<{ id: string }>(
      `INSERT INTO companies (name${extra.map(([c]) => `, ${c}`).join('')}) VALUES ($1${extra.map(([, v]) => `, ${v}`).join('')}) RETURNING id::text AS id`,
      [name],
    );
    const companyId = company[0]?.id;
    if (!companyId) throw new Error('seed_company_failed');

    await q('SELECT app.create_template_roles($1)', [companyId]);
    // Legacy office role (a company from before 0036 keeps it; before 0036 the function made it).
    const hasOffice = await q('SELECT 1 FROM company_roles WHERE company_id = $1 AND template_key = $2', [companyId, 'office']);
    if (hasOffice.length === 0) {
      const office = await q<{ id: string }>(
        `INSERT INTO company_roles (company_id, name, template_key) VALUES ($1, 'office', 'office') RETURNING id::text AS id`,
        [companyId],
      );
      await q(
        `INSERT INTO role_permissions (company_id, role_id, permission_code)
         SELECT $1, $2, permission_code FROM template_role_permissions WHERE template_key = 'office'`,
        [companyId, office[0]?.id],
      );
    }
    const roles = await q<{ id: string; template_key: string }>(
      'SELECT id::text AS id, template_key FROM company_roles WHERE company_id = $1 AND template_key IS NOT NULL',
      [companyId],
    );
    // On a schema before 0036 (tests that migrate part-way) magasin is still called warehouse and
    // the department roles do not exist: they get no role and no user.
    const preDepartments = roles.some((r) => r.template_key === 'warehouse');
    // Before 0079 (tests that migrate part-way) there is no chef_chantier template: no role, no user.
    const preChantiers = !roles.some((r) => r.template_key === 'chef_chantier');
    // Before 0771 (tests that migrate part-way) there is no comptable_lecture template: no role, no user.
    const preComptableLecture = !roles.some((r) => r.template_key === 'comptable_lecture');
    const present: Role[] = [];
    const roleIds = {} as Record<Role, string>;
    for (const role of ROLES) {
      const key = preDepartments && role === 'magasin' ? 'warehouse' : role;
      const id = roles.find((r) => r.template_key === key)?.id;
      if (!id) {
        if (preDepartments || (preChantiers && role === 'chef_chantier') || (preComptableLecture && role === 'comptable_lecture')) continue;
        throw new Error(`seed_role_missing:${role}`);
      }
      roleIds[role] = id;
      present.push(role);
    }

    const userIds = {} as Record<Role, string>;
    for (const role of present) {
      const user = await q<{ id: string }>('INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id', [
        SEED_DISPLAY_NAMES[role],
      ]);
      const userId = user[0]?.id;
      if (!userId) throw new Error('seed_user_failed');
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [companyId, userId, roleIds[role]]);
      userIds[role] = userId;
    }

    const device = await q<{ id: string }>(
      `INSERT INTO enrolled_devices (company_id, label, enrolled_by) VALUES ($1, $2, $3) RETURNING id::text AS id`,
      [companyId, `${name} phone`, userIds.owner],
    );
    const deviceId = device[0]?.id;
    if (!deviceId) throw new Error('seed_device_failed');

    // 1130-1131: the owner of a seeded company has accepted the latest 'ai_data' text (the AI / voice wall is open),
    // as every company before the wall worked. No migration publishes a text: when none exists yet, a TEST fixture
    // (version 1, draft) is published first. Tests of the wall itself use { acceptAiData: false }. The acceptance is
    // written with triggers off (superuser, this statement only) so the seeded company's audit trail stays empty.
    if (opts.acceptAiData !== false) {
      await acceptTestAiData(q, companyId, userIds.owner);
    }

    return { companyId, userIds, roleIds, deviceId };
  });
}

/**
 * TEST ONLY (1130-1131): the company's owner has accepted the latest 'ai_data' text, so the AI / voice wall is open
 * for a test about something else (budgets, quotas, the reader). Publishes a fixture text first when none exists.
 * Run as the superuser inside the caller's transaction; the acceptance is written with triggers off (this statement
 * only) so the company's audit trail stays as before. Nothing when the tables do not exist yet (older migrations).
 */
export async function acceptTestAiData(q: <T>(sql: string, params?: unknown[]) => Promise<T[]>, companyId: string, ownerId: string): Promise<void> {
  const wall = await q<{ ok: boolean }>(`SELECT to_regclass('public.terms_acceptances') IS NOT NULL AS ok`);
  if (!wall[0]?.ok) return;
  await ensureTestAiDataText(q);
  await q(`SET LOCAL session_replication_role = replica`);
  await q(
    `INSERT INTO terms_acceptances (company_id, user_id, kind, version, lang, text_sha256)
     SELECT $1, $2, d.kind, d.version, d.lang, d.body_sha256 FROM terms_documents d
      WHERE d.kind = 'ai_data' AND d.lang = 'fr' AND d.version = (SELECT max(version) FROM terms_documents WHERE kind = 'ai_data')
     ON CONFLICT DO NOTHING`,
    [companyId, ownerId],
  );
  await q(`SET LOCAL session_replication_role = origin`);
}

/** TEST ONLY: version 1 of 'ai_data' (fixture text, draft) when no version exists; a concurrent seed may win. */
async function ensureTestAiDataText(q: <T>(sql: string, params?: unknown[]) => Promise<T[]>): Promise<void> {
  const has = await q<{ ok: boolean }>(`SELECT EXISTS (SELECT FROM terms_documents WHERE kind = 'ai_data') AS ok`);
  if (has[0]?.ok) return;
  await q('SAVEPOINT test_ai_data_text');
  try {
    const text = (lang: string) => JSON.stringify({ title: `TEST ${lang} — données et IA`, summary: 'Résumé de test.', checkbox: 'Case de test.', popup: 'Pop-up de test.', body: 'Texte de test.' });
    await q(`SELECT app.admin_publish_terms('ai_data', 1, 'owner', true, $1::jsonb, $2::jsonb)`, [text('fr'), text('ar')]);
    await q('RELEASE SAVEPOINT test_ai_data_text');
  } catch (err) {
    await q('ROLLBACK TO SAVEPOINT test_ai_data_text');
    if (!/terms_outdated/.test(String((err as Error).message))) throw err;
  }
}

export interface SeededCatalog {
  wood: string;
  screw: string;
  piece: string;
  box: string;
  warehouse: string;
  vehicle: string;
  damaged: string;
}

/** Units piece/box; WOOD (base piece) and SCREW (base piece, 1 box = 100 pieces); 3 locations. */
export async function seedCatalog(t: TestDb, companyId: string): Promise<SeededCatalog> {
  return t.asAdmin(async (q) => {
    const one = async (sql: string, params: unknown[]): Promise<string> => {
      const rows = await q<{ id: string }>(sql, params);
      const id = rows[0]?.id;
      if (!id) throw new Error('seed_catalog_failed');
      return id;
    };
    const unit = `INSERT INTO units (company_id, code, icon) VALUES ($1, $2, $3) RETURNING id::text AS id`;
    const piece = await one(unit, [companyId, 'piece', 'icons/piece.svg']);
    const box = await one(unit, [companyId, 'box', 'icons/box.svg']);

    const item = `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id`;
    const wood = await one(item, [companyId, 'WOOD', 'Planche bois', 'test/wood.jpg', piece]);
    const screw = await one(item, [companyId, 'SCREW', 'Vis', 'test/screw.jpg', piece]);
    await q(`INSERT INTO item_unit_conversions (company_id, item_id, unit_id, factor_to_base) VALUES ($1, $2, $3, 100)`, [
      companyId,
      screw,
      box,
    ]);

    const warehouse = await one(
      `INSERT INTO locations (company_id, kind, name, is_default) VALUES ($1, 'warehouse', 'Dépôt', true)
       ON CONFLICT (company_id) WHERE is_default DO UPDATE SET name = EXCLUDED.name, active = true
       RETURNING id::text AS id`,
      [companyId],
    );
    const vehicle = await one(
      `INSERT INTO locations (company_id, kind, name, is_default) VALUES ($1, 'vehicle', 'Camion', false) RETURNING id::text AS id`,
      [companyId],
    );
    const damaged = await one(
      `INSERT INTO locations (company_id, kind, name, is_default) VALUES ($1, 'damaged', 'Abîmé', false)
       ON CONFLICT (company_id) WHERE kind = 'damaged' DO UPDATE SET name = EXCLUDED.name, active = true
       RETURNING id::text AS id`,
      [companyId],
    );

    return { wood, screw, piece, box, warehouse, vehicle, damaged };
  });
}

export interface SeededProduction {
  product: string;
  s1: string;
  s2: string;
  e1: string;
  e2: string;
}

/** Product P with steps S1 (position 1) and S2 (position 2); employees E1 6000 and E2 4000 centimes/h. */
export async function seedProduction(t: TestDb, companyId: string): Promise<SeededProduction> {
  return t.asAdmin(async (q) => {
    const one = async (sql: string, params: unknown[]): Promise<string> => {
      const rows = await q<{ id: string }>(sql, params);
      const id = rows[0]?.id;
      if (!id) throw new Error('seed_production_failed');
      return id;
    };
    const product = await one(
      `INSERT INTO products (company_id, name, photo_path) VALUES ($1, 'P', 'test/p.jpg') RETURNING id::text AS id`,
      [companyId],
    );
    const step = `INSERT INTO product_steps (company_id, product_id, position, name, photo_path) VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id`;
    const s1 = await one(step, [companyId, product, 1, 'S1', 'test/s1.jpg']);
    const s2 = await one(step, [companyId, product, 2, 'S2', 'test/s2.jpg']);
    const emp = `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, $2, $3, $4) RETURNING id::text AS id`;
    const e1 = await one(emp, [companyId, 'E1', 'test/e1.jpg', 6000]);
    const e2 = await one(emp, [companyId, 'E2', 'test/e2.jpg', 4000]);
    return { product, s1, s2, e1, e2 };
  });
}

/**
 * Optional finished-goods stock item CHAIR (base unit piece) linked to product P through
 * products.stock_item_id (Plan 3, 0021): closing a run of P then puts chairs into stock.
 */
export async function seedChair(t: TestDb, companyId: string, catalog: SeededCatalog, product: string): Promise<string> {
  return t.asAdmin(async (q) => {
    const rows = await q<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'CHAIR', 'Chaise', 'test/chair.jpg', $2) RETURNING id::text AS id`,
      [companyId, catalog.piece],
    );
    const chair = rows[0]?.id;
    if (!chair) throw new Error('seed_chair_failed');
    await q('UPDATE products SET stock_item_id = $1 WHERE company_id = $2 AND id = $3', [chair, companyId, product]);
    return chair;
  });
}

export interface SeededPartners {
  customer: string;
  supplier: string;
}

/**
 * Plan 3 (0024): one customer and one supplier, both with their legal details approved by the
 * company's checker; company legal details approved; one VAT rate of 2000 bp. The ICE numbers and
 * the 2000 bp rate are TEST VALUES ONLY (nothing Moroccan is seeded in a migration [Verify]).
 * Written as admin (direct inserts), so no check is "requested" by a function; the rows say the
 * owner asked and the checker approved.
 */
export async function seedPartners(t: TestDb, co: SeededCompany): Promise<SeededPartners> {
  return t.asAdmin(async (q) => {
    const one = async (sql: string, params: unknown[]): Promise<string> => {
      const rows = await q<{ id: string }>(sql, params);
      const id = rows[0]?.id;
      if (!id) throw new Error('seed_partners_failed');
      return id;
    };
    const { companyId } = co;
    const owner = co.userIds.owner;
    const checker = co.userIds.checker;
    const approve = (type: string, id: string, snapshot: object) =>
      q(
        `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
         VALUES ($1, $2, $3, 1, $4::jsonb, 'approved', $5, $6, now())`,
        [companyId, type, id, JSON.stringify(snapshot), owner, checker],
      );

    await q(
      `INSERT INTO company_legal_details (company_id, legal_name, ice, city, legal_rev, updated_by)
       VALUES ($1, $2, '000000000000001', 'Casablanca', 1, $3)`,
      [companyId, `${companyId.slice(0, 8)} SARL`, owner],
    );
    await approve('company_legal', companyId, { legal_name: 'seed' });

    const partner = (table: 'customers' | 'suppliers', name: string, ice: string) =>
      one(
        `INSERT INTO ${table} (company_id, name, photo_path, legal_name, ice, city, legal_rev, created_by)
         VALUES ($1, $2, 'test/partner.jpg', $3, $4, 'Casablanca', 1, $5) RETURNING id::text AS id`,
        [companyId, name, `${name} SARL`, ice, owner],
      );
    const customer = await partner('customers', 'Client 1', '000000000000002');
    await approve('customer', customer, { legal_name: 'Client 1 SARL' });
    const supplier = await partner('suppliers', 'Fournisseur 1', '000000000000003');
    await approve('supplier', supplier, { legal_name: 'Fournisseur 1 SARL' });

    await q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 2000, 'test') ON CONFLICT (company_id, rate_bp) DO NOTHING`, [companyId]); // 0217 seeds 2000 already
    return { customer, supplier };
  });
}
