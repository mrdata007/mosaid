// Meta-test: guards isolation for every table that exists now AND every table added later.
// A new table in `public` without company_id, RLS, a policy, or app_owner as owner fails here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';

// Tables allowed to have no company_id. `users` is global (one person, several companies) but
// still has RLS; `schema_migrations` is bookkeeping and app_user has no grant on it.
const ALLOWLIST = new Set(['users', 'schema_migrations']);

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

interface TableInfo {
  name: string;
  owner: string;
  rls: boolean;
  has_company_id: boolean;
  policies: number;
  non_app_user_policies: number;
}

async function publicTables(): Promise<TableInfo[]> {
  return t.asAdmin((q) =>
    q<TableInfo>(`
      SELECT c.relname AS name,
             pg_get_userbyid(c.relowner) AS owner,
             c.relrowsecurity AS rls,
             EXISTS (SELECT 1 FROM pg_attribute a
                     WHERE a.attrelid = c.oid AND a.attname = 'company_id' AND NOT a.attisdropped) AS has_company_id,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
             (SELECT count(*)::int FROM pg_policy p
               WHERE p.polrelid = c.oid
                 AND p.polroles IS DISTINCT FROM ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'app_user')]::oid[]
             ) AS non_app_user_policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      ORDER BY c.relname`),
  );
}

describe('RLS meta', () => {
  it('the tenancy tables exist (sanity: the meta-test is looking at something)', async () => {
    const names = (await publicTables()).map((r) => r.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'companies',
        'users',
        'memberships',
        'enrolled_devices',
        'units',
        'items',
        'item_unit_conversions',
        'locations',
        'batches',
        'stock_movements',
        'stock_levels',
        'item_costs',
        'employees',
        'products',
        'product_steps',
        'production_runs',
        'step_events',
        'ai_proposals',
        'material_usages',
        'projects',
        'project_budgets',
        'project_budget_lines',
        'audit_log',
      ]),
    );
  });

  it('every non-allowlisted table has company_id (or is companies), RLS on, a policy, owner app_owner', async () => {
    const problems: string[] = [];
    for (const tb of await publicTables()) {
      if (ALLOWLIST.has(tb.name)) continue;
      if (!tb.has_company_id && tb.name !== 'companies') problems.push(`${tb.name}: no company_id`);
      if (!tb.rls) problems.push(`${tb.name}: RLS not enabled`);
      if (tb.policies < 1) problems.push(`${tb.name}: no policy`);
      if (tb.owner !== 'app_owner') problems.push(`${tb.name}: owner is ${tb.owner}`);
    }
    expect(problems).toEqual([]);
  });

  it('users (allowlisted, global) still has RLS, a policy and owner app_owner', async () => {
    const users = (await publicTables()).find((r) => r.name === 'users');
    expect(users).toMatchObject({ rls: true, owner: 'app_owner' });
    expect(users?.policies).toBeGreaterThan(0);
  });

  it('every policy is written TO app_user only', async () => {
    const bad = (await publicTables()).filter((r) => r.non_app_user_policies > 0).map((r) => r.name);
    expect(bad).toEqual([]);
  });

  it('app_user: no BYPASSRLS, owns no table, no DELETE or TRUNCATE on any table, nothing on schema_migrations', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ bypass: boolean; owned: number; deletable: string[] | null; migrations: boolean }>(`
        SELECT (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'app_user') AS bypass,
               (SELECT count(*)::int FROM pg_class WHERE relowner = (SELECT oid FROM pg_roles WHERE rolname = 'app_user')) AS owned,
               (SELECT array_agg(n.nspname || '.' || c.relname)
                  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
                   AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                   AND (has_table_privilege('app_user', c.oid, 'DELETE') OR has_table_privilege('app_user', c.oid, 'TRUNCATE'))
               ) AS deletable,
               has_table_privilege('app_user', 'public.schema_migrations', 'SELECT,INSERT,UPDATE') AS migrations`),
    );
    expect(rows[0]).toEqual({ bypass: false, owned: 0, deletable: null, migrations: false });
  });
});
