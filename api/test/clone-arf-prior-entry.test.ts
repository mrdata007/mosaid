import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migrate } from '../../db/src/migrate.js';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { cloneCompany } from '../src/cli/clone-company.js';

it('keeps the reason requirement for legacy cleared certificates in a company copy', { timeout: 120_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'clone-arf-'));
  const schema = join(root, 'legacy');
  let database: TestDb | undefined;
  try {
    await mkdir(schema);
    const preview = '0328_locked_payment_settlement.sql';
    for (const file of await readdir(MIGRATIONS_DIR)) {
      if (/^\d{4}_.*\.sql$/.test(file) && (file < preview || file >= '0400'))
        await copyFile(join(MIGRATIONS_DIR, file), join(schema, file));
    }
    await copyFile(new URL('../../db/test/fixtures/0328-preview.sql', import.meta.url), join(schema, preview));
    const t = database = await createTestDb(schema);
    const company = await seedCompany(t, 'ARF historique');
    const source = { companyId: company.companyId, userId: company.userIds.owner };
    const suppliers = (companyId: string) => t.db.query<{ id: string; name: string }>(
      'SELECT id,name FROM suppliers WHERE company_id=$1 ORDER BY name', [companyId],
    );
    await t.db.query(
      `INSERT INTO suppliers(company_id,name,photo_path,created_by)
       SELECT $1,name,'test/partner.jpg',$2 FROM unnest(ARRAY['Ancien','Premier']) name`, [source.companyId, source.userId],
    );
    const [legacy] = await suppliers(source.companyId);
    const set = (ctx: UserCtx, supplier: string | null, date: string | null) => t.asUser(ctx, q =>
      q("SELECT app.set_cgi_party($1,$2,'PRIVATE_ASSUJETTI',true,NULL,$3)", [
        supplier === null ? 'company' : 'supplier', supplier ?? ctx.companyId, date,
      ]));
    for (const party of [legacy!.id, null]) {
      await set(source, party, '2025-01-01');
      await set(source, party, null);
    }
    const untouched = await seedCompany(t, 'ARF société sans certificat');
    const untouchedOwner = { companyId: untouched.companyId, userId: untouched.userIds.owner };
    const [formerSupplier] = await t.db.query<{ id: string }>(
      "INSERT INTO suppliers(company_id,name,photo_path,created_by) VALUES ($1,'Ancien','test/partner.jpg',$2) RETURNING id",
      [untouchedOwner.companyId, untouchedOwner.userId],
    );
    await set(untouchedOwner, formerSupplier!.id, '2025-01-01');
    await set(untouchedOwner, formerSupplier!.id, null);
    expect(await t.db.query("SELECT to_regclass('app.cgi_arf_history') AS history")).toEqual([{ history: null }]);
    expect(await migrate(t.db, MIGRATIONS_DIR)).toEqual(expect.arrayContaining(['0328', '0329', '0330', '0332']));
    expect(await migrate(t.db, MIGRATIONS_DIR)).toEqual([]);

    async function copyWithOwner(sourceCompanyId: string, name: string) {
      const clone = await cloneCompany(t.db, root, null, sourceCompanyId, name);
      expect(await t.db.query('SELECT id FROM audit_log WHERE company_id=$1', [clone.id])).toEqual([]);
      const [user] = await t.db.query<{ id: string }>("INSERT INTO users(display_name) VALUES ('Test ARF') RETURNING id");
      await t.db.query(`INSERT INTO memberships(company_id,user_id,role_id)
        SELECT company_id,$2,id FROM company_roles WHERE company_id=$1 AND is_owner`, [clone.id, user!.id]);
      return { companyId: clone.id, userId: user!.id };
    }
    const controlCopy = await copyWithOwner(untouched.companyId, 'ARF société sans certificat (copie test)');
    const [controlSupplier] = await suppliers(controlCopy.companyId);
    await expect(set(controlCopy, controlSupplier!.id, '2025-03-01')).rejects.toThrow('arf_change_reason_required');
    await set(controlCopy, null, '2025-03-01');

    const copy = await copyWithOwner(source.companyId, 'ARF historique (copie test)');
    for (const ctx of [source, copy]) {
      const [cleared, first] = await suppliers(ctx.companyId);
      expect(cleared!.name).toBe('Ancien');
      expect(first!.name).toBe('Premier');
      if (ctx === copy) expect(cleared!.id).not.toBe(legacy!.id);
      expect(await t.db.query(
        `SELECT tax_certificate_date FROM companies WHERE id=$1 UNION ALL
         SELECT tax_certificate_date FROM suppliers WHERE company_id=$1`, [ctx.companyId],
      )).toEqual(Array(3).fill({ tax_certificate_date: null }));
      expect(await t.db.query(`SELECT issued_on FROM app.cgi_arf_history WHERE company_id=$1`, [ctx.companyId])).toEqual([]);
      expect(await t.db.query(`SELECT reason FROM app.cgi_arf_changes WHERE company_id=$1`, [ctx.companyId])).toEqual([]);
      for (const party of [cleared!.id, null]) {
        expect(await t.db.query(
          "SELECT app._cgi_arf_as_of($1,$2,NULL,'2025-02-01') AS issued", [ctx.companyId, party],
        )).toEqual([{ issued: null }]);
        const subject = party === null ? 'company' : 'supplier';
        await expect.soft(set(ctx, party, '2025-03-01'), `${ctx === source ? 'source' : 'copy'} ${subject}`).rejects.toThrow('arf_change_reason_required');
      }
      await set(ctx, first!.id, '2025-03-01');
    }
  } finally {
    await database?.db.close();
    await rm(root, { recursive: true, force: true });
  }
});
