// Meta-test: every cost document can be linked to a project (spec 6.11, 8).
//
// COST_TABLES lists every table whose rows carry a cost that belongs to a job.
// EVERY LATER PLAN THAT ADDS A COST DOCUMENT (supplier invoice, expense, payslip line, ...) MUST ADD
// ITS TABLE HERE, with a project_id column and a foreign key to projects.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';

// Plan 3 (0026): supplier_invoice_lines — lines without a stock item (transport, subcontracting).
// Plan 3 (0034): expenses — paid on the spot, by photo.
// Projets (0066): timesheet_lines — validated lines are labour of the job.
export const COST_TABLES = ['stock_movements', 'production_runs', 'supplier_invoice_lines', 'expenses', 'timesheet_lines'] as const;

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

interface ProjectLink {
  table_name: string;
  has_project_id: boolean;
  fk_to_projects: boolean;
}

async function projectLinks(): Promise<ProjectLink[]> {
  return t.asAdmin((q) =>
    q<ProjectLink>(`
      SELECT c.relname AS table_name,
             EXISTS (SELECT 1 FROM pg_attribute a
                      WHERE a.attrelid = c.oid AND a.attname = 'project_id' AND NOT a.attisdropped) AS has_project_id,
             EXISTS (SELECT 1 FROM pg_constraint k
                      WHERE k.conrelid = c.oid AND k.contype = 'f'
                        AND k.confrelid = 'public.projects'::regclass
                        AND (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'project_id') = ANY (k.conkey)
                    ) AS fk_to_projects
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
       ORDER BY c.relname`),
  );
}

describe('cost tables meta', () => {
  it('each table in COST_TABLES has a project_id column with a foreign key to projects', async () => {
    const links = await projectLinks();
    for (const name of COST_TABLES) {
      expect(links.find((l) => l.table_name === name)).toEqual({ table_name: name, has_project_id: true, fk_to_projects: true });
    }
  });

  it('every table with a project_id column has the foreign key to projects (no loose project links)', async () => {
    const loose = (await projectLinks()).filter((l) => l.has_project_id && !l.fk_to_projects).map((l) => l.table_name);
    expect(loose).toEqual([]);
  });
});
