import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { seedCompany } from '../src/seed.js';
import { expect, it } from 'vitest';
import { createTestDb, MIGRATIONS_DIR } from '../src/testing.js';

it('replays the raw 1562 SQL on an already migrated database without the migration runner', async () => {
  const test = await createTestDb();
  try {
    const sql = await readFile(join(MIGRATIONS_DIR, '1562_projects_workspace_actions.sql'), 'utf8');
    const schema = () => test.db.query(`SELECT c.relname, c.relkind, c.relowner, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace ORDER BY c.relname`);
    const co = await seedCompany(test, 'TEST initial project and filing rule');
    const owner = { companyId: co.companyId, userId: co.userIds.owner };
    const id = async (sql: string, args: unknown[] = []) => (await test.asUser(owner,
      q => q<{ id: string }>(sql, args)))[0]!.id;
    const project = await id("SELECT app.project_create_once(gen_random_uuid(), 'TEST project', 'placeholder:web', '{}') AS id");
    await id('SELECT app.project_collaborator_once(gen_random_uuid(), $1, $2, 0, true) AS id', [project, co.userIds.worker]);
    await id("SELECT app.project_file_once(gen_random_uuid(), $1, 0, 'archive') AS id", [project]);
    const folder = (name: string) => id("SELECT app.drive_save_folder_once(gen_random_uuid(), NULL, NULL, $1, '', 0) AS id", [name]);
    const source = await folder('TEST inbox');
    const destination = await folder('TEST archive');
    const rule = await id(`SELECT app.drive_save_workspace_action_once(
      gen_random_uuid(), $1, NULL, 0, 'TEST classer', $2, NULL, true) AS id`, [source, destination]);
    const snapshot = () => test.asAdmin(async q => ({
      project: await q('SELECT filing_state, filing_version FROM projects WHERE company_id=$1 AND id=$2', [co.companyId, project]),
      roster: await q('SELECT user_id, assigned, revision FROM project_collaborators WHERE company_id=$1 AND project_id=$2',
        [co.companyId, project]),
      rule: await q('SELECT folder_id, destination_id, enabled, revision FROM drive_workspace_actions WHERE company_id=$1 AND id=$2',
        [co.companyId, rule]),
      audit: await q(`SELECT table_name, action, user_id, old_row, new_row FROM audit_log WHERE company_id=$1
        AND table_name IN ('projects','project_collaborators','drive_workspace_actions') ORDER BY table_name, action, new_row::text`,
        [co.companyId]),
    }));
    const initial = await snapshot();
    expect(initial.project).toEqual([{ filing_state: 'archived', filing_version: 1 }]);
    expect(initial.roster).toEqual([{ user_id: co.userIds.worker, assigned: true, revision: 1 }]);
    expect(initial.rule).toEqual([{ folder_id: source, destination_id: destination, enabled: true, revision: 1 }]);
    expect(initial.audit.length).toBeGreaterThanOrEqual(4);
    const before = await schema();
    await test.db.exec(sql);
    await test.db.exec(sql);
    expect(await schema()).toEqual(before);
    expect(await snapshot()).toEqual(initial);
  } finally {
    await test.db.close();
  }
}, 600_000);
