// Applies `NNNN_name.sql` files from a folder in order. Each file runs in its own transaction
// together with its schema_migrations row, so a broken file leaves no trace.
// Checksum = sha256 of the text with CRLF normalised to LF (repo lives on Windows + OneDrive).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from './db.js';

const FILE_RE = /^(\d{4})_([A-Za-z0-9_-]+)\.sql$/;

interface MigrationFile {
  version: string;
  name: string;
  sql: string;
  checksum: string;
}

export function checksum(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

async function loadFiles(dir: string): Promise<MigrationFile[]> {
  const entries = (await readdir(dir)).filter((f) => FILE_RE.test(f)).sort();
  const files: MigrationFile[] = [];
  const seen = new Set<string>();
  for (const file of entries) {
    const m = FILE_RE.exec(file);
    if (!m || m[1] === undefined || m[2] === undefined) continue;
    if (seen.has(m[1])) throw new Error(`duplicate migration version ${m[1]}`);
    seen.add(m[1]);
    const sql = await readFile(join(dir, file), 'utf8');
    files.push({ version: m[1], name: m[2], sql, checksum: checksum(sql) });
  }
  return files;
}

/** Applies pending migrations. Returns the versions applied by this call. */
export async function migrate(db: Db, dir: string): Promise<string[]> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version text PRIMARY KEY,
      name text NOT NULL,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
  `);

  const files = await loadFiles(dir);
  const applied = new Map(
    (await db.query<{ version: string; checksum: string }>('SELECT version, checksum FROM public.schema_migrations')).map(
      (r) => [r.version, r.checksum],
    ),
  );

  // One unpublished L2 build installed the sales gate in 0324 before Phase 1 took ownership
  // in 0543. Reapply the accounting-only SQL for that exact pair of releases. The existing
  // row keeps its original applied_at and receives the new checksum only after the SQL succeeds.
  const priorL2 = '52ec02d34533903b2b352ccf9b6487499f128f5d128fca1c9d3d0ccf17c6ac0f';
  const splitL2 = 'a600102e6d0125c2f50c00866e8d0b9bf80e7133171daf8a15f454612ddd1235';
  const sales = files.find(f => f.version === '0543');
  let upgrade: MigrationFile | undefined;
  // Validate the entire set before applying any pending or superseding SQL.
  for (const f of files) {
    const prev = applied.get(f.version);
    if (prev === undefined || prev === f.checksum) continue;
    if (f.version === '0324' && f.name === 'sales_vat_exemptions' && prev === priorL2 &&
        f.checksum === splitL2 && sales?.name === 'sales_invoice_vat_evidence') {
      upgrade = f;
    } else {
      throw new Error('migration_changed');
    }
  }

  const done: string[] = [];
  for (const f of files) {
    if (applied.has(f.version) && f !== upgrade) continue;
    await db.exec('BEGIN');
    try {
      if (f === upgrade) {
        const [locked] = await db.query<{ checksum: string }>(
          'SELECT checksum FROM public.schema_migrations WHERE version=$1 FOR UPDATE', [f.version],
        );
        if (locked?.checksum === f.checksum) {
          await db.exec('COMMIT');
          continue;
        }
        if (locked?.checksum !== priorL2) throw new Error('migration_changed');
        await db.exec(f.sql);
        await db.query('UPDATE public.schema_migrations SET checksum=$2 WHERE version=$1', [f.version, f.checksum]);
      } else {
        await db.exec(f.sql);
        await db.query('INSERT INTO public.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [
          f.version,
          f.name,
          f.checksum,
        ]);
      }
      await db.exec('COMMIT');
    } catch (err) {
      await db.exec('ROLLBACK');
      throw err;
    }
    done.push(f.version);
  }
  return done;
}
