import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PvUpload, z } from '@erp/contract';
import type { Db } from '../../../db/src/db.js';
import { consultationKey } from '../notices/pv.js';
import { portalUrl } from '../notices/fetcher.js';
import { readPv } from './worker.js';

const record = PvUpload.extend({
  portalUrl: z.string(),
  sourceUrl: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  media: z.enum(['pdf', 'html']),
  category: z.enum(['travaux', 'fournitures', 'services']),
  regionCode: z.string().trim().min(1),
  buyerName: z.string().trim().min(1),
  openingDate: z.iso.date(),
  encoding: z.enum(['utf-8', 'windows-1252']).optional(),
}).strict();

export async function seedMarketArchives(db: Db, manifestPath: string) {
  const manifest = z
    .array(record)
    .min(50)
    .max(100)
    .parse(JSON.parse(await readFile(manifestPath, 'utf8')));
  const entries = manifest.map((m) => ({ m, key: consultationKey(m) }));
  const seen = new Set(entries.map(({ key }) => key.org + '/' + key.ref));
  if (
    seen.size !== entries.length ||
    new Set(manifest.map((m) => m.category)).size !== 3 ||
    new Set(manifest.map((m) => m.sha256)).size !== entries.length ||
    entries.some(({ m }) => !portalUrl(m.sourceUrl))
  ) {
    throw new Error('expected_distinct_official_consultations_in_three_sectors');
  }
  entries.sort((a, b) => (a.key.org + '/' + a.key.ref).localeCompare(b.key.org + '/' + b.key.ref));
  await db.exec('BEGIN');
  try {
    await db.exec('SET LOCAL ROLE app_notice_importer');
    for (const { m, key } of entries) {
      const path = join(dirname(manifestPath), m.sha256 + '.' + m.media);
      if ((await stat(path)).size > 20 * 1024 * 1024) throw new Error('oversize_pv');
      const raw = await readFile(path);
      if (
        createHash('sha256').update(raw).digest('hex') !== m.sha256 ||
        (raw.subarray(0, 5).toString() === '%PDF-') !== (m.media === 'pdf')
      )
        throw new Error('pv_archive_mismatch');
      const pv = await readPv(raw, {
        ...key,
        category: m.category,
        region: m.regionCode,
        buyer: m.buyerName,
        openingDate: m.openingDate,
        estimateHt: m.estimateHt,
        vatRateBp: m.vatRateBp,
        amountBasis: m.amountBasis,
        awardMethod: m.awardMethod,
        sourceUrl: m.sourceUrl,
        encoding: m.encoding,
      });
      if (!pv.lots.every((l) => l.bids.some((b) => b.officialWinner))) throw new Error('missing_official_award');
      await db.query('SELECT app.import_tender_pv($1,$2,$3)', [JSON.stringify(pv.meta), raw, JSON.stringify(pv.lots)]);
    }
    await db.exec('COMMIT');
    return seen.size;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}
