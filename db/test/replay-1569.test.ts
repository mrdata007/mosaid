import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createTestDb, MIGRATIONS_DIR } from '../src/testing.js';

it('replays the raw 1569 SQL on an already migrated database without the migration runner', async () => {
  const test = await createTestDb();
  try {
    const sql = await readFile(join(MIGRATIONS_DIR, '1569_contact_directory_crm_teams.sql'), 'utf8');
    const schema = () => test.db.query(`SELECT c.relname, c.relkind, c.relowner, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace ORDER BY c.relname`);
    const before = await schema();
    await test.db.exec(sql);
    await test.db.exec(sql);
    expect(await schema()).toEqual(before);
  } finally {
    await test.db.close();
  }
}, 600_000);
