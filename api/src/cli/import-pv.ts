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
if (v.batch && (v.url || v.ref || v.org || v.region || v['estimate-ht'] || v['opening-date'] || v['vat-rate-bp'])) {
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
const db = await openAdminDb(requireEnv('DATABASE_NOTICE_URL'));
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
          await asImporter(
            db,
            `SELECT app.import_tender_pv(e->'meta', decode(e->>'file','base64'), e->'lots')
          FROM jsonb_array_elements($1::jsonb) AS e`,
            [JSON.stringify(exhibits.map(({ raw, pv }) => ({ ...pv, file: raw.toString('base64') })))],
          );
        },
        metadata,
      );
      console.info(key.org, key.ref, count ? 'published' : 'no_published_pv', count);
    } catch (err) {
      if (!v.batch || !(err instanceof MarchesError) || err.status !== 422) throw err;
      console.error(key.org, key.ref, err.code);
      process.exitCode = 1;
    }
  }
} finally {
  await db.close();
}
