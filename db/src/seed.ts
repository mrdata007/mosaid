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
