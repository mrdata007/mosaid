// `npm run guide-leads-sync -- [--dry-run]`
// 1591: retries the Brevo double opt-in call of the guide 2027 leads not yet sent (Brevo was down, the key was not set yet,
// or the daily cap GUIDE_BREVO_DAILY_MAX was reached). The form calls Brevo itself at once; this job only catches up.
// Started every 15 minutes by deploy/systemd/mosaid-guide-leads-sync.timer, or by hand: deploy/mosaid.sh guide-leads-sync.
// Environment: DATABASE_ADMIN_URL (the migration login; statements run as app_auth), BREVO_GUIDE_LIST_ID,
// BREVO_GUIDE_DOI_TEMPLATE_ID, GUIDE_BREVO_DAILY_MAX (default 150), and the Brevo e-mail settings RECOVERY_EMAIL_URL / _KEY /
// _AUTH / _FORMAT (the key). Not configured: nothing is sent (exit 0).
// Each row is claimed in the database before the call (one run only, never twice after a 2xx). Prints counts and error
// codes only, never an address, a name or a key. Exit 0 = ran; 1 = configuration error; 2 = a row failed for good.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { providerFromEnv } from '../auth/recovery-http.js';
import { GUIDE_SECTORS, guideBrevoConfig, guideSettingsFromEnv, sendGuideDoi, type GuideBrevoResult, type GuideLead } from '../mail/brevo-guide.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export const SYNC_BATCH = 50;

export interface GuideSyncSummary {
  claimed: number;
  sent: number;
  retry: number;
  failed: number;
  errors: Record<string, number>;
}

async function asAuth<T>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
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

interface ClaimRow {
  lead_id: string;
  email: string;
  first_name: string;
  sector: string;
  language: string;
  source: string | null;
}

/** Claims up to `batch` waiting leads (one transaction), then calls Brevo for each and stores each outcome. */
export async function runGuideLeadsSync(
  db: Db,
  send: (lead: GuideLead) => Promise<GuideBrevoResult>,
  opts: { brevoDailyMax: number; batch?: number },
): Promise<GuideSyncSummary> {
  const s: GuideSyncSummary = { claimed: 0, sent: 0, retry: 0, failed: 0, errors: {} };
  const rows = await asAuth<ClaimRow>(
    db,
    'SELECT lead_id::text, email, first_name, sector, language, source FROM auth.guide_lead_claim_batch($1, $2)',
    [opts.batch ?? SYNC_BATCH, opts.brevoDailyMax],
  );
  s.claimed = rows.length;
  for (const r of rows) {
    const lead: GuideLead = {
      email: r.email,
      firstName: r.first_name,
      sector: (GUIDE_SECTORS as readonly string[]).includes(r.sector) ? (r.sector as GuideLead['sector']) : 'autre',
      language: r.language === 'ar' ? 'ar' : 'fr',
      source: r.source,
    };
    let res: GuideBrevoResult;
    try {
      res = await send(lead);
    } catch {
      res = { ok: false, retry: true, error: 'network' };
    }
    await asAuth(db, 'SELECT auth.guide_lead_brevo_result($1::uuid, $2, $3, $4)', [r.lead_id, res.ok, res.ok ? null : res.error, res.ok ? null : res.retry]);
    if (res.ok) {
      s.sent += 1;
    } else {
      if (res.retry) s.retry += 1;
      else s.failed += 1;
      s.errors[res.error] = (s.errors[res.error] ?? 0) + 1;
    }
  }
  return s;
}

export function parseGuideSyncArgs(argv: string[]): { dryRun: boolean } {
  let dryRun = false;
  for (const x of argv) {
    if (x === '--dry-run') dryRun = true;
    else throw new Error('invalid_input');
  }
  return { dryRun };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let dryRun: boolean;
  let cfg: ReturnType<typeof guideBrevoConfig>;
  let settingsOn: boolean;
  let dailyMax: number;
  try {
    ({ dryRun } = parseGuideSyncArgs(process.argv.slice(2)));
    const settings = guideSettingsFromEnv(process.env);
    settingsOn = settings !== null;
    cfg = guideBrevoConfig(settings, providerFromEnv('RECOVERY_EMAIL', process.env, false));
    const raw = (process.env.GUIDE_BREVO_DAILY_MAX ?? '').trim();
    dailyMax = raw === '' ? 150 : Number(raw);
    if (!Number.isInteger(dailyMax) || dailyMax < 0) throw new Error('GUIDE_BREVO_DAILY_MAX');
  } catch (err) {
    console.error(`config_invalid: ${err instanceof Error ? err.message : 'unknown'}`);
    console.error('usage: guide-leads-sync [--dry-run]');
    process.exit(1);
  }
  if (!cfg || dryRun) {
    console.log(JSON.stringify({ live: false, guideOn: settingsOn, brevoReady: cfg !== null, dryRun }));
    process.exit(0);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const live = cfg;
    const s = await runGuideLeadsSync(db, (lead) => sendGuideDoi(live, lead), { brevoDailyMax: dailyMax });
    console.log(JSON.stringify({ live: true, ...s }));
    process.exitCode = s.failed > 0 ? 2 : 0;
  } finally {
    await db.close();
  }
}
