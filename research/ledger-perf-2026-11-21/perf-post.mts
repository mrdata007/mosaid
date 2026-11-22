// Ledger perf measurement (no product code changed). Run: cd db && npx tsx <this file> <size>
import { randomUUID } from 'node:crypto';
import { writeFileSync, appendFileSync } from 'node:fs';
const W = 'file:///C:/dev/moussaid-ledger-perf/db/';
const { openPg } = await import(W + 'src/db.ts');
import { readFileSync } from 'node:fs';

const SIZE = Number(process.argv[2] ?? 300);
const OUT = new URL(`./resultpost-${SIZE}.json`, import.meta.url);
const LOG = new URL(`./logpost-${SIZE}.txt`, import.meta.url);
const log = (m: string) => {
  const s = `[${new Date().toISOString().slice(11, 19)}] ${m}`;
  console.log(s);
  appendFileSync(LOG, s + '\n');
};
const result: any = { size: SIZE, timings: {}, profiles: {} };
const save = () => writeFileSync(OUT, JSON.stringify(result, null, 1));

let seed = 12345;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)]!;
const ri = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const dateIn = (m1: number, m2: number) => {
  const m = ri(m1, m2);
  const d = ri(1, 28);
  return `2026-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};


const dbc = await openPg(JSON.parse(readFileSync(new URL(`./resultpre-${process.argv[3]}.json`, import.meta.url), 'utf8')).dbUrl);
const info = JSON.parse(readFileSync(new URL(`./resultpre-${process.argv[3]}.json`, import.meta.url), 'utf8'));
const co = info.company;
const owner = { userId: info.users.owner, companyId: co };
const t: any = {
  db: dbc, url: info.dbUrl,
  asAdmin: async (fn: any) => { await dbc.exec('BEGIN'); try { const r = await fn(dbc.query.bind(dbc)); await dbc.exec('COMMIT'); return r; } catch (e) { await dbc.exec('ROLLBACK'); throw e; } },
  asUser: async (ctx: any, fn: any) => { await dbc.exec('BEGIN'); try { await dbc.exec('SET LOCAL ROLE app_user'); await dbc.query(`SELECT set_config('app.user_id', $1, true)`, [ctx.userId]); await dbc.query(`SELECT set_config('app.company_id', $1, true)`, [ctx.companyId]); await dbc.query(`SELECT set_config('app.device_id', '', true)`); const r = await fn(dbc.query.bind(dbc)); await dbc.exec('COMMIT'); return r; } catch (e) { await dbc.exec('ROLLBACK'); throw e; } },
};
const val = async (c: any, sql: string, p: unknown[] = []) => (await t.asUser(c, (q: any) => q(sql, p)))[0]?.v;
const time = async <T,>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
  const s = performance.now();
  try { const r = await fn(); const sec = (performance.now() - s) / 1000; result.timings[name] = { sec: +sec.toFixed(2) }; log(`${name}: ${sec.toFixed(2)} s`); save(); return r; }
  catch (e: any) { const sec = (performance.now() - s) / 1000; result.timings[name] = { sec: +sec.toFixed(2), error: String(e.message).slice(0, 200) }; log(`${name}: ERROR ${e.message} after ${sec.toFixed(2)} s`); save(); return undefined; }
};
try {
  await dbc.exec('ANALYZE');
  await dbc.exec(`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`);
  await dbc.exec(`SET pg_stat_statements.track = 'none'`);
  const profile = async (name: string, fn: () => Promise<unknown>) => {
    await t.db.exec(`SELECT pg_stat_statements_reset()`);
    await t.db.exec(`SET pg_stat_statements.track = 'all'`);
    const s = performance.now();
    try {
      await fn();
    } catch (e: any) {
      log(`profile ${name} error ${e.message}`);
    }
    const sec = (performance.now() - s) / 1000;
    await t.db.exec(`SET pg_stat_statements.track = 'none'`);
    const rows = (await t.db.query(
      `SELECT calls::text, round(total_exec_time::numeric)::text total_ms, round(mean_exec_time::numeric,3)::text mean_ms, rows::text, shared_blks_hit::text hit, shared_blks_read::text rd, left(regexp_replace(query, '\\s+', ' ', 'g'), 260) q, queryid::text qid FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) ORDER BY total_exec_time DESC LIMIT 14`,
    )) as any[];
    result.profiles[name] = { sec: +sec.toFixed(2), top: rows };
    log(`profile ${name}: ${sec.toFixed(1)} s`);
    save();
  };
  result.entries = Number((await t.asAdmin((q: any) => q(`SELECT count(*)::text n FROM ledger_entries WHERE company_id=$1`, [co])))[0].n);
  result.lines = Number((await t.asAdmin((q: any) => q(`SELECT count(*)::text n FROM ledger_lines WHERE company_id=$1`, [co])))[0].n);
  log(`ledger entries ${result.entries}, lines ${result.lines}`);
  await t.db.exec('ANALYZE');
  const checks = async () => t.asUser(owner, (q: any) => q(`SELECT code, diff_centimes::text d, blocking FROM app.ledger_checks()`));
  const ck = await time('ledger_checks_cold', checks);
  result.checks_red = (ck as any[] | undefined)?.filter((r) => r.blocking && r.d !== '0');
  await time('ledger_checks_warm', checks);
  await time('vat_return_read_m1', () => t.asUser(owner, (q: any) => q(`SELECT * FROM app.ledger_vat_return(2026, 1)`)));
  await time('trial_balance_year', () => t.asUser(owner, (q: any) => q(`SELECT * FROM app.ledger_trial_balance('2026-01-01'::date,'2026-12-31'::date,NULL)`)));
  await time('vat_declare_jan', () => val(owner, `SELECT app.declare_vat_return_once($1, 2026, 1)::text AS v`, [randomUUID()]));
  await time('vat_declare_feb', () => val(owner, `SELECT app.declare_vat_return_once($1, 2026, 2)::text AS v`, [randomUUID()]));
  await time('lock_month_jan', () => val(owner, `SELECT app.lock_period_once($1, 2026, 1)::text AS v`, [randomUUID()]));
  await time('lock_month_feb', () => val(owner, `SELECT app.lock_period_once($1, 2026, 2)::text AS v`, [randomUUID()]));

  await profile('ledger_checks', checks);
  await profile('vat_declare_mar', () => val(owner, `SELECT app.declare_vat_return_once($1, 2026, 3)::text AS v`, [randomUUID()]));
  await profile('lock_month_mar', () => val(owner, `SELECT app.lock_period_once($1, 2026, 3)::text AS v`, [randomUUID()]));
  await profile('vat_return_read', () => t.asUser(owner, (q: any) => q(`SELECT * FROM app.ledger_vat_return(2026, 4)`)));
  await profile('trial_balance', () => t.asUser(owner, (q: any) => q(`SELECT * FROM app.ledger_trial_balance('2026-01-01'::date,'2026-12-31'::date,NULL)`)));
  save();
  log('DONE (database kept for EXPLAIN)');
} catch (e: any) {
  log(`FATAL ${e.stack ?? e}`);
  result.fatal = String(e.stack ?? e).slice(0, 1500);
  save();
}
process.exit(0);
