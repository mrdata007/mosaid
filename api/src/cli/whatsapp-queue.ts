// `npm run whatsapp-queue -- status [--failed-ids] | requeue (--id <msg_id> | --all) | purge [--days 30] [--dry-run]`
// Ops CLI for the WhatsApp pending media queue (1584 + 1585).
// Run as the migration login (DATABASE_ADMIN_URL, erp_migrator) inside the `ops` container.
// Uses SET LOCAL ROLE app_auth for auth.whatsapp_requeue_failed_media / auth.whatsapp_purge_failed_media
// (erp_migrator holds ADMIN OPTION on app_auth via deploy/roles.sql, matching send-billing-mails.ts).
// Zero PII is ever printed: no phones, captions, media IDs, company/user names, or user IDs.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export const DEFAULT_PURGE_DAYS = 30;

export interface WhatsAppQueueStatusRow {
  status: string;
  last_error: string;
  count: number;
}

export interface WhatsAppFailedIdRow {
  provider_message_id: string;
  last_error: string;
  failed_at: string;
}

async function asAuthQuery<T>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec('BEGIN');
  try {
    await db.exec('SET LOCAL ROLE app_auth');
    const rows = await db.query<T>(sql, params);
    await db.exec('COMMIT');
    return rows;
  } catch (err) {
    await db.exec('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

export async function getWhatsAppQueueStatus(db: Db): Promise<WhatsAppQueueStatusRow[]> {
  return db.query<WhatsAppQueueStatusRow>(
    `SELECT status, coalesce(last_error, '') AS last_error, count(*)::int AS count
       FROM public.whatsapp_pending_media
      GROUP BY status, coalesce(last_error, '')
      ORDER BY status, last_error`,
  );
}

export async function getWhatsAppFailedIds(db: Db): Promise<WhatsAppFailedIdRow[]> {
  return db.query<WhatsAppFailedIdRow>(
    `SELECT provider_message_id,
            coalesce(last_error, '') AS last_error,
            coalesce(failed_at, created_at)::text AS failed_at
       FROM public.whatsapp_pending_media
      WHERE status = 'failed'
      ORDER BY coalesce(failed_at, created_at) DESC, provider_message_id`,
  );
}

export async function requeueWhatsAppFailed(
  db: Db,
  opts: { id?: string } = {},
): Promise<number> {
  const id = opts.id !== undefined ? opts.id.trim() : null;
  if (id !== null && id.length === 0) throw new Error('invalid_input');
  const rows = await asAuthQuery<{ n: number }>(
    db,
    'SELECT auth.whatsapp_requeue_failed_media($1::text) AS n',
    [id],
  );
  return Number(rows[0]?.n ?? 0);
}

export async function purgeWhatsAppFailed(
  db: Db,
  opts: { days?: number; dryRun?: boolean } = {},
): Promise<number> {
  const days = opts.days ?? DEFAULT_PURGE_DAYS;
  if (!Number.isInteger(days) || days < 1) throw new Error('invalid_input');
  const rows = await asAuthQuery<{ n: number }>(
    db,
    'SELECT auth.whatsapp_purge_failed_media($1::integer, $2::boolean) AS n',
    [days, Boolean(opts.dryRun)],
  );
  return Number(rows[0]?.n ?? 0);
}

export type WhatsAppQueueCommand =
  | { cmd: 'status'; failedIds: boolean }
  | { cmd: 'requeue'; id?: string }
  | { cmd: 'purge'; days: number; dryRun: boolean };

export function parseWhatsAppQueueArgs(argv: string[]): WhatsAppQueueCommand {
  const [cmd, ...rest] = argv;
  if (cmd === 'status') {
    if (rest.length === 0) return { cmd: 'status', failedIds: false };
    if (rest.length === 1 && rest[0] === '--failed-ids') return { cmd: 'status', failedIds: true };
    throw new Error('invalid_input');
  }
  if (cmd === 'requeue') {
    let id: string | undefined;
    let all = false;
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === '--id') {
        const val = rest[i + 1];
        if (!val || val.trim().length === 0 || val.startsWith('--')) throw new Error('invalid_input');
        id = val.trim();
        i += 1;
      } else if (arg === '--all') {
        all = true;
      } else {
        throw new Error('invalid_input');
      }
    }
    if ((id !== undefined) === all) throw new Error('invalid_input');
    return { cmd: 'requeue', ...(id !== undefined ? { id } : {}) };
  }
  if (cmd === 'purge') {
    let days = DEFAULT_PURGE_DAYS;
    let dryRun = false;
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === '--days') {
        const raw = rest[i + 1];
        const parsed = raw !== undefined ? Number(raw) : Number.NaN;
        if (!Number.isInteger(parsed) || parsed < 1) throw new Error('invalid_input');
        days = parsed;
        i += 1;
      } else if (arg === '--dry-run') {
        dryRun = true;
      } else {
        throw new Error('invalid_input');
      }
    }
    return { cmd: 'purge', days, dryRun };
  }
  throw new Error('invalid_input');
}

const USAGE =
  'usage: whatsapp-queue status [--failed-ids] | requeue (--id <provider_message_id> | --all) | purge [--days N] [--dry-run]';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let parsed: WhatsAppQueueCommand;
  try {
    parsed = parseWhatsAppQueueArgs(process.argv.slice(2));
  } catch {
    console.error(USAGE);
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    if (parsed.cmd === 'status') {
      if (parsed.failedIds) {
        const rows = await getWhatsAppFailedIds(db);
        if (rows.length === 0) {
          console.log('whatsapp_pending_media: no failed rows');
        } else {
          for (const r of rows) {
            console.log(`${r.provider_message_id}\t${r.last_error || '-'}\t${r.failed_at}`);
          }
        }
      } else {
        const rows = await getWhatsAppQueueStatus(db);
        if (rows.length === 0) {
          console.log('whatsapp_pending_media: empty');
        } else {
          for (const r of rows) {
            console.log(`${r.status}\t${r.last_error || '-'}\t${r.count}`);
          }
        }
      }
    } else if (parsed.cmd === 'requeue') {
      const n = await requeueWhatsAppFailed(db, {
        ...(parsed.id !== undefined ? { id: parsed.id } : {}),
      });
      console.log(`whatsapp failed rows requeued: ${n}`);
    } else {
      const n = await purgeWhatsAppFailed(db, { days: parsed.days, dryRun: parsed.dryRun });
      const verb = parsed.dryRun ? 'would purge' : 'purged';
      console.log(`whatsapp failed rows ${verb} (older than ${parsed.days} days): ${n}`);
    }
  } finally {
    await db.close();
  }
}
