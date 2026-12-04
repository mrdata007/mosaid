import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { parseMasterKey, type MasterKey } from '../files/crypto.js';
import {
  catalog,
  copyBusinessRows,
  deleteBusinessRows,
  deletionTables,
  prepareCopy,
  withoutBusinessTriggers,
} from './company-copy-data.js';
import { beginFiles, publishFiles, reconcileFiles, stageCompanyFiles, uuidPattern } from './company-copy-files.js';
import { copyTables } from './company-copy-policy.js';
import { openAdminDb, requireEnv } from './pg-db.js';

async function operation<T>(db: Db, root: string, mode: 'clone' | 'delete', action: () => Promise<T>): Promise<T> {
  const lock = 'mosaid.test-company-operations';
  await db.query('SELECT pg_advisory_lock(hashtext($1))', [lock]);
  try {
    await reconcileFiles(db, root);
    // Copies need one source snapshot. Deletes need to see writes that finish
    // while their numbering fence acquires the exclusive writer lock.
    await db.exec(mode === 'delete' ? 'BEGIN ISOLATION LEVEL READ COMMITTED' : 'BEGIN ISOLATION LEVEL REPEATABLE READ');
    try {
      // Take the name reservation before acquiring the snapshot, including against ordinary creation.
      await db.exec('LOCK TABLE public.companies IN SHARE ROW EXCLUSIVE MODE');
      const result = await action();
      await db.exec('COMMIT');
      return result;
    } catch (err) {
      await db.exec('ROLLBACK');
      throw err;
    } finally {
      // A lost connection leaves the journal for the next command with a known commit outcome.
      await reconcileFiles(db, root);
    }
  } finally {
    await db.query('SELECT pg_advisory_unlock(hashtext($1))', [lock]);
  }
}

export async function cloneCompany(db: Db, root: string, master: MasterKey | null, sourceId: string, newName: string) {
  const source = sourceId.toLowerCase();
  const name = newName.trim();
  if (!uuidPattern.test(source) || !name) throw new Error('Expected a source company UUID and a new name');
  return operation(db, root, 'clone', async () => {
    if (!(await db.query('SELECT id FROM public.companies WHERE id=$1', [source])).length)
      throw new Error('Source company not found');
    if (
      (await db.query('SELECT id FROM public.companies WHERE lower(btrim(name))=lower($1) OR id::text=lower($1)', [name])).length
    ) {
      throw new Error('Target is an existing company');
    }
    await db.query('SELECT app._require_numbering_register_writer()');
    const id = randomUUID();
    if ((await db.query('SELECT 1 FROM numbering_register.retired_test_companies WHERE company_id=$1', [id])).length)
      throw new Error('Cannot reuse a retired test company UUID');
    const tables = await catalog(db);
    const journal = await beginFiles(root, id, 'clone');
    await prepareCopy(db, source, id);
    const files = await stageCompanyFiles(db, root, journal, source, id, master);
    const written = ['companies', ...copyTables, 'ai_budgets', 'mail_settings', 'company_file_keys', 'face_placeholders'];
    const summary = await withoutBusinessTriggers(db, written, async () => {
      const copied = await copyBusinessRows(db, tables, source, id, name);
      // 0653: a test copy keeps only 0 / 10 / 20 % active (copied 7 % / 14 % stay, inactive, for 2025 history).
      await db.query('SELECT app._vat_2026_test_company_rates($1)', [id]);
      return copied;
    });
    await publishFiles(root, journal, id);
    return { id, files, ...summary };
  });
}

export async function deleteTestCompany(db: Db, root: string, id: string) {
  if (!uuidPattern.test(id)) throw new Error('Expected a test company UUID');
  const companyId = id.toLowerCase();
  return operation(db, root, 'delete', async () => {
    const [company] = await db.query<{ name: string }>(
      `
      SELECT c.name FROM public.companies c JOIN app.test_companies t ON t.company_id=c.id
       WHERE c.id=$1 FOR UPDATE OF c`,
      [companyId],
    );
    if (!company?.name.endsWith('(copie test)'))
      throw new Error('Deletion requires a registered test company whose name ends in "(copie test)"');
    await db.query('SELECT app.numbering_register_record_test_company_retirement($1)', [companyId]);
    const tables = deletionTables(await catalog(db));
    await beginFiles(root, companyId, 'delete');
    await withoutBusinessTriggers(db, ['companies', ...tables], () => deleteBusinessRows(db, tables, companyId));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, id, name, ...extra] = process.argv.slice(2);
  if (
    !id ||
    extra.length ||
    !((command === 'clone-company' && name) || (command === 'delete-test-company' && name === undefined))
  ) {
    console.error('Usage: clone-company <source UUID> "<new name>" | delete-test-company <test UUID>');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const root = requireEnv('FILES_DIR');
    if (command === 'clone-company') {
      const master = parseMasterKey(process.env.FILES_MASTER_KEY, process.env.FILES_MASTER_KEY_ID);
      const result = await cloneCompany(db, root, master, id, name!);
      console.log('New company ' + result.id);
      for (const [table, count] of Object.entries(result.rows)) console.log(table + ' ' + count);
      console.log('Files copied ' + result.files + '\nContacts masked ' + result.contacts);
    } else {
      await deleteTestCompany(db, root, id);
      console.log('Deleted test company ' + id);
    }
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
}
