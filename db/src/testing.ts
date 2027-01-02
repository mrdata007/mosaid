// Test harness: a migrated database plus helpers to run work as the admin or as a signed-in user.
// asUser mirrors what the server will do per request: one transaction, SET LOCAL ROLE app_user,
// then the session context through set_config(..., true) so nothing outlives the transaction.
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPg, openPglite, type Db } from './db.js';
import { migrate, unmockedMigrate } from './migrate.js';
import { forgetPgTemplate, pgliteTemplate, pgTemplate, templateCacheOff } from './test-db-template.js';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));

export interface UserCtx {
  userId: string;
  companyId: string;
  deviceId?: string;
  /**
   * 1320 (PIN reduction): the database PIN gates. Without this, asUser is the operator's own tool (app.pin_operator =
   * 'on'; the test login is a superuser): the gates pass, as the PIN used to be only the API's business. With it, the
   * call is judged like an API request: this session hash is bound (app.pin_session_hash; '' = no session) and the
   * gates decide.
   */
  pinSessionHash?: string;
}

export interface TestDb {
  db: Db;
  /** Real Postgres only: the URL of this test's own database (open extra connections with it). */
  url?: string;
  asAdmin<T>(fn: (q: Db['query']) => Promise<T>): Promise<T>;
  asUser<T>(ctx: UserCtx, fn: (q: Db['query']) => Promise<T>): Promise<T>;
}

async function inTransaction<T>(db: Db, setup: string[], params: unknown[][], fn: (q: Db['query']) => Promise<T>): Promise<T> {
  await db.exec('BEGIN');
  try {
    for (let i = 0; i < setup.length; i++) {
      await db.query(setup[i] as string, params[i]);
    }
    const result = await fn(db.query.bind(db));
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Real Postgres: a brand-new database `erp_test_<random>` on the server behind `adminUrl`, dropped
 * again by `close()`. Each call gets its own database, so test files can run in parallel. Empty (the
 * caller migrates it), or with `templateDir` a copy of the migrated template database for that folder.
 * Roles are cluster-wide: they are created once here under an advisory lock, so parallel migrations
 * of 0001 and 0038 never race on CREATE ROLE (they then find them and skip).
 */
async function openFreshPg(adminUrl: string, templateDir?: string): Promise<{ db: Db; url: string }> {
  const name = `erp_test_${randomBytes(6).toString('hex')}`;
  const admin = await openPg(adminUrl);
  try {
    await admin.query('SELECT pg_advisory_lock(hashtext($1))', ['erp_test_roles']);
    try {
      await admin.exec(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_owner') THEN
            CREATE ROLE app_owner NOLOGIN NOBYPASSRLS;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
            CREATE ROLE app_user NOLOGIN NOBYPASSRLS;
          END IF;
          -- 0038's own advisory lock did not stop parallel fresh databases from racing on this
          -- one (seen on a new Postgres 16 server: "app_auth already exists"), so it is made here
          -- too, like deploy/bootstrap.sql does in production; 0038 then finds it and skips.
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_auth') THEN
            CREATE ROLE app_auth NOLOGIN NOBYPASSRLS;
          END IF;
          -- 0135's importer role, same reason.
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_notice_importer') THEN
            CREATE ROLE app_notice_importer NOLOGIN NOBYPASSRLS;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_procurement_reader') THEN
            CREATE ROLE app_procurement_reader NOLOGIN NOBYPASSRLS;
          END IF;
          -- 0696's shared notice reader role, same reason.
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_notice_reader') THEN
            CREATE ROLE app_notice_reader NOLOGIN NOBYPASSRLS;
          END IF;
          -- 0202's automatic e-mails role, same reason.
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_mailer') THEN
            CREATE ROLE app_mailer NOLOGIN NOBYPASSRLS;
          END IF;
          -- 0205's staff role (admin dashboard), same reason.
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_staff') THEN
            CREATE ROLE app_staff NOLOGIN NOBYPASSRLS;
          END IF;
          -- 1250's customer portal role (zero table grants, EXECUTE on portal.* only), same reason.
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_portal') THEN
            CREATE ROLE app_portal NOLOGIN NOBYPASSRLS;
          END IF;
        END $$;
      `);
    } finally {
      await admin.query('SELECT pg_advisory_unlock(hashtext($1))', ['erp_test_roles']);
    }
    if (templateDir === undefined) {
      await admin.exec(`CREATE DATABASE ${name}`);
    } else {
      try {
        await admin.exec(`CREATE DATABASE ${name} TEMPLATE ${await pgTemplate(adminUrl, templateDir)}`);
      } catch (err) {
        // 3D000: the template was dropped by a run with other migrations; build it again once.
        if ((err as { code?: string }).code !== '3D000') throw err;
        forgetPgTemplate(adminUrl, templateDir);
        await admin.exec(`CREATE DATABASE ${name} TEMPLATE ${await pgTemplate(adminUrl, templateDir)}`);
      }
    }
    // JIT off as in production (deploy/docker-compose.prod.yml), whoever started this server (CI service, docker run).
    await admin.exec(`ALTER DATABASE ${name} SET jit = off`);
  } finally {
    await admin.close();
  }

  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  const url = u.toString();
  const inner = await openPg(url);
  const db: Db = {
    exec: (sql) => inner.exec(sql),
    query: (sql, params) => inner.query(sql, params),
    async close() {
      await inner.close();
      const a = await openPg(adminUrl);
      try {
        await a.exec(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await a.close();
      }
    },
  };
  return { db, url };
}

/**
 * node-pg returns bigint (int8) as a string, PGlite as a number. For tests that compare raw rows:
 * every `*_centimes` value given as a whole-number string becomes a number (nulls and others unchanged).
 */
export function centimesAsNumbers<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = { ...row };
  for (const [k, v] of Object.entries(out)) {
    if (k.endsWith('_centimes') && typeof v === 'string' && /^-?\d+$/.test(v)) out[k] = Number(v);
  }
  return out as T;
}

/**
 * The default migrations folder is migrated once and copied (test-db-template.ts). Any other folder,
 * a test that replaces migrate() with vi.mock, or TEST_DB_CACHE=off: migrated from empty every time.
 */
function useTemplate(migrationsDir: string): boolean {
  return !templateCacheOff() && migrate === unmockedMigrate && resolve(migrationsDir) === resolve(MIGRATIONS_DIR);
}

/**
 * Fresh migrated database. PGlite in memory by default; with TEST_DATABASE_URL (an admin URL to a
 * real Postgres) a new throw-away database on that server, dropped on close.
 */
export async function createTestDb(migrationsDir = MIGRATIONS_DIR): Promise<TestDb> {
  const adminUrl = process.env.TEST_DATABASE_URL;
  const cached = useTemplate(migrationsDir);
  const fresh = adminUrl ? await openFreshPg(adminUrl, cached ? migrationsDir : undefined) : undefined;
  const db = fresh ? fresh.db : await openPglite(cached ? { loadDataDir: await pgliteTemplate(migrationsDir) } : {});
  if (!cached) {
    try {
      await migrate(db, migrationsDir);
    } catch (err) {
      await db.close();
      throw err;
    }
  }

  return {
    db,
    ...(fresh ? { url: fresh.url } : {}),
    asAdmin(fn) {
      return inTransaction(db, [], [], fn);
    },
    asUser(ctx, fn) {
      return inTransaction(
        db,
        [
          'SET LOCAL ROLE app_user',
          `SELECT set_config('app.user_id', $1, true)`,
          `SELECT set_config('app.company_id', $1, true)`,
          `SELECT set_config('app.device_id', $1, true)`,
          ctx.pinSessionHash === undefined
            ? `SELECT set_config('app.pin_operator', 'on', true), $1::text`
            : `SELECT set_config('app.pin_session_hash', $1, true)`,
        ],
        [[], [ctx.userId], [ctx.companyId], [ctx.deviceId ?? ''], [ctx.pinSessionHash ?? '']],
        fn,
      );
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Ledger helpers (0230). Test data only.
// ---------------------------------------------------------------------------------------------

/**
 * Takes back the owner's decision of 1640 in this test database only, so that the payroll rates have no evidence at all:
 * the state of any future rate (2028, a corrected row). For the tests of the rate_unverified gate.
 */
export async function payrollRatesUnsigned(t: TestDb): Promise<void> {
  await t.asAdmin(async (q) => {
    await q('SET LOCAL session_replication_role = replica'); // the table is append-only in service
    await q("DELETE FROM legal_parameter_signoffs WHERE kind = 'owner_decision'");
  });
}

/** Switches a company's ledger on without the activation wizard (Task 8 adds it): books start + live. */
/**
 * Payroll test staff and the opening year-to-date guard (1178, lead decision on #305): a run for a month after January
 * refuses anyone employed before that month with no posted Mosaid payslip earlier in the year and no opening row
 * (opening_ytd_missing). Fixtures that start their payroll after January are companies whose staff had no earlier pay
 * this year: this records it the way RH does on the Reprise des cumuls screen, "no earlier pay before Mosaid" for every
 * employee of the company in one call (app.payroll_opening_ytd_none_all_once, a signed 'none' row each). People who
 * already have a row or a posted payslip of the year are left as they are, so calling it again is harmless. `ctx` needs
 * payroll.prepare with the company's payroll switch on (owner or rh). Only for fixtures: never for a test of the guard.
 */
export async function payrollNoEarlierPay(t: TestDb, ctx: UserCtx, year: number): Promise<void> {
  const ids = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM employees WHERE company_id = $1 ORDER BY id', [ctx.companyId])))
    .map((r) => r.id);
  if (ids.length === 0) return;
  await t.asUser(ctx, (q) => q('SELECT app.payroll_opening_ytd_none_all_once($1, $2, $3::uuid[], $4)',
    [randomUUID(), year, ids, 'Fixture: aucune paie avant Mosaid']));
}

export async function ledgerOn(t: TestDb, companyId: string, booksStart = '2025-01-01'): Promise<void> {
  await t.asAdmin(async (q) => {
    await q(`UPDATE ledger_settings SET live = true, live_at = now(), books_start = $2::date WHERE company_id = $1`, [companyId, booksStart]);
    await q('SELECT app._ledger_ensure_period($1, $2::date)', [companyId, booksStart]);
  });
}

/** Locks one month (and creates its year when missing), as admin. Month is 1-12. */
export async function lockPeriodForTest(t: TestDb, companyId: string, year: number, month: number): Promise<void> {
  const day = `${year}-${String(month).padStart(2, '0')}-01`;
  await t.asAdmin(async (q) => {
    const rows = await q<{ id: string }>('SELECT app._ledger_ensure_period($1, $2::date)::text AS id', [companyId, day]);
    await q(`UPDATE fiscal_periods SET status = 'locked', locked_at = now() WHERE id = $1`, [rows[0]!.id]);
  });
}

/**
 * Ends every ledger test: app.ledger_checks() returns only zero differences. Needs a user who holds
 * ledger.view (the owner), because the function checks the permission.
 */
export async function expectLedgerClean(t: TestDb, ctx: UserCtx): Promise<void> {
  const rows = await t.asUser(ctx, (q) =>
    q<{ code: string; diff_centimes: string }>('SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE blocking'),
  );
  const bad = rows.filter((r) => Number(r.diff_centimes) !== 0);
  if (rows.length === 0 || bad.length > 0) {
    throw new Error(`ledger not clean: ${JSON.stringify(rows.length === 0 ? 'no check rows' : bad)}`);
  }
}

/**
 * Like expectLedgerClean, but only the two core rows (balanced, unbalanced_entries). For tests that post synthetic entries
 * on partner or stock accounts with no document behind them, so the document checks (receivables, payables, stock) would
 * rightly differ.
 */
export async function expectLedgerCoreClean(t: TestDb, ctx: UserCtx): Promise<void> {
  const rows = await t.asUser(ctx, (q) =>
    q<{ code: string; diff_centimes: string }>(
      `SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE code IN ('balanced', 'unbalanced_entries')`,
    ),
  );
  const bad = rows.filter((r) => Number(r.diff_centimes) !== 0);
  if (rows.length !== 2 || bad.length > 0) {
    throw new Error(`ledger core not clean: ${JSON.stringify(bad.length > 0 ? bad : rows)}`);
  }
}
