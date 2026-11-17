// Test seed: one company with one active user per role and one enrolled device.
// Runs as admin (superuser), so it is not limited by RLS. Test data only — never production.
import type { TestDb } from './testing.js';

export const ROLES = ['owner', 'admin', 'office', 'checker', 'worker', 'warehouse', 'rep', 'driver'] as const;
export type Role = (typeof ROLES)[number];

export interface SeededCompany {
  companyId: string;
  userIds: Record<Role, string>;
  /** The company's template role ids (company_roles.template_key = role). */
  roleIds: Record<Role, string>;
  deviceId: string;
}

export async function seedCompany(t: TestDb, name: string): Promise<SeededCompany> {
  return t.asAdmin(async (q) => {
    const company = await q<{ id: string }>('INSERT INTO companies (name) VALUES ($1) RETURNING id::text AS id', [name]);
    const companyId = company[0]?.id;
    if (!companyId) throw new Error('seed_company_failed');

    await q('SELECT app.create_template_roles($1)', [companyId]);
    const roles = await q<{ id: string; template_key: string }>(
      'SELECT id::text AS id, template_key FROM company_roles WHERE company_id = $1 AND template_key IS NOT NULL',
      [companyId],
    );
    const roleIds = {} as Record<Role, string>;
    for (const role of ROLES) {
      const id = roles.find((r) => r.template_key === role)?.id;
      if (!id) throw new Error(`seed_role_missing:${role}`);
      roleIds[role] = id;
    }

    const userIds = {} as Record<Role, string>;
    for (const role of ROLES) {
      const user = await q<{ id: string }>('INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id', [
        `${name} ${role}`,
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

    return { companyId, userIds, roleIds, deviceId };
  });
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

    const loc = `INSERT INTO locations (company_id, kind, name, is_default) VALUES ($1, $2::app.location_kind, $3, $4) RETURNING id::text AS id`;
    const warehouse = await one(loc, [companyId, 'warehouse', 'Dépôt', true]);
    const vehicle = await one(loc, [companyId, 'vehicle', 'Camion', false]);
    const damaged = await one(loc, [companyId, 'damaged', 'Abîmé', false]);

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

    await q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 2000, 'test')`, [companyId]);
    return { customer, supplier };
  });
}
