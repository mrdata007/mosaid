// Reads the connected Google contacts (1635, docs/contact-sources.md). A round every 15 seconds, inside the API: right after a
// person connects or asks to refresh, then once an hour. The clean-up (ignored for 30 days, people who left) runs every hour on
// EVERY server, Google on or off: the phone's contacts need it too. The first read is complete, the next ones bring only what changed.
// The contacts are written AS THAT PERSON (app_user, their company): without the right crm.manage nothing is written.
// Logs: short codes and counts, never a name, an address or what Google said.
import type { DbPool } from '../db.js';
import { inTransaction, setUserContext } from '../executor.js';
import type { MasterKey } from '../files/crypto.js';
import { GoogleError, type GoogleClient, type GoogleSource } from './google.js';
import { ownerOf, unseal } from './seal.js';

/** Google and its master key: both or nothing. Without them only the clean-up runs. */
export interface GoogleSide {
  google: GoogleClient;
  masterKey: MasterKey;
}
export interface ContactSyncDeps {
  pool: DbPool;
  side: GoogleSide | null;
  log?: { warn: (o: object, msg: string) => void };
}
export interface SyncReport {
  read: number;
  added: number;
  failed: number;
}
interface Due {
  id: string;
  claim: string;
  company_id: string;
  user_id: string;
  account_email: string;
  token_sealed: string;
  has_contacts: boolean;
  has_other: boolean;
  contacts_sync: string | null;
  other_sync: string | null;
}
type Outcome = 'ok' | 'retry' | 'broken' | 'no_right' | 'stopped';
/** What one source gave: where to start next time, whether all of it was seen, whether the list had no room left. */
interface SourceRead {
  sync: string | null;
  full: boolean;
  added: number;
  crowded: boolean;
}
interface AccountRead {
  contacts: string | null;
  other: string | null;
  full: GoogleSource[];
  added: number;
  crowded: boolean;
}
const nothing = (): AccountRead => ({ contacts: null, other: null, full: [], added: 0, crowded: false });

const EVERY_MS = 15_000;
const PURGE_MS = 3_600_000;
const BATCH = 5;
/** 500 a page: 25 000 contacts, far over the 10 000 a list holds. */
const MAX_PAGES = 50;

const dbCode = (e: unknown): string => {
  const m = e instanceof Error ? e.message : '';
  return /^[a-z_]{3,40}$/.test(m) ? m : 'failed';
};

/** `stop`: the server is closing. Google is no longer waited for, and the account is given back for the next server. */
export function makeContactRound(deps: ContactSyncDeps, stop?: AbortSignal): () => Promise<SyncReport> {
  const { pool, side, log } = deps;
  let purgedAt = 0;

  /** Google's answer, or `stopping` as soon as the server closes. */
  const orStop = <T>(ask: () => Promise<T>): Promise<T> => {
    if (!stop) return ask();
    return new Promise<T>((resolve, reject) => {
      const end = () => reject(new Error('stopping'));
      if (stop.aborted) return end();
      stop.addEventListener('abort', end, { once: true });
      ask().then(resolve, reject).finally(() => stop.removeEventListener('abort', end));
    });
  };

  const asServer = <T extends object>(sql: string, params: unknown[]) =>
    inTransaction(pool, async (c) => {
      await c.query('SET LOCAL ROLE app_auth');
      return c.query<T>(sql, params);
    });

  async function readSource(google: GoogleClient, d: Due, access: string, source: GoogleSource, sync: string | null): Promise<SourceRead> {
    let page: string | null = null;
    let added = 0;
    let crowded = false;
    for (let n = 0; n < MAX_PAGES; n++) {
      const p = await orStop(() => google.page({ access, source, page, sync }));
      const own = d.account_email.toLowerCase();
      const rows = p.rows.map((r) => ({ ...r, emails: r.emails.filter((e) => e.toLowerCase() !== own) }));
      const put = await inTransaction(pool, async (c) => {
        await setUserContext(c, { userId: d.user_id, companyId: d.company_id, deviceId: '', pinVerifiedAt: null, isShop: false });
        const r = await c.query<{ v: { added: number; full: number } }>('SELECT app.contact_sync_page($1, $2, $3, $4::jsonb, $5::text[]) AS v', [d.id, d.claim, source, JSON.stringify(rows), p.deleted]);
        return r[0]?.v ?? { added: 0, full: 0 };
      });
      added += put.added;
      crowded ||= put.full > 0;
      // the list was full: some contacts were left out, so the next look must be complete again
      if (!p.next) return { sync: crowded ? null : p.sync, full: sync === null, added, crowded };
      page = p.next;
    }
    // more pages than we read: nothing may be taken away on that basis, and the next look starts again
    return { sync: null, full: false, added, crowded };
  }

  async function readAll(google: GoogleClient, d: Due, access: string): Promise<AccountRead> {
    const out = nothing();
    for (const [source, has, old] of [['google', d.has_contacts, d.contacts_sync], ['google_other', d.has_other, d.other_sync]] as const) {
      if (!has) continue;
      const r = await readSource(google, d, access, source, old).catch((e: unknown) => {
        if (e instanceof GoogleError && e.code === 'expired' && old !== null) return readSource(google, d, access, source, null);
        throw e;
      });
      out[source === 'google' ? 'contacts' : 'other'] = r.sync;
      out.added += r.added;
      out.crowded ||= r.crowded;
      if (r.full) out.full.push(source);
    }
    return out;
  }

  return async () => {
    const report: SyncReport = { read: 0, added: 0, failed: 0 };
    const at = Date.now();
    if (at - purgedAt >= PURGE_MS) {
      purgedAt = at;
      for (const p of await asServer<{ company_id: string; user_id: string; token_sealed: string }>('SELECT company_id::text, user_id::text, token_sealed FROM auth.contact_sources_purge($1)', [side !== null])) {
        if (side) await orStop(() => revokeSealed(side, log, p.company_id, p.user_id, p.token_sealed));
      }
    }
    if (!side) return report;
    const { google, masterKey } = side;
    const due = await asServer<Due>(
      `SELECT id::text, claim::text, company_id::text, user_id::text, account_email, token_sealed, has_contacts, has_other, contacts_sync, other_sync
         FROM auth.contact_sync_claim($1)`, [BATCH]);
    await Promise.all(due.map(async (d) => {
      let outcome: Outcome = 'ok';
      let got = nothing();
      try {
        got = await readAll(google, d, await orStop(async () => google.access(unseal(masterKey, 'google-refresh', ownerOf(d.company_id, d.user_id), d.token_sealed))));
        report.read++;
        report.added += got.added;
      } catch (e) {
        const code = e instanceof GoogleError ? e.message : dbCode(e);
        // disconnected, or taken by another server, while we were reading
        if (code === 'stale') return;
        outcome = code === 'stopping' ? 'stopped' : code === 'google_broken' || code === 'seal_broken' ? 'broken' : code === 'forbidden_role' || code === 'not_member' ? 'no_right' : 'retry';
        if (outcome !== 'stopped') {
          report.failed++;
          log?.warn({ code }, 'contact_sync_failed');
        }
      }
      await asServer('SELECT auth.contact_sync_done($1, $2, $3, $4, $5, $6::text[], $7)', [d.id, d.claim, outcome, got.contacts, got.other, got.full, got.crowded]);
    }));
    return report;
  };
}

/** Takes the key back at Google. Best effort: ours is already gone from the database. */
export async function revokeSealed(side: GoogleSide, log: ContactSyncDeps['log'], companyId: string, userId: string, sealed: string): Promise<void> {
  try {
    await side.google.revoke(unseal(side.masterKey, 'google-refresh', ownerOf(companyId, userId), sealed));
  } catch (e) {
    log?.warn({ code: e instanceof GoogleError ? e.message : dbCode(e) }, 'contact_revoke_failed');
  }
}

/** Returns the stop function: it ends the round that is running without waiting for Google. */
export function startContactSync(deps: ContactSyncDeps, everyMs = EVERY_MS): () => Promise<void> {
  const closing = new AbortController();
  const round = makeContactRound(deps, closing.signal);
  let running: Promise<unknown> | null = null;
  const timer = setInterval(() => {
    running ??= round()
      .catch((e: unknown) => deps.log?.warn({ code: dbCode(e) }, 'contact_round_failed'))
      .finally(() => (running = null));
  }, everyMs);
  timer.unref?.();
  return async () => {
    clearInterval(timer);
    closing.abort();
    await running;
  };
}
