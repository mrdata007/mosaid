// `npm run finance-agent -- [--kind letter|alerts|both] [--status] [--limit N]`
// Runs the finance agent V1 scheduled worker (template-only, zero AI model calls, zero outbound HTTP).
// Connects via DATABASE_URL and switches to app_auth for every finance.* call.
import { pathToFileURL } from 'node:url';
import { pgPool } from '../db.js';
import { inAiTransaction } from '../executor.js';
import { runFinanceWorker, type FinanceAgentMode } from '../finance/worker.js';

export function parseFinanceWorkerArgs(argv: readonly string[]): { kind: 'letter' | 'alerts' | 'both'; status: boolean; limit: number } {
  let kind: 'letter' | 'alerts' | 'both' = 'both';
  let status = false;
  let limit = 50;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--status') {
      status = true;
    } else if (a === '--kind') {
      const v = argv[++i];
      if (v !== 'letter' && v !== 'alerts' && v !== 'both') throw new Error('config_invalid: --kind');
      kind = v;
    } else if (a === '--limit') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 200) throw new Error('config_invalid: --limit');
      limit = n;
    } else {
      throw new Error(`config_invalid: ${a}`);
    }
  }
  return { kind, status, limit };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const modeRaw = process.env.FINANCE_AGENT ?? 'off';
  if (modeRaw !== 'off' && modeRaw !== 'test' && modeRaw !== 'on') {
    console.error('config_invalid: FINANCE_AGENT');
    process.exit(1);
  }
  const mode: FinanceAgentMode = modeRaw;
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error('config_invalid: DATABASE_URL');
    process.exit(1);
  }
  let args: ReturnType<typeof parseFinanceWorkerArgs>;
  try {
    args = parseFinanceWorkerArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'config_invalid');
    process.exit(1);
  }
  const pool = pgPool(dbUrl, 2);
  try {
    if (args.status) {
      const rows = await inAiTransaction(pool, async (c) => {
        await c.query('SET LOCAL ROLE app_auth');
        return c.query<{ v: unknown }>('SELECT finance.worker_status($1) AS v', [mode]);
      });
      console.log(JSON.stringify({ mode, ...(rows[0]?.v as object) }, null, 2));
    } else {
      const res = await runFinanceWorker({ pool, mode, kind: args.kind, limit: args.limit, log: (l) => console.log(l) });
      if (res.refused) process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}
