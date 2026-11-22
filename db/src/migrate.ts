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

  // Only published preview files may advance to their exact successors.
  const superseded = new Map<string, string>();
  const sales = files.find(f => f.version === '0543');
  for (const f of files) {
    const prev = applied.get(f.version);
    if (prev === undefined || prev === f.checksum) continue;
    const knownVat = f.version === '0318' && f.name === 'ledger_vat_frozen_rates' &&
      prev === '8716ad629721f579421b9cb598c6714108acfa3426a13b1788d2b892d25a43ff' &&
      f.checksum === '3d1befd5598628a156eace729011333e6ee0981f1a6ec6e864cbf2060a497aeb';
    const knownSales = f.version === '0324' && f.name === 'sales_vat_exemptions' &&
      (prev === '52ec02d34533903b2b352ccf9b6487499f128f5d128fca1c9d3d0ccf17c6ac0f' ||
       prev === 'a600102e6d0125c2f50c00866e8d0b9bf80e7133171daf8a15f454612ddd1235') &&
      f.checksum === '16f81d287e0c9ae21aa28992da92f3ce363008c5c2ec8343d98d508acc58517d' &&
      sales?.name === 'sales_invoice_vat_evidence';
    const knownRas = f.version === '0325' && f.name === 'ras_receivable_routing' &&
      prev === '064d1ce8655e3d72c9b6688a93688e739b8bb6905ace22089e2018481bb91266' &&
      f.checksum === 'eeb5449acba0ad9624c97aee7091bdb1bbbdc7c1c06afa3bcd48753edb3de280';
    if (!knownVat && !knownSales && !knownRas) throw new Error('migration_changed');
    superseded.set(f.version, prev);
  }

  const done: string[] = [];
  for (const f of files) {
    const previous = superseded.get(f.version);
    if (applied.has(f.version) && previous === undefined) continue;
    await db.exec('BEGIN');
    try {
      if (previous !== undefined) {
        const [locked] = await db.query<{ checksum: string }>(
          'SELECT checksum FROM public.schema_migrations WHERE version=$1 FOR UPDATE', [f.version],
        );
        if (locked?.checksum === f.checksum) {
          await db.exec('COMMIT');
          continue;
        }
        if (locked?.checksum !== previous) throw new Error('migration_changed');
        // 0326 already installed the checkpoint-aware filer. Replaying 0325 on
        // that installation could replace the later settlement rules from 0329.
        const filerAlreadyUpgraded = f.version === '0325' && (await db.query(
          "SELECT 1 FROM public.schema_migrations WHERE version='0326'",
        )).length > 0;
        if (!filerAlreadyUpgraded) await db.exec(f.sql);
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
