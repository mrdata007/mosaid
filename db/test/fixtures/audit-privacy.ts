import { seedCompany, type SeededCompany } from '../../src/seed.js';
import type { TestDb } from '../../src/testing.js';

export const auditPrivacyTables = [
  'test_audit_restricted', 'test_audit_open', 'test_audit_masked', 'employees',
] as const;

export const auditPrivacySql = `
  SELECT company_id::text, table_name, row_id, action, old_row, new_row, user_id::text,
         device_id::text, at::text
    FROM public.audit_log
    WHERE table_name = ANY($1::text[])
      AND row_id LIKE 'fixture-%'
    ORDER BY id
`;

async function assignRole(t: TestDb, company: SeededCompany, role: 'worker' | 'rh' | 'office' | 'finance', codes: string[]): Promise<void> {
  const owner = { companyId: company.companyId, userId: company.userIds.owner };
  const [created] = await t.asUser(owner, (q) =>
    q<{ id: string }>('SELECT app.create_role($1, NULL, false)::text AS id', [`Essai audit ${role}`]),
  );
  await t.asUser(owner, (q) => q('SELECT app.set_role_permissions($1, $2::text[])', [created!.id, codes]));
  await t.asUser(owner, (q) => q('SELECT app.set_member_role($1, $2)', [company.userIds[role], created!.id]));
}

export async function seedAuditPrivacy(t: TestDb) {
  const a = await seedCompany(t, 'Essai historique A');
  const b = await seedCompany(t, 'Essai historique B');
  await assignRole(t, a, 'worker', ['audit.view']);
  await assignRole(t, a, 'rh', ['wages.view', 'employees.edit']);
  await assignRole(t, a, 'office', ['employees.view']);
  await assignRole(t, a, 'finance', ['audit.view', 'cash.manage']);

  await t.asAdmin(async (q) => {
    for (const company of [a, b]) {
      // Fake historical rows with fixed old dates. The rule is added below, after the rows exist.
      await q(`
        INSERT INTO public.audit_log (company_id, table_name, row_id, action, new_row, at)
        VALUES ($1, 'test_audit_open', 'fixture-open', 'insert', '{"test":true}', '2020-01-01T00:00:00Z'),
               ($1, 'test_audit_restricted', 'fixture-restricted', 'insert', '{"test":true}', '2020-01-01T00:00:00Z'),
               ($1, 'employees', 'fixture-employee', 'insert',
                '{"id_number":"TESTCIN1","day_rate_centimes":1234}', '2020-01-01T00:00:00Z')
      `, [company.companyId]);
    }
    await q(`INSERT INTO public.audit_read_rules (table_name, permission_code)
             VALUES ('test_audit_restricted', 'employees.edit')`);
  });
  await t.db.exec(`
    CREATE TABLE public.test_audit_masked (
      id text PRIMARY KEY, company_id uuid NOT NULL, id_number text,
      day_rate_centimes bigint, note text
    );
    CREATE TRIGGER audit_masked AFTER INSERT OR UPDATE OR DELETE ON public.test_audit_masked
      FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('id_number', 'day_rate_centimes');
  `);
  const owner = { companyId: a.companyId, userId: a.userIds.owner, deviceId: a.deviceId };
  await t.asAdmin(async (q) => {
    await q(`SELECT set_config('app.user_id', $1, true), set_config('app.device_id', $2, true)`,
      [owner.userId, owner.deviceId]);
    await q(`INSERT INTO public.test_audit_masked VALUES ('fixture-masked', $1, 'TESTCIN2', 2345, 'fixture-note')`,
      [a.companyId]);
    await q(`UPDATE public.test_audit_masked SET id_number = 'TESTCIN3', day_rate_centimes = 3456`);
    await q(`UPDATE public.test_audit_masked SET day_rate_centimes = 3456`);
    await q(`DELETE FROM public.test_audit_masked`);
  });
  return {
    owner,
    ownerB: { companyId: b.companyId, userId: b.userIds.owner, deviceId: b.deviceId },
    reader: { companyId: a.companyId, userId: a.userIds.worker, deviceId: a.deviceId },
    employeeEditor: { companyId: a.companyId, userId: a.userIds.rh, deviceId: a.deviceId },
    employeeViewer: { companyId: a.companyId, userId: a.userIds.office, deviceId: a.deviceId },
    cashAuditor: { companyId: a.companyId, userId: a.userIds.finance, deviceId: a.deviceId },
  };
}
