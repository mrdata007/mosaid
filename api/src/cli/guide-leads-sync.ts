// `npm run guide-leads-sync -- [sync [--dry-run] | status | requeue | purge [--months N] [--dry-run]]`
// 1610: the free guide 2027 leads, ops side. NOT part of the API process.
//   sync     (default; deploy/systemd/mosaid-guide-leads-sync.timer, every 15 minutes; deploy/mosaid.sh guide-leads-sync)
//            Retries the Brevo double opt-in of the leads not yet sent (Brevo down, key not set yet, day's cap reached),
//            NEWEST first, growing delays per lead (15 min, 1 h, 3 h, 6 h, 12 h, 24 h ...; given up after 9 calls).
//            Then applies the retention rule (leads older than 24 months are deleted).
//            One phone alert per run at most, and only when this run gave up leads (count only); one a day when the
//            Brevo cap is reached (shared with the API).
//   status   counts only (total, sent, waiting, given up, Brevo calls today). deploy/mosaid.sh guide-leads-status
//   requeue  re-arms every given-up lead (after a Brevo fix). deploy/mosaid.sh guide-leads-requeue
//   purge    the retention rule by hand (default 24 months).
// Environment: DATABASE_ADMIN_URL (the migration login; statements run as app_auth), BREVO_GUIDE_LIST_ID,
// BREVO_GUIDE_DOI_TEMPLATE_ID, GUIDE_BREVO_DAILY_MAX (default 100), the Brevo e-mail settings RECOVERY_EMAIL_URL / _KEY /
// _AUTH / _FORMAT (the key), ALERT_NTFY_URL (phone alert; empty = none). Brevo not configured: sync sends nothing.
// Each row is claimed in the database before the call (one run only, never twice after a 2xx). Prints counts and error
// codes only, never an address, a name or a key. Exit 0 = ran; 1 = configuration error.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { providerFromEnv } from '../auth/recovery-http.js';
import { GUIDE_OFFERS, GUIDE_SECTORS, guideBrevoConfig, guideSettingsFromEnv, packBtpSettingsFromEnv, sendGuideDoi, type GuideBrevoConfig, type GuideBrevoResult, type GuideLead, type GuideOffer } from '../mail/brevo-guide.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export const SYNC_BATCH = 50;
export const RETENTION_MONTHS = 24;

export interface GuideSyncSummary {
  claimed: number;
  sent: number;
  retry: number;
  givenUp: number;
  errors: Record<string, number>;
  /** Leads given up in total (this run and before): `guide-leads-requeue` re-arms them. */
  givenUpTotal: number;
  waiting: number;
  callsToday: number;
  capHit: boolean;
  purged: number;
  /** The phone alerts of this run (no personal data). */
  alerts: string[];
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
  offer: string;
  email: string;
  first_name: string;
  sector: string;
  language: string;
  source: string | null;
}

export interface FunnelAttributionRow {
  kind: string;
  offer_or_plan: string;
  language: string;
  source: string;
  utm_source: string;
  utm_campaign: string;
  total: number;
}

export async function funnelAttributionSummary(db: Db, days = 30): Promise<FunnelAttributionRow[]> {
  return asAuth<FunnelAttributionRow>(
    db,
    'SELECT kind, offer_or_plan, language, source, utm_source, utm_campaign, total FROM auth.funnel_attribution_summary($1)',
    [days],
  );
}

export interface GuideStatus {
  total: number;
  synced: number;
  waiting: number;
  given_up: number;
  calls_today: number;
}

export async function guideLeadStatus(db: Db): Promise<GuideStatus> {
  const [s] = await asAuth<GuideStatus>(db, 'SELECT total, synced, waiting, given_up, calls_today FROM auth.guide_lead_status()');
  return s ?? { total: 0, synced: 0, waiting: 0, given_up: 0, calls_today: 0 };
}

export async function requeueGuideLeads(db: Db): Promise<number> {
  const [r] = await asAuth<{ n: number }>(db, 'SELECT auth.guide_lead_requeue() AS n');
  return Number(r?.n ?? 0);
}

export async function purgeGuideLeads(db: Db, months = RETENTION_MONTHS, dryRun = false): Promise<number> {
  const [r] = await asAuth<{ n: number }>(db, 'SELECT auth.guide_leads_purge($1, $2) AS n', [months, dryRun]);
  return Number(r?.n ?? 0);
}

/** Claims up to `batch` waiting leads (newest first), calls Brevo for each, stores each outcome, purges, counts. */
export async function runGuideLeadsSync(
  db: Db,
  send: (lead: GuideLead) => Promise<GuideBrevoResult>,
  opts: { brevoDailyMax: number; batch?: number; offers?: readonly GuideOffer[] },
): Promise<GuideSyncSummary> {
  const s: GuideSyncSummary = { claimed: 0, sent: 0, retry: 0, givenUp: 0, errors: {}, givenUpTotal: 0, waiting: 0, callsToday: 0, capHit: false, purged: 0, alerts: [] };
  const offers = opts.offers && opts.offers.length > 0 ? [...opts.offers] : [...GUIDE_OFFERS];
  const rows = await asAuth<ClaimRow>(
    db,
    'SELECT lead_id::text, offer, email, first_name, sector, language, source FROM auth.guide_lead_claim_batch_offers($1, $2, $3::text[])',
    [opts.batch ?? SYNC_BATCH, opts.brevoDailyMax, offers],
  );
  s.claimed = rows.length;
  for (const r of rows) {
    const lead: GuideLead = {
      offer: r.offer === 'pack-btp' ? 'pack-btp' : 'guide-2027',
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
    const [out] = await asAuth<{ r: string }>(db, 'SELECT auth.guide_lead_brevo_result($1::uuid, $2, $3, $4) AS r', [
      r.lead_id,
      res.ok,
      res.ok ? null : res.error,
      res.ok ? null : res.retry,
    ]);
    if (res.ok) s.sent += 1;
    else s.errors[res.error] = (s.errors[res.error] ?? 0) + 1;
    if (out?.r === 'retry') s.retry += 1;
    if (out?.r === 'given_up') s.givenUp += 1;
  }
  s.purged = await purgeGuideLeads(db);
  const st = await guideLeadStatus(db);
  s.givenUpTotal = st.given_up;
  s.waiting = st.waiting;
  s.callsToday = st.calls_today;
  s.capHit = st.calls_today >= opts.brevoDailyMax && st.waiting > 0;
  if (s.capHit) {
    const [a] = await asAuth<{ r: boolean }>(db, 'SELECT auth.guide_brevo_cap_alert_once($1) AS r', [opts.brevoDailyMax]);
    if (a?.r) s.alerts.push(`Mosaid guide 2027 : plafond du jour atteint (${opts.brevoDailyMax} e-mails Brevo). ${st.waiting} contact(s) attendent demain.`);
  }
  if (s.givenUp > 0) {
    const codes = Object.keys(s.errors).sort().join(', ');
    s.alerts.push(
      `Mosaid guide 2027 : ${s.givenUp} contact(s) abandonné(s) après les essais Brevo (${codes}); ${st.given_up} en tout. Après correction : deploy/mosaid.sh guide-leads-requeue`,
    );
  }
  return s;
}

/** One awaited ntfy post (the process exits right after). Never throws; no personal data in the text. */
async function phoneAlert(url: string | undefined, text: string): Promise<void> {
  const target = url?.trim();
  if (!target) return;
  try {
    await fetch(target, { method: 'POST', headers: { Title: 'Mosaid guide 2027', Tags: 'warning' }, body: text, signal: AbortSignal.timeout(5_000), redirect: 'error' });
  } catch {
    console.error('guide-leads-sync: alert not sent');
  }
}

export type GuideCommand =
  | { cmd: 'sync'; dryRun: boolean }
  | { cmd: 'status' }
  | { cmd: 'requeue' }
  | { cmd: 'purge'; months: number; dryRun: boolean }
  | { cmd: 'funnel'; days: number };

export function parseGuideSyncArgs(argv: string[]): GuideCommand {
  const [first, ...tail] = argv;
  const implicit = first === undefined || first.startsWith('--');
  const cmd = implicit ? 'sync' : first;
  const rest = implicit ? argv : tail;
  if (cmd === 'sync') {
    let dryRun = false;
    for (const x of rest) {
      if (x === '--dry-run') dryRun = true;
      else throw new Error('invalid_input');
    }
    return { cmd: 'sync', dryRun };
  }
  if (cmd === 'status' || cmd === 'requeue') {
    if (rest.length > 0) throw new Error('invalid_input');
    return { cmd };
  }
  if (cmd === 'purge') {
    let months = RETENTION_MONTHS;
    let dryRun = false;
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--dry-run') dryRun = true;
      else if (rest[i] === '--months') {
        months = Number(rest[i + 1]);
        if (!Number.isInteger(months) || months < 1) throw new Error('invalid_input');
        i += 1;
      } else throw new Error('invalid_input');
    }
    return { cmd: 'purge', months, dryRun };
  }
  if (cmd === 'funnel') {
    let days = 30;
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--days') {
        days = Number(rest[i + 1]);
        if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('invalid_input');
        i += 1;
      } else throw new Error('invalid_input');
    }
    return { cmd: 'funnel', days };
  }
  throw new Error('invalid_input');
}

const USAGE = 'usage: guide-leads-sync [sync [--dry-run] | status | requeue | purge [--months N] [--dry-run] | funnel [--days N]]';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let parsed: GuideCommand;
  const cfgByOffer: Partial<Record<GuideOffer, GuideBrevoConfig>> = {};
  let settingsOn = false;
  let dailyMax = 100;
  try {
    parsed = parseGuideSyncArgs(process.argv.slice(2));
    const provider = providerFromEnv('RECOVERY_EMAIL', process.env, false);
    const guideSettings = guideSettingsFromEnv(process.env);
    const packSettings = packBtpSettingsFromEnv(process.env);
    settingsOn = guideSettings !== null || packSettings !== null;
    const guideCfg = guideBrevoConfig(guideSettings, provider);
    const packCfg = guideBrevoConfig(packSettings, provider);
    if (guideCfg) cfgByOffer['guide-2027'] = guideCfg;
    if (packCfg) cfgByOffer['pack-btp'] = packCfg;
    const raw = (process.env.GUIDE_BREVO_DAILY_MAX ?? '').trim();
    dailyMax = raw === '' ? 100 : Number(raw);
    if (!Number.isInteger(dailyMax) || dailyMax < 0) throw new Error('GUIDE_BREVO_DAILY_MAX');
  } catch (err) {
    console.error(`config_invalid: ${err instanceof Error ? err.message : 'unknown'}`);
    console.error(USAGE);
    process.exit(1);
  }
  const readyOffers = Object.keys(cfgByOffer) as GuideOffer[];
  if (parsed.cmd === 'sync' && parsed.dryRun) {
    console.log(JSON.stringify({ live: false, guideOn: settingsOn, brevoReady: readyOffers.length > 0, offers: readyOffers, dryRun: parsed.dryRun }));
    process.exit(0);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    if (parsed.cmd === 'status') {
      console.log(JSON.stringify(await guideLeadStatus(db)));
    } else if (parsed.cmd === 'requeue') {
      console.log(`guide leads re-armed: ${await requeueGuideLeads(db)}`);
    } else if (parsed.cmd === 'purge') {
      const n = await purgeGuideLeads(db, parsed.months, parsed.dryRun);
      console.log(`guide leads older than ${parsed.months} months ${parsed.dryRun ? 'to delete' : 'deleted'}: ${n}`);
    } else if (parsed.cmd === 'funnel') {
      console.log(JSON.stringify(await funnelAttributionSummary(db, parsed.days)));
    } else if (readyOffers.length === 0) {
      // Brevo not configured: nothing is sent; the retention rule still applies.
      console.log(JSON.stringify({ live: false, guideOn: settingsOn, brevoReady: false, purged: await purgeGuideLeads(db) }));
    } else {
      const s = await runGuideLeadsSync(
        db,
        (lead) => {
          const c = cfgByOffer[lead.offer ?? 'guide-2027'];
          if (!c) return Promise.resolve({ ok: false, retry: true, error: 'not_configured' });
          return sendGuideDoi(c, lead);
        },
        { brevoDailyMax: dailyMax, offers: readyOffers },
      );
      const { alerts, ...counts } = s;
      console.log(JSON.stringify({ live: true, ...counts }));
      for (const a of alerts) await phoneAlert(process.env.ALERT_NTFY_URL, a);
    }
  } finally {
    await db.close();
  }
}
