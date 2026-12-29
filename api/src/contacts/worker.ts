// Reads the connected Google contacts (1635, docs/contact-sources.md). A round every 15 seconds, inside the API: right after a
// person connects or asks to refresh, then once an hour. The first read is complete, the next ones bring only what changed.
// The contacts are written AS THAT PERSON (app_user, their company): without the right crm.manage nothing is written.
// Logs: short codes and counts, never a name, an address or what Google said.
import type { DbPool } from '../db.js';
import { inTransaction, setUserContext } from '../executor.js';
import type { MasterKey } from '../files/crypto.js';
import { GoogleError, type GoogleClient, type GoogleSource } from './google.js';
import { ownerOf, unseal } from './seal.js';

export interface ContactSyncDeps {
  pool: DbPool;
  google: GoogleClient;
  masterKey: MasterKey;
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
type Outcome = 'ok' | 'retry' | 'broken' | 'no_right';

const EVERY_MS = 15_000;
const PURGE_MS = 3_600_000;
const BATCH = 5;
/** 500 a page: 25 000 contacts, far over the 10 000 a list holds. */
const MAX_PAGES = 50;

const dbCode = (e: unknown): string => {
  const m = e instanceof Error ? e.message : '';
  return /^[a-z_]{3,40}$/.test(m) ? m : 'failed';
};

export function makeContactRound(deps: ContactSyncDeps): () => Promise<SyncReport> {
  const { pool, google, masterKey, log } = deps;
  let purgedAt = 0;

  const asServer = <T extends object>(sql: string, params: unknown[]) =>
    inTransaction(pool, async (c) => {
      await c.query('SET LOCAL ROLE app_auth');
      return c.query<T>(sql, params);
    });

  async function readSource(d: Due, access: string, source: GoogleSource, sync: string | null): Promise<{ sync: string | null; full: boolean; added: number }> {
    let page: string | null = null;
    let added = 0;
    for (let n = 0; n < MAX_PAGES; n++) {
      const p = await google.page({ access, source, page, sync });
      const own = d.account_email.toLowerCase();
      const rows = p.rows.map((r) => ({ ...r, emails: r.emails.filter((e) => e.toLowerCase() !== own) }));
      added += await inTransaction(pool, async (c) => {
        await setUserContext(c, { userId: d.user_id, companyId: d.company_id, deviceId: '', pinVerifiedAt: null, isShop: false });
        const r = await c.query<{ v: { added: number } }>('SELECT app.contact_sync_page($1, $2, $3, $4::jsonb, $5::text[]) AS v', [d.id, d.claim, source, JSON.stringify(rows), p.deleted]);
        return r[0]?.v.added ?? 0;
      });
      if (!p.next) return { sync: p.sync, full: sync === null, added };
      page = p.next;
    }
    // more pages than we read: nothing may be taken away on that basis, and the next look starts again
    return { sync: null, full: false, added };
  }

  async function readAll(d: Due, access: string): Promise<{ contacts: string | null; other: string | null; full: GoogleSource[]; added: number }> {
    const out = { contacts: null as string | null, other: null as string | null, full: [] as GoogleSource[], added: 0 };
    for (const [source, has, old] of [['google', d.has_contacts, d.contacts_sync], ['google_other', d.has_other, d.other_sync]] as const) {
      if (!has) continue;
      const r = await readSource(d, access, source, old).catch((e: unknown) => {
        if (e instanceof GoogleError && e.code === 'expired' && old !== null) return readSource(d, access, source, null);
        throw e;
      });
      out[source === 'google' ? 'contacts' : 'other'] = r.sync;
      out.added += r.added;
      if (r.full) out.full.push(source);
    }
    return out;
  }

  return async () => {
    const report: SyncReport = { read: 0, added: 0, failed: 0 };
    const at = Date.now();
    if (at - purgedAt >= PURGE_MS) {
      purgedAt = at;
      for (const p of await asServer<{ company_id: string; user_id: string; token_sealed: string }>('SELECT company_id::text, user_id::text, token_sealed FROM auth.contact_sources_purge()', [])) {
        await revokeSealed(deps, p.company_id, p.user_id, p.token_sealed);
      }
    }
    const due = await asServer<Due>(
      `SELECT id::text, claim::text, company_id::text, user_id::text, account_email, token_sealed, has_contacts, has_other, contacts_sync, other_sync
         FROM auth.contact_sync_claim($1)`, [BATCH]);
    await Promise.all(due.map(async (d) => {
      let outcome: Outcome = 'ok';
      let got: Awaited<ReturnType<typeof readAll>> = { contacts: null, other: null, full: [], added: 0 };
      try {
        got = await readAll(d, await google.access(unseal(masterKey, 'google-refresh', ownerOf(d.company_id, d.user_id), d.token_sealed)));
        report.read++;
        report.added += got.added;
      } catch (e) {
        const code = e instanceof GoogleError ? e.message : dbCode(e);
        // disconnected, or taken by another server, while we were reading
        if (code === 'stale') return;
        outcome = code === 'google_broken' || code === 'seal_broken' ? 'broken' : code === 'forbidden_role' || code === 'not_member' ? 'no_right' : 'retry';
        report.failed++;
        log?.warn({ code }, 'contact_sync_failed');
      }
      await asServer('SELECT auth.contact_sync_done($1, $2, $3, $4, $5, $6::text[])', [d.id, d.claim, outcome, got.contacts, got.other, got.full]);
    }));
    return report;
  };
}

/** Takes the key back at Google. Best effort: ours is already gone from the database. */
export async function revokeSealed(deps: ContactSyncDeps, companyId: string, userId: string, sealed: string): Promise<void> {
  try {
    await deps.google.revoke(unseal(deps.masterKey, 'google-refresh', ownerOf(companyId, userId), sealed));
  } catch (e) {
    deps.log?.warn({ code: e instanceof GoogleError ? e.message : dbCode(e) }, 'contact_revoke_failed');
  }
}

/** Returns the stop function: it waits for the round that is running. */
export function startContactSync(deps: ContactSyncDeps, everyMs = EVERY_MS): () => Promise<void> {
  const round = makeContactRound(deps);
  let running: Promise<unknown> | null = null;
  const timer = setInterval(() => {
    running ??= round()
      .catch((e: unknown) => deps.log?.warn({ code: dbCode(e) }, 'contact_round_failed'))
      .finally(() => (running = null));
  }, everyMs);
  timer.unref?.();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
