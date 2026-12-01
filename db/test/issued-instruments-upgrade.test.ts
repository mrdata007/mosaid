import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { seedCompany } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';

it('upgrades existing templates without restoring supplier rights an owner removed, and permits explicit opt-in', { timeout: 120_000 }, async () => {
  const before = mkdtempSync(join(tmpdir(), 'mosaid-b2-upgrade-'));
  let db: TestDb | undefined;
  try {
    for (const file of readdirSync(MIGRATIONS_DIR)) {
      if (/^\d{4}_.*\.sql$/.test(file) && file < '0991') copyFileSync(join(MIGRATIONS_DIR, file), join(before, file));
    }
    db = await createTestDb(before);
    const a = await seedCompany(db, 'Anciennes permissions');
    const owner = { companyId: a.companyId, userId: a.userIds.owner };
    await db.asUser(owner, async (q) => {
      await q("SELECT app.set_role_permissions($1,ARRAY['supplier_payments.view'])", [a.roleIds.achats]);
      await q("SELECT app.set_role_permissions($1,ARRAY['partners.view'])", [a.roleIds.finance]);
    });
    const applied = await migrate(db.db, MIGRATIONS_DIR);
    expect(applied).toContain('0991');
    const grants = await db.asAdmin((q) => q<{ template: string; code: string }>(
      `SELECT r.template_key AS template,p.permission_code AS code FROM role_permissions p
        JOIN company_roles r ON (r.company_id,r.id)=(p.company_id,p.role_id)
        WHERE p.company_id=$1 AND p.permission_code LIKE 'cheques.%' ORDER BY 1,2`, [a.companyId]));
    expect(grants).toEqual([
      { template: 'achats', code: 'cheques.prepare' }, { template: 'admin', code: 'cheques.issue' }, { template: 'admin', code: 'cheques.prepare' },
    ]);
    await db.asUser(owner, (q) => q("SELECT app.set_role_permissions($1,ARRAY['cheques.prepare'])", [a.roleIds.office]));
    const legacy = { companyId: a.companyId, userId: a.userIds.office };
    expect(await db.asUser(legacy, (q) => q(`SELECT app.has_permission('cheques.prepare') AS prepare,
      app.has_permission('supplier_payments.view') AS view, app.has_permission('cheques.issue') AS issue,
      app.has_permission('supplier_payments.record') AS record`)))
      .toEqual([{ prepare: true, view: true, issue: false, record: false }]);
  } finally {
    await db?.db.close();
    rmSync(before, { recursive: true, force: true });
  }
});
