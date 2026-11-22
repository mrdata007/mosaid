import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { noticeDetailPath, PORTAL_ORIGIN } from './config.js';
import { portalUrl, type PoliteFetcher } from './fetcher.js';
import { decodeEntities, norm, parseNoticePage, type NoticeKey } from './parse.js';
import { MarchesError, readPv } from '../marches/worker.js';

export function consultationKey(input: { portalUrl?: string; orgAcronyme?: string; refConsultation?: string }): NoticeKey {
  let org = input.orgAcronyme,
    ref = input.refConsultation;
  if (input.portalUrl) {
    let u: URL;
    try {
      u = new URL(decodeEntities(input.portalUrl));
    } catch {
      throw new MarchesError(400, 'invalid_portal_url');
    }
    if (
      u.protocol !== 'https:' ||
      !['marchespublics.gov.ma', 'www.marchespublics.gov.ma'].includes(u.host) ||
      u.username ||
      u.password
    ) {
      throw new MarchesError(400, 'invalid_portal_url');
    }
    const orgs = u.searchParams.getAll('orgAcronyme'),
      refs = u.searchParams.getAll('refConsultation');
    if (orgs.length !== 1 || refs.length !== 1 || (org && org !== orgs[0]) || (ref && ref !== refs[0])) {
      throw new MarchesError(400, 'invalid_portal_key');
    }
    org = orgs[0];
    ref = refs[0];
  }
  if (!org || !ref || !/^[\w-]{1,40}$/.test(org) || !/^\d{1,20}$/.test(ref))
    throw new MarchesError(400, 'invalid_portal_key');
  return { org, ref };
}

export function consultationUrls(key: NoticeKey) {
  const detail = new URL(noticeDetailPath(key.org, key.ref), PORTAL_ORIGIN);
  const results = new URL(detail);
  results.searchParams.set('page', 'entreprise.EntrepriseSuiviConsultation');
  return { detail: detail.toString(), results: results.toString() };
}

export async function archiveRaw(directory: string, bytes: Buffer) {
  const hash = createHash('sha256').update(bytes).digest('hex');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, hash + (bytes.subarray(0, 5).toString() === '%PDF-' ? '.pdf' : '.html'));
  const temp = join(directory, randomUUID() + '.tmp');
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    try {
      await link(temp, file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (createHash('sha256').update(await readFile(file)).digest('hex') !== hash) throw new Error('pv_archive_hash_mismatch');
    }
  } finally {
    await unlink(temp).catch((err) => {
      if (err.code !== 'ENOENT') throw err;
    });
  }
  return hash;
}

function documentLinks(html: string, base: string, label: RegExp): string[] {
  const urls = new Set<string>();
  const visible = html.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  for (const m of visible.matchAll(/<a\b([^>]*?)\bhref=["']([^"']+)["']([^>]*)>([\s\S]*?)<\/a>/gi)) {
    if (!label.test(norm(m[0]))) continue;
    const url = portalUrl(decodeEntities(m[2]!), base);
    if (url && url.toString() !== base) urls.add(url.toString());
  }
  return [...urls];
}

/** One public consultation; caller owns robots initialization and the PRADO list session. */
type Exhibit = { raw: Buffer; pv: Awaited<ReturnType<typeof readPv>> };
export async function harvestPv(
  fetcher: PoliteFetcher,
  key: NoticeKey,
  rawDir: string,
  publish: (exhibits: Exhibit[]) => Promise<void>,
  supplied: object = {},
) {
  const urls = consultationUrls(key);
  async function fetchAndArchive(url: string) {
    const r = await fetcher.getDocument(url);
    if (r.kind !== 'ok') throw new MarchesError(409, r.kind === 'stop' ? r.reason : r.kind);
    await archiveRaw(rawDir, r.bytes);
    return r;
  }
  const detail = await fetchAndArchive(urls.detail);
  const notice = parseNoticePage(key, detail.body);
  const resultsUrl =
    documentLinks(detail.body, detail.url, /resultats?|suiviconsultation/i).find((link) => {
      try {
        return consultationKey({ portalUrl: link, orgAcronyme: key.org, refConsultation: key.ref }).ref === key.ref;
      } catch {
        return false;
      }
    }) ?? urls.results;
  const results = await fetchAndArchive(resultsUrl);
  const exhibitLabel = /extrait.{0,30}(?:p\.?v|proces.verbal)|(?:p\.?v|proces.verbal).{0,30}(?:extrait|telecharg)/i;
  const attachments = new Set([
    ...documentLinks(results.body, results.url, exhibitLabel),
    ...documentLinks(detail.body, detail.url, exhibitLabel),
  ]);
  attachments.delete(results.url);
  // Read financial details from the published exhibits. The summary itself can also contain the full table.
  const documents = [results];
  for (const url of attachments) documents.push(await fetchAndArchive(url));
  const exhibits: Exhibit[] = [];
  const lotEvidence = new Map<number, string>();
  for (const d of documents) {
    let pv;
    try {
      pv = await readPv(d.bytes, {
        ...key,
        category: notice.nature,
        buyer: notice.buyer_name,
        openingDate: notice.opening_local?.slice(0, 10),
        ...supplied,
        sourceUrl: d.url,
        encoding: d.encoding,
      });
    } catch (err) {
      if (d === results && err instanceof MarchesError && err.code === 'no_pv_bid_table') continue;
      throw err;
    }
    for (const lot of pv.lots) {
      const bids = [...lot.bids].sort((a, b) => a.competitorName.localeCompare(b.competitorName));
      const evidence = JSON.stringify([
        lot.estimateHtCentimes,
        lot.awardMethod,
        pv.meta.category,
        pv.meta.region,
        pv.meta.openingDate,
        bids,
      ]);
      if (lotEvidence.has(lot.lotNo) && lotEvidence.get(lot.lotNo) !== evidence) {
        throw new MarchesError(422, 'inconsistent_pv_exhibits');
      }
      lotEvidence.set(lot.lotNo, evidence);
    }
    exhibits.push({ raw: d.bytes, pv });
  }
  if (exhibits.length) await publish(exhibits);
  return exhibits.length;
}
