// 0971: every ledger read an AI channel can reach applies the payroll rule (app._ledger_ai_hidden_entries), or is
// listed below with the reason it shows no pay figure and the hash of the body that was reviewed. The scan reads the
// installed functions (pg_proc, after the real migrations; SQL comments stripped) and walks, from each root op's SQL,
// every function it calls (any schema prefix, or a bare name the search path resolves to app / finance / public), down
// to the ones that read ledger_lines / ledger_entries / ledger_unbalanced. Roots: the model-facing ops (MCP, voice and
// text chat tools), the finance agent's functions, AND every ledger read op (a ledger op added to a model tool later is
// already covered). A negative probe (rolled back) proves a new unfiltered reader is caught.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { MCP_INTERNAL_OPS, TOOL_OPS } from '../src/mcp/tools.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';

/**
 * Reads the ledger tables, reachable, never a pay figure: each reviewed with its reason (pay-run lines carry no VAT
 * rate or base, no partner, and sit only on the payroll_* rule accounts) and pinned to the sha256 of the reviewed
 * body (prosrc, CRLF as LF): any rewrite of the function fails here until it is reviewed again.
 */
const REVIEWED: Record<string, [reason: string, sha256: string]> = {
  'app._ledger_vat_compute_filing': ['VAT return (finance agent letter): the vat_credit account and the VAT documents (re-reviewed 1622: the rounding of deductions already declared comes from the frozen returns through app._ledger_vat_ded_declared, no ledger_lines / ledger_entries read there, no new ledger read here)',
    'fd3a5101158b0dc8de6efa686cddfa69fa2018522b497df14edefabcf574558c'],
  'app._ledger_vat_historical_state': ['VAT deductions: lines with a VAT rate and a VAT base only (re-reviewed 1050 #188 & 1182 W4-7a: ignores reverted clears in payment_status_history, no new ledger reads; 1485: endorsed history rows date like cleared ones, via app._ledger_vat_hday, no new ledger read; 1616: cash totals and VAT accounts of supplier bills read once for the company, supplier_invoice postings only as before, no new ledger_lines / ledger_entries read)',
    '26d56f00e07346af0fd3653731695ecc9c8bc340d6418a2424040d77190c8716'],
  'app._ledger_posted_purchase_vat_assets': ['deductible VAT of bills and expenses (lines with a VAT rate and base)',
    '88336ea5a85a977c15be9b09634b973b0c519fbea8d4d6c96d0929fc14a169d3'],
  'app._ledger_zeroing_ids': ['ids of the yearly a-nouveaux zeroing entries, no amount',
    '5e5d35829f43c9ba6701e3e98f168133d1edc86142dd1b7842b9c4635db3a396'],
  'app.ledger_periods': ['entry counts per month, no amount',
    '381d51bc197ddc9973c6a3168df7ac331b23fe3df3952d80a54131c5436c2d1a'],
  'app.ledger_close_checklist': ['income tax (67 accounts), production runs, stock movements',
    '04c1f16f5269e0c413536552902f55e8e1a9858c8aacb34d0be561d482d8d8fa'],
  'app.ledger_checks_by_partner': ['customer / supplier partner lines only (re-reviewed 1485: endorsed joins the payment status lists, no new ledger read); re-reviewed 1570: the customer document side subtracts deposit HT from invoice lines via app._advance_line_ht, which reads invoices / invoice_lines only, no new ledger read; re-reviewed 1601: the customer document side adds the money given back (app._refund_lines_on, which reads customer_refunds and its lines only), no new ledger read; re-reviewed 1621: payment statuses read from app._payment_status_live, the same table without undone steps, no new ledger read',
    '5c092e260e2dc253d5bfb40320db32b36fb8b323d338b081b43b3880fa00b788'],
  'app._ledger_checks_sales': ['customer partner accounts, 7 accounts and VAT lines of invoices (re-reviewed 1485: endorsed joins the payment status list, no new ledger read); re-reviewed 1570: the document side of receivables and sales_ht subtracts deposit HT from invoice lines via app._advance_line_ht, which reads invoices / invoice_lines only, no new ledger read; re-reviewed 1601: the document side of receivables adds the money given back to customers (app._refund_lines_on, which reads customer_refunds and its lines only), no new ledger read; re-reviewed 1621: payment statuses read from app._payment_status_live, the same table without undone steps, no new ledger read',
    '80e26163fde4126d4d23ef1ff14620c5779b213df1f4e2b61ec1a195373428c3'],
  'app._ledger_checks_purchases': ['supplier partner accounts and the vat_deductible accounts (re-reviewed 1614: the « à recalculer » notes leave out the deleted ones and keep those without a payment as cause, no new ledger read); re-reviewed 1621: payment statuses read from app._payment_status_live, the same table without undone steps, no new ledger read',
    '944db6c856a57a50c82d41d364c62bd75ddfd00ffe7aa59bb77b450bdcaf413c'],
  // W4-4 (1031), W4-1 (1035), W4-5 (1166) & W4-7b (1189): a payroll or occasional payment's hidden entry credits
  // the bank / 51419; cheques_issued & notes_issued filter out app._ledger_ai_hidden_entries (so payroll cheques
  // on 51419 stay invisible to AI), and per-bank bank_vs_typed:<id> and total bank_vs_typed rows are left out for
  // an AI caller of a company that has any occasional or payroll settlement events. Re-reviewed.
  'app._ledger_checks_treasury': ['bank, cash and cheque rule accounts against payments + uncashed category cheques (51419/4415 filtered by _ledger_ai_hidden_entries); bank_vs_typed* hidden from AI when occasional or payroll settlements exist; re-reviewed 1621: payment statuses read from app._payment_status_live, the same table without undone steps, no new ledger read',
    '61cdbbf3da2ee597e4446521bb3bdd1ff9a46b97ed73ef58b8559de58337e7d3'],
  'app._ledger_checks_stock': ['stock rule accounts against the stock value (re-reviewed 1604: the information row "received, not billed" takes a received service from its receipt line, reading receipts and receipt_lines, at the cost basis of the receipt day (app._cost_basis_at: cost_basis_switches and companies.cost_basis); no new ledger read, no pay table)',
    'ff716e5f945a8d135a8f2650aa1b7c0be98edd1b7b6d3b50984ef1cbbe39495f'],
  'app._ledger_checks_periods': ['current-company journal and fiscal-year counts. Only human ledger checks compare restored series floors with posted numbers. No amounts are read',
    'e33dedc32e90cf1d4a818d5d76dc5795fbaee572071d1e83f3e5ef375044ec07'],
  'app._ledger_checks_vat': ['VAT accounts against the VAT documents',
    '6602b2845713e4ed6590d95d7af6a8bcba4e2ff96b00d4dfa1806a54b9ea2808'],
};
const reached = new Set<string>();

const SCHEMAS = ['app', 'finance', 'auth', 'staff', 'intake', 'notice_reader', 'public'];
/** A bare call resolves through the functions' search path (app, public) or the finance schema's own. */
const BARE = ['app', 'finance', 'public'];
const READS_LEDGER = /\b(?:ledger_lines|ledger_entries|ledger_unbalanced)\b/;
const RULE = 'app._ledger_ai_hidden_entries';
// The rule itself, or the plpgsql early exit of a function that shows an AI caller nothing. Matched on code only.
const FILTERED = /\bapp\._ledger_ai_hidden_entries\s*\(|IF app\._payroll_ai_channel\(\) THEN\s+RETURN;/;
const CALL = /(?<![\w.])(?:([a-z_][a-z0-9_]*)\s*\.\s*)?([a-z_][a-z0-9_]*)\s*\(/gi;

type Bodies = Map<string, { raw: string; code: string }>;
type Query = <T>(sql: string, args?: unknown[]) => Promise<T[]>;

const lf = (s: string) => s.replace(/\r\n/g, '\n');
/** The code without SQL comments (a name in a comment calls nothing and filters nothing). */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

async function load(q: Query): Promise<Bodies> {
  const rows = await q<{ name: string; body: string }>(
    `SELECT n.nspname || '.' || p.proname AS name, string_agg(p.prosrc, E'\\n' ORDER BY p.oid::regprocedure::text) AS body
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_language l ON l.oid = p.prolang
      WHERE n.nspname = ANY ($1::text[]) AND l.lanname IN ('sql', 'plpgsql')
      GROUP BY 1`, [SCHEMAS]);
  return new Map(rows.map((r) => [r.name.toLowerCase(), { raw: lf(r.body), code: stripComments(lf(r.body)) }]));
}

/** The functions a SQL text calls: any schema prefix the scan knows, or a bare name (search path). */
function calls(b: Bodies, sql: string): string[] {
  const out = new Set<string>();
  for (const m of stripComments(sql).matchAll(CALL)) {
    const schema = m[1]?.toLowerCase();
    const fn = m[2]!.toLowerCase();
    if (schema) {
      if (b.has(`${schema}.${fn}`)) out.add(`${schema}.${fn}`);
    } else {
      for (const s of BARE) if (b.has(`${s}.${fn}`)) out.add(`${s}.${fn}`);
    }
  }
  return [...out];
}

/** Every reachable function that reads a ledger table, with the path that reaches it. */
function ledgerReaders(b: Bodies, roots: Record<string, string>): Map<string, string> {
  const seen = new Map<string, string>();
  const stack: [string, string][] = [];
  for (const [root, sql] of Object.entries(roots)) for (const c of calls(b, sql)) stack.push([c, root]);
  while (stack.length) {
    const [fn, via] = stack.pop()!;
    if (seen.has(fn)) continue;
    seen.set(fn, via);
    for (const c of calls(b, b.get(fn)?.raw ?? '')) if (!seen.has(c)) stack.push([c, `${via} > ${fn}`]);
  }
  const readers = new Map<string, string>();
  for (const [fn, via] of seen) if (READS_LEDGER.test(b.get(fn)?.code ?? '')) readers.set(fn, via);
  return readers;
}

function unfiltered(b: Bodies, readers: Map<string, string>): string[] {
  for (const fn of readers.keys()) reached.add(fn);
  return [...readers].filter(([fn]) => fn !== RULE && !FILTERED.test(b.get(fn)!.code) && !(fn in REVIEWED))
    .map(([fn, via]) => `${fn} (via ${via})`).sort();
}

/** Reviewed entries whose installed body is not the reviewed one. */
const drifted = (b: Bodies): string[] => Object.entries(REVIEWED)
  .filter(([fn, [, hash]]) => sha(b.get(fn)?.raw ?? '') !== hash).map(([fn]) => `${fn} ${sha(b.get(fn)?.raw ?? '')}`);

const modelRoots = (b: Bodies): Record<string, string> => {
  const roots: Record<string, string> = {};
  for (const name of new Set([...Object.values(TOOL_OPS).flat(), ...MCP_INTERNAL_OPS])) {
    const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name);
    expect(e, name).toBeDefined();
    roots[name] = e!.sql;
  }
  for (const fn of b.keys()) if (fn.startsWith('finance.')) roots[fn] = `${fn}()`;
  return roots;
};
const ledgerOpRoots = (): Record<string, string> => {
  const roots: Record<string, string> = {};
  for (const [name, e] of REGISTRY) {
    if (name.startsWith('ledger.') && typeof e.guard === 'object' && 'permission' in e.guard && e.guard.permission === 'ledger.view') roots[name] = e.sql;
  }
  return roots;
};

let t: TestDb;
let bodies: Bodies;

beforeAll(async () => {
  t = await createTestDb();
  bodies = await t.asAdmin((q) => load(q as Query));
}, 240_000);
afterAll(async () => { await t?.db.close(); });

it('the scan sees the installed functions and the rule', () => {
  expect(bodies.size).toBeGreaterThan(500);
  expect(bodies.get(RULE)!.code).toMatch(/_payroll_ai_channel\(\)/);
  // The report helper and the direct readers of the ledger ops carry the rule.
  for (const fn of ['app._ledger_rep_lines', 'app.ledger_entries_list', 'app.ledger_entry', 'app.ledger_checks']) {
    expect(bodies.get(fn)!.code, fn).toMatch(/\bapp\._ledger_ai_hidden_entries\s*\(/);
  }
  expect(bodies.get('app._ledger_checks_payroll')!.code).toMatch(/IF app\._payroll_ai_channel\(\) THEN\s+RETURN;/);
});

it('every ledger read reachable from a model-facing op or the finance agent applies the payroll rule', () => {
  expect(unfiltered(bodies, ledgerReaders(bodies, modelRoots(bodies)))).toEqual([]);
});

it('every ledger read op applies the payroll rule, so adding one to a model tool cannot leak pay', () => {
  const roots = ledgerOpRoots();
  expect(Object.keys(roots)).toEqual(expect.arrayContaining(['ledger.entries', 'ledger.trial_balance', 'ledger.checks', 'ledger.account_lines']));
  const readers = ledgerReaders(bodies, roots);
  expect([...readers.keys()]).toEqual(expect.arrayContaining(['app._ledger_rep_lines', 'app.ledger_entries_list', 'app.ledger_entry', 'app.ledger_checks']));
  expect(unfiltered(bodies, readers)).toEqual([]);
});

it('the reviewed list is exact: each entry reads the ledger, is reached by a scan above, and is the reviewed body', () => {
  for (const fn of Object.keys(REVIEWED)) {
    expect(bodies.get(fn)?.code, fn).toMatch(READS_LEDGER);
    expect(reached.has(fn), fn).toBe(true);
  }
  expect(drifted(bodies)).toEqual([]);
});

it('negative probe (rolled back): a new reader in public, called bare, naming the rule only in comments, is caught; a rewritten reviewed body is caught', async () => {
  const probe = new Error('rollback probe');
  let caught: string[] = [];
  await expect(t.asAdmin(async (q) => {
    await q(`CREATE FUNCTION public.zz_probe_pay_read() RETURNS bigint LANGUAGE sql STABLE AS $$
               -- looks filtered: app._ledger_ai_hidden_entries(app.current_company_id())
               /* app._ledger_ai_hidden_entries( */
               SELECT sum(l.debit_centimes)::bigint FROM public.ledger_lines l
             $$`);
    await q(`CREATE FUNCTION app.zz_probe_root() RETURNS bigint LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
             BEGIN
               RETURN zz_probe_pay_read();
             END $$`);
    const withProbe = await load(q as Query);
    caught = unfiltered(withProbe, ledgerReaders(withProbe, { 'probe.op': 'SELECT app.zz_probe_root() AS n' }));
    throw probe;
  })).rejects.toBe(probe);
  expect(caught).toEqual(['public.zz_probe_pay_read (via probe.op > app.zz_probe_root)']);
  expect(bodies.has('public.zz_probe_pay_read')).toBe(false);
  // A reviewed function rewritten (here: one more line) no longer matches its reviewed body.
  const rewritten: Bodies = new Map(bodies);
  const old = bodies.get('app.ledger_periods')!;
  rewritten.set('app.ledger_periods', { raw: `${old.raw}\n-- changed`, code: old.code });
  expect(drifted(rewritten)).toEqual([expect.stringMatching(/^app\.ledger_periods [0-9a-f]{64}$/)]);
});
