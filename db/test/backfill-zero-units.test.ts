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

describe('1588: guarded backfill for zero-unit companies', () => {
  it('adds the 10 standard units only to zero-unit companies and never touches Mon Atelier or companies with existing units', async () => {
    const [empty] = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO public.companies (name) VALUES ('Zero Units SARL') RETURNING id::text AS id`),
    );
    const [existing] = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO public.companies (name) VALUES ('Has Unit SARL') RETURNING id::text AS id`),
    );
    await t.asAdmin((q) =>
      q(`INSERT INTO public.companies (id, name) VALUES ('49ab0e08-0000-4000-8000-000000000001', 'Mon Atelier Guard') ON CONFLICT DO NOTHING`),
    );
    // Clear units only on our test rows to simulate pre-1587 companies.
    await t.asAdmin((q) => q(`DELETE FROM public.units WHERE company_id IN ($1, $2, '49ab0e08-0000-4000-8000-000000000001')`, [empty!.id, existing!.id]));
    await t.asAdmin((q) => q(`INSERT INTO public.units (company_id, code) VALUES ($1, 'custom-u')`, [existing!.id]));

    await t.asAdmin((q) => q(migrationSql));

    const emptyUnits = await t.asAdmin((q) =>
      q<{ code: string }>(`SELECT code FROM public.units WHERE company_id = $1 ORDER BY code`, [empty!.id]),
    );
    expect(emptyUnits.map((r) => r.code)).toHaveLength(10);
    expect(emptyUnits.map((r) => r.code)).toContain('pièce');

    const existingUnits = await t.asAdmin((q) =>
      q<{ code: string }>(`SELECT code FROM public.units WHERE company_id = $1 ORDER BY code`, [existing!.id]),
    );
    expect(existingUnits.map((r) => r.code)).toEqual(['custom-u']);

    const monAtelierUnits = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM public.units WHERE company_id = '49ab0e08-0000-4000-8000-000000000001'`),
    );
    expect(monAtelierUnits[0]!.n).toBe(0);

    // Re-running is a no-op.
    await t.asAdmin((q) => q(migrationSql));
    const afterRerun = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM public.units WHERE company_id = $1`, [empty!.id]),
    );
    expect(afterRerun[0]!.n).toBe(10);
  });
});
