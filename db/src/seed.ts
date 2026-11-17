// Test seed: one company with one active user per role and one enrolled device.
// Runs as admin (superuser), so it is not limited by RLS. Test data only — never production.
import type { TestDb } from './testing.js';

export const ROLES = ['owner', 'office', 'checker', 'worker', 'warehouse', 'rep', 'driver'] as const;
export type Role = (typeof ROLES)[number];

export interface SeededCompany {
  companyId: string;
  userIds: Record<Role, string>;
  deviceId: string;
}

export async function seedCompany(t: TestDb, name: string): Promise<SeededCompany> {
  return t.asAdmin(async (q) => {
    const company = await q<{ id: string }>('INSERT INTO companies (name) VALUES ($1) RETURNING id::text AS id', [name]);
    const companyId = company[0]?.id;
    if (!companyId) throw new Error('seed_company_failed');

    const userIds = {} as Record<Role, string>;
    for (const role of ROLES) {
      const user = await q<{ id: string }>('INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id', [
        `${name} ${role}`,
      ]);
      const userId = user[0]?.id;
      if (!userId) throw new Error('seed_user_failed');
      await q('INSERT INTO memberships (company_id, user_id, role) VALUES ($1, $2, $3::app.member_role)', [companyId, userId, role]);
      userIds[role] = userId;
    }

    const device = await q<{ id: string }>(
      `INSERT INTO enrolled_devices (company_id, label, enrolled_by) VALUES ($1, $2, $3) RETURNING id::text AS id`,
      [companyId, `${name} phone`, userIds.owner],
    );
    const deviceId = device[0]?.id;
    if (!deviceId) throw new Error('seed_device_failed');

    return { companyId, userIds, deviceId };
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
