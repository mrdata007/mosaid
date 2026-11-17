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

  // Refuse to run anything if an already-applied file was edited.
  for (const f of files) {
    const prev = applied.get(f.version);
    if (prev !== undefined && prev !== f.checksum) throw new Error('migration_changed');
  }

  const done: string[] = [];
  for (const f of files) {
    if (applied.has(f.version)) continue;
    await db.exec('BEGIN');
    try {
      await db.exec(f.sql);
      await db.query('INSERT INTO public.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [
        f.version,
        f.name,
        f.checksum,
      ]);
      await db.exec('COMMIT');
    } catch (err) {
      await db.exec('ROLLBACK');
      throw err;
    }
    done.push(f.version);
  }
  return done;
}
