// The importer's only door to the database: five functions of 0135, each called in its own short
// transaction as app_notice_importer (SET LOCAL ROLE: least privilege even if the login were given
// more). That role can read or write no company table.
import type { Db } from '../../../db/src/db.js';
import type { ParsedNotice } from './parse.js';

export interface NoticeStore {
  history(n: number): Promise<string[]>;
  begin(): Promise<string>;
  known(keys: string[]): Promise<string[]>;
  publish(run: string, notices: ParsedNotice[]): Promise<{ new: number; known: number }>;
  end(run: string, requests: number, knownBefore: number, unreadable: number, stopped: string | null): Promise<void>;
}

async function asImporter<T>(db: Db, sql: string, params: unknown[]): Promise<T[]> {
  await db.exec('BEGIN');
  try {
    await db.query('SET LOCAL ROLE app_notice_importer');
    const rows = await db.query<T>(sql, params);
    await db.exec('COMMIT');
    return rows;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

/** Only the fields 0135 / 0212 read; nothing else of the page reaches the database (never a contact). */
export function toJson(n: ParsedNotice): Record<string, unknown> {
  return {
    org: n.org,
    ref: n.ref,
    procedure: n.procedure,
    nature: n.nature,
    reference: n.reference,
    object: n.object,
    buyer_name: n.buyer_name,
    place: n.place,
    estimate_centimes: n.estimate_centimes,
    caution_centimes: n.caution_centimes,
    qualification_text: n.qualification_text,
    submission_deadline_local: n.submission_deadline_local,
    site_visit_local: n.site_visit_local,
    opening_local: n.opening_local,
    // 0212
    published_local: n.published_local,
    notice_type: n.notice_type,
    activity_domains: n.activity_domains,
    agrements: n.agrements,
    meeting: n.meeting,
    variant: n.variant,
    plans_price_centimes: n.plans_price_centimes,
    withdrawal_address: n.withdrawal_address,
    submission_address: n.submission_address,
    opening_place: n.opening_place,
    // what the parser could not read (a field absent from it and empty = the page states none)
    missing: n.missing,
    // 0213: the lots of a multi-lot notice (its lot page)
    lots: n.lots.map((l) => ({
      lot_no: l.lot_no,
      object: l.object,
      nature: l.nature,
      estimate_centimes: l.estimate_centimes,
      caution_centimes: l.caution_centimes,
      qualification_text: l.qualification_text,
      agrements: l.agrements,
    })),
  };
}

export function dbNoticeStore(db: Db): NoticeStore {
  return {
    async history(n) {
      const r = await asImporter<{ v: string[] }>(db, 'SELECT app.notice_import_history($1) AS v', [n]);
      return r[0]?.v ?? [];
    },
    async begin() {
      const r = await asImporter<{ v: string }>(db, 'SELECT app.notice_import_begin()::text AS v', []);
      return r[0]!.v;
    },
    async known(keys) {
      if (keys.length === 0) return [];
      const r = await asImporter<{ v: string[] }>(db, 'SELECT app.notice_known($1::text[]) AS v', [keys]);
      return r[0]?.v ?? [];
    },
    async publish(run, notices) {
      const r = await asImporter<{ v: { new: number; known: number } }>(db, 'SELECT app.notice_import_publish($1, $2::jsonb) AS v', [
        run,
        JSON.stringify(notices.map(toJson)),
      ]);
      return r[0]!.v;
    },
    async end(run, requests, knownBefore, unreadable, stopped) {
      await asImporter(db, 'SELECT app.notice_import_end($1, $2, $3, $4, $5)', [run, requests, knownBefore, unreadable, stopped]);
    },
  };
}
