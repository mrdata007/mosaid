import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { BOT_INFO_URL, DEFAULT_LIST_PATH, checkPortalPath, limitsFromEnv, userAgent } from '../notices/config.js';
import { PoliteFetcher, realClock } from '../notices/fetcher.js';
import { readNoticeList } from '../notices/list.js';
import { parseRobots } from '../notices/robots.js';
import { noticePages, overrideFromEnv } from '../notices/permission.js';
import { asImporter } from '../notices/store.js';
import { consultationKey, harvestPv } from '../notices/pv.js';
import { MarchesError } from '../marches/worker.js';
import { openAdminDb, requireEnv } from './pg-db.js';

const { values: v } = parseArgs({
  options: {
    url: { type: 'string' },
    ref: { type: 'string' },
    org: { type: 'string' },
    smoke: { type: 'boolean' },
    batch: { type: 'boolean' },
    region: { type: 'string' },
    'estimate-ht': { type: 'string' },
    'opening-date': { type: 'string' },
    'vat-rate-bp': { type: 'string' },
  },
});
const limits = limitsFromEnv(process.env);
const override = overrideFromEnv(process.env);
const listPath = checkPortalPath(process.env.NOTICE_LIST_PATH || DEFAULT_LIST_PATH);
const fetcher = new PoliteFetcher(
  fetch,
  realClock,
  limits,
  userAgent(process.env.NOTICE_BOT_INFO_URL || BOT_INFO_URL),
  override
    ? { covers: noticePages(listPath, { lots: !!override.lot_pages }), pagerForm: !!override.pager_form, log: console.info }
    : null,
);
const single = v.batch ? null : consultationKey({ portalUrl: v.url, refConsultation: v.ref, orgAcronyme: v.org });
if (v.batch && (v.smoke || v.url || v.ref || v.org || v.region || v['estimate-ht'] || v['opening-date'] || v['vat-rate-bp'])) {
  throw new Error('batch_requires_per_document_metadata');
}
const rawDir = join(requireEnv('NOTICE_RAW_DIR'), 'pv');
const robots = await fetcher.robotsTxt();
if (robots.kind !== 'ok') throw new Error('robots_unavailable');
fetcher.setRobots(parseRobots(robots.body));
const list = single
  ? null
  : await readNoticeList(fetcher, listPath, {
      maxRequests: limits.maxListPages,
      wanted: Infinity,
      pager: !!override?.pager_form,
    });
if (list?.stop) throw new Error(list.stop);
if (list && (list.firstPage !== 'ok' || list.ended === 'error')) throw new Error('unreadable_notice_list');
const db = v.smoke ? null : await openAdminDb(requireEnv('DATABASE_NOTICE_URL'));
try {
  for (const key of single ? [single] : list!.keys) {
    const metadata = {
      region: v.region,
      estimateHt: v['estimate-ht'],
      vatRateBp: v['vat-rate-bp'],
      ...(v['opening-date'] ? { openingDate: v['opening-date'] } : {}),
    };
    try {
      const count = await harvestPv(
        fetcher,
        key,
        rawDir,
        async (exhibits) => {
          if (!db) {
            for (const {raw,pv} of exhibits) {
              const sha256 = createHash('sha256').update(raw).digest('hex');
              console.info(JSON.stringify({key, sha256, source:pv.meta.sourceUrl, media:pv.meta.mediaType,
                encoding:pv.meta.encoding, category:pv.meta.category, lots:pv.lots.map(l=>({lot:l.lotNo,
                  official:l.bids.filter(b=>b.officialWinner).map(b=>b.competitorName), ...l.audit}))}));
              if (pv.lots.some(l=>!l.audit.rankingApplicable || l.audit.divergenceFlag !== false || l.audit.theoreticalWinners.length !== 1)) process.exitCode=1;
            }
            if (!exhibits.some(({pv})=>pv.meta.mediaType==='application/pdf')) process.exitCode=1;
            return;
          }
          await asImporter(
            db,
            `SELECT app.import_tender_pv(e->'meta', decode(e->>'file','base64'), e->'lots')
          FROM jsonb_array_elements($1::jsonb) AS e`,
            [JSON.stringify(exhibits.map(({ raw, pv }) => ({ ...pv, file: raw.toString('base64') })))],
          );
        },
        metadata,
      );
      if (v.smoke && !count) process.exitCode=1;
      console.info(key.org, key.ref, count ? 'published' : 'no_published_pv', count);
    } catch (err) {
      if (!v.batch || !(err instanceof MarchesError) || err.status !== 422) throw err;
      console.error(key.org, key.ref, err.code);
      process.exitCode = 1;
    }
  }
} finally {
  await db?.close();
}
