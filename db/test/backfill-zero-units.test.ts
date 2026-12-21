import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
const migrationSql = readFileSync(join(process.cwd(), 'migrations/1588_backfill_zero_unit_companies.sql'), 'utf8');

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

const STANDARD_UNITS = ['forfait', 'h', 'jour', 'kg', 'lot', 'm', 'ml', 'm²', 'm³', 'pièce'];
const MON_ATELIER_ID = '49ab0e08-0000-4000-8000-000000000001';

async function runMigrationSql(): Promise<void> {
  await t.db.exec('BEGIN');
  try {
    await t.db.exec(migrationSql);
    await t.db.exec('COMMIT');
  } catch (err) {
    await t.db.exec('ROLLBACK');
    throw err;
  }
}

describe('1588: guarded backfill for zero-unit companies', () => {
  it('adds the 10 standard units only to zero-unit companies, records exact undo ledger rows, is idempotent, and never touches Mon Atelier or companies with existing units', async () => {
    const [empty] = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO public.companies (name) VALUES ('Zero Units SARL') RETURNING id::text AS id`),
    );
    const [existing] = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO public.companies (name) VALUES ('Has Unit SARL') RETURNING id::text AS id`),
    );
    await t.asAdmin((q) =>
      q(`INSERT INTO public.companies (id, name) VALUES ($1, 'Mon Atelier Guard') ON CONFLICT DO NOTHING`, [MON_ATELIER_ID]),
    );
    // Clear units only on our test rows to simulate pre-1587 companies.
    await t.asAdmin((q) =>
      q(`DELETE FROM public.units WHERE company_id IN ($1, $2, $3)`, [empty!.id, existing!.id, MON_ATELIER_ID]),
    );
    await t.asAdmin((q) => q(`INSERT INTO public.units (company_id, code) VALUES ($1, 'custom-u')`, [existing!.id]));

    await runMigrationSql();

    // (a) Zero-unit company receives the exact 10 standard units.
    const emptyUnits = await t.asAdmin((q) =>
      q<{ id: string; company_id: string; code: string }>(
        `SELECT id::text AS id, company_id::text AS company_id, code FROM public.units WHERE company_id = $1`,
        [empty!.id],
      ),
    );
    expect(emptyUnits).toHaveLength(10);
    expect(new Set(emptyUnits.map((r) => r.code))).toEqual(new Set(STANDARD_UNITS));

    // (b) Audit ledger records exact inserted (unit_id, company_id) rows with added_at populated.
    const ledgerRows = await t.asAdmin((q) =>
      q<{ unit_id: string; company_id: string; added_at: Date }>(
        `SELECT unit_id::text AS unit_id, company_id::text AS company_id, added_at FROM public.migration_1588_added_units ORDER BY unit_id`,
      ),
    );
    expect(ledgerRows).toHaveLength(10);
    for (const row of ledgerRows) {
      expect(row.company_id).toBe(empty!.id);
      expect(row.added_at).toBeTruthy();
    }
    expect(new Set(ledgerRows.map((r) => r.unit_id))).toEqual(new Set(emptyUnits.map((r) => r.id)));

    // (c) Company that already has units is untouched (no new units, no ledger entries).
    const existingUnits = await t.asAdmin((q) =>
      q<{ code: string }>(`SELECT code FROM public.units WHERE company_id = $1 ORDER BY code`, [existing!.id]),
    );
    expect(existingUnits.map((r) => r.code)).toEqual(['custom-u']);

    // (e) Mon Atelier UUID (49ab0e08...) is never touched.
    const monAtelierUnits = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM public.units WHERE company_id = $1`, [MON_ATELIER_ID]),
    );
    expect(monAtelierUnits[0]!.n).toBe(0);
    const monAtelierLedger = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM public.migration_1588_added_units WHERE company_id = $1`, [MON_ATELIER_ID]),
    );
    expect(monAtelierLedger[0]!.n).toBe(0);

    // (d) Re-running is idempotent and leaves the ledger unchanged.
    await runMigrationSql();
    const afterRerunUnits = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM public.units WHERE company_id = $1`, [empty!.id]),
    );
    expect(afterRerunUnits[0]!.n).toBe(10);
    const afterRerunLedger = await t.asAdmin((q) =>
      q<{ unit_id: string }>(`SELECT unit_id::text AS unit_id FROM public.migration_1588_added_units ORDER BY unit_id`),
    );
    expect(afterRerunLedger.map((r) => r.unit_id)).toEqual(ledgerRows.map((r) => r.unit_id));

    // Exact undo deletes only the recorded rows and leaves the ledger intact.
    await t.asAdmin((q) =>
      q(`DELETE FROM public.units WHERE id IN (SELECT unit_id FROM public.migration_1588_added_units)`),
    );
    const emptyAfterUndo = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM public.units WHERE company_id = $1`, [empty!.id]),
    );
    expect(emptyAfterUndo[0]!.n).toBe(0);
    const existingAfterUndo = await t.asAdmin((q) =>
      q<{ code: string }>(`SELECT code FROM public.units WHERE company_id = $1`, [existing!.id]),
    );
    expect(existingAfterUndo.map((r) => r.code)).toEqual(['custom-u']);
    const ledgerAfterUndo = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM public.migration_1588_added_units`),
    );
    expect(ledgerAfterUndo[0]!.n).toBe(10);

    // Private ledger: no app_user or app_auth privilege.
    const privs = await t.asAdmin((q) =>
      q<{ app_user: boolean; app_auth: boolean }>(`
        SELECT has_any_column_privilege('app_user', 'public.migration_1588_added_units'::regclass, 'SELECT,INSERT,UPDATE,REFERENCES') AS app_user,
               has_any_column_privilege('app_auth', 'public.migration_1588_added_units'::regclass, 'SELECT,INSERT,UPDATE,REFERENCES') AS app_auth`),
    );
    expect(privs[0]).toEqual({ app_user: false, app_auth: false });
  });

  it('includes an explicit hard-stop RAISE EXCEPTION guard for Mon Atelier UUID prefix 49ab0e08', () => {
    expect(migrationSql).toContain("WHERE c.id::text NOT LIKE '49ab0e08%'");
    expect(migrationSql).toContain("RAISE EXCEPTION 'refusing_to_touch_mon_atelier'");
    expect(migrationSql).toContain('RAISE NOTICE');
    expect(migrationSql).toContain('target_company_ids');
    expect(migrationSql).toContain('added_unit_ids');
  });
});
