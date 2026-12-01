// 0945: every ledger read an AI channel can reach applies the payroll rule (app._ledger_ai_hidden_entries), or is
// listed below with the reason it shows no pay figure. The scan reads the installed functions (pg_proc, so the
// migration order of db/src/migrate.ts counts) and walks, from each root op's SQL, every function it calls, down to the
// ones that read ledger_lines / ledger_entries / ledger_unbalanced. Roots: the model-facing ops (MCP, voice and text
// chat tools), the finance agent's functions, AND every ledger read op (a ledger op added to a model tool later is
// already covered).
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { MCP_INTERNAL_OPS, TOOL_OPS } from '../src/mcp/tools.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';

/**
 * Reads the ledger tables, reachable, never a pay figure: each reviewed with its reason (pay-run lines carry no VAT
 * rate or base, no partner, and sit only on the payroll_* rule accounts). The last test keeps this list exact.
 */
const REVIEWED: Record<string, string> = {
  'app._ledger_vat_compute_filing': 'VAT return (finance agent letter): the vat_credit account and the VAT documents',
  'app._ledger_vat_historical_state': 'VAT deductions: lines with a VAT rate and a VAT base only',
  'app._ledger_posted_purchase_vat_assets': 'deductible VAT of bills and expenses (lines with a VAT rate and base)',
  'app._ledger_zeroing_ids': 'ids of the yearly a-nouveaux zeroing entries, no amount',
  'app.ledger_periods': 'entry counts per month, no amount',
  'app.ledger_close_checklist': 'income tax (67 accounts), production runs, stock movements',
  'app.ledger_checks_by_partner': 'customer / supplier partner lines only',
  'app._ledger_checks_sales': 'customer partner accounts, 7 accounts and VAT lines of invoices',
  'app._ledger_checks_purchases': 'supplier partner accounts and the vat_deductible accounts',
  'app._ledger_checks_treasury': 'bank, cash and cheque rule accounts against payments',
  'app._ledger_checks_stock': 'stock rule accounts against the stock value',
  'app._ledger_checks_activation': 'the opening_balance account (8900)',
  'app._ledger_checks_periods': 'entry numbers and counts, no amount',
  'app._ledger_checks_vat': 'VAT accounts against the VAT documents',
};
const reached = new Set<string>();

const SCHEMAS = ['app', 'finance', 'auth', 'staff', 'intake', 'notice_reader'];
const READS_LEDGER = /\b(?:ledger_lines|ledger_entries|ledger_unbalanced)\b/;
// The rule itself, or the plpgsql early exit of a function that shows an AI caller nothing.
const FILTERED = /\bapp\._ledger_ai_hidden_entries\s*\(|IF app\._payroll_ai_channel\(\) THEN\s+RETURN;/;
const RULE = 'app._ledger_ai_hidden_entries';
const CALL = /(?:\b([a-z_]+)\.)?\b([a-z_][a-z0-9_]*)\s*\(/gi;

let t: TestDb;
let bodies: Map<string, string>;

beforeAll(async () => {
  t = await createTestDb();
  const rows = await t.asAdmin((q) => q<{ name: string; body: string }>(
    `SELECT n.nspname || '.' || p.proname AS name, string_agg(p.prosrc, E'\\n') AS body
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = ANY ($1::text[]) GROUP BY 1`, [SCHEMAS]));
  bodies = new Map(rows.map((r) => [r.name.toLowerCase(), r.body]));
}, 240_000);
afterAll(async () => { await t?.db.close(); });

/** The functions a SQL text calls (schema-qualified, or a bare name the app / finance schema defines). */
function calls(sql: string): string[] {
  const out = new Set<string>();
  for (const m of sql.matchAll(CALL)) {
    const schema = m[1]?.toLowerCase();
    const fn = m[2]!.toLowerCase();
    if (schema && SCHEMAS.includes(schema)) out.add(`${schema}.${fn}`);
    else if (!schema) for (const s of ['app', 'finance']) if (bodies.has(`${s}.${fn}`)) out.add(`${s}.${fn}`);
  }
  return [...out];
}

/** Every reachable function that reads a ledger table, with the path that reaches it. */
function ledgerReaders(roots: Record<string, string>): Map<string, string> {
  const seen = new Map<string, string>();
  const stack: [string, string][] = [];
  for (const [root, sql] of Object.entries(roots)) for (const c of calls(sql)) stack.push([c, root]);
  while (stack.length) {
    const [fn, via] = stack.pop()!;
    if (seen.has(fn)) continue;
    seen.set(fn, via);
    for (const c of calls(bodies.get(fn) ?? '')) if (!seen.has(c)) stack.push([c, `${via} > ${fn}`]);
  }
  const readers = new Map<string, string>();
  for (const [fn, via] of seen) if (READS_LEDGER.test(bodies.get(fn) ?? '')) readers.set(fn, via);
  return readers;
}

function unfiltered(readers: Map<string, string>): string[] {
  for (const fn of readers.keys()) reached.add(fn);
  return [...readers].filter(([fn]) => fn !== RULE && !FILTERED.test(bodies.get(fn)!) && !(fn in REVIEWED)).map(([fn, via]) => `${fn} (via ${via})`).sort();
}

const opSql = (name: string): string => {
  const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name);
  expect(e, name).toBeDefined();
  return e!.sql;
};

it('the scan sees the installed functions and the rule', () => {
  expect(bodies.size).toBeGreaterThan(500);
  expect(bodies.get('app._ledger_ai_hidden_entries')).toMatch(/_payroll_ai_channel\(\)/);
  // The report helper and the direct readers of the ledger ops carry the rule.
  for (const fn of ['app._ledger_rep_lines', 'app.ledger_entries_list', 'app.ledger_entry', 'app.ledger_checks']) {
    expect(bodies.get(fn), fn).toMatch(/\bapp\._ledger_ai_hidden_entries\s*\(/);
  }
  expect(bodies.get('app._ledger_checks_payroll')).toMatch(/IF app\._payroll_ai_channel\(\) THEN\s+RETURN;/);
});

it('every ledger read reachable from a model-facing op or the finance agent applies the payroll rule', () => {
  const roots: Record<string, string> = {};
  for (const name of new Set([...Object.values(TOOL_OPS).flat(), ...MCP_INTERNAL_OPS])) roots[name] = opSql(name);
  for (const fn of bodies.keys()) if (fn.startsWith('finance.')) roots[fn] = `${fn}()`;
  expect(unfiltered(ledgerReaders(roots))).toEqual([]);
});

it('every ledger read op applies the payroll rule, so adding one to a model tool cannot leak pay', () => {
  const roots: Record<string, string> = {};
  for (const [name, e] of REGISTRY) {
    if (name.startsWith('ledger.') && typeof e.guard === 'object' && 'permission' in e.guard && e.guard.permission === 'ledger.view') roots[name] = e.sql;
  }
  expect(Object.keys(roots)).toEqual(expect.arrayContaining(['ledger.entries', 'ledger.trial_balance', 'ledger.checks', 'ledger.account_lines']));
  const readers = ledgerReaders(roots);
  expect([...readers.keys()]).toEqual(expect.arrayContaining(['app._ledger_rep_lines', 'app.ledger_entries_list', 'app.ledger_entry', 'app.ledger_checks']));
  expect(unfiltered(readers)).toEqual([]);
});

it('the reviewed list is exact: each entry reads the ledger and is reached by one of the scans above', () => {
  for (const fn of Object.keys(REVIEWED)) {
    expect(bodies.get(fn), fn).toMatch(READS_LEDGER);
    expect(reached.has(fn), fn).toBe(true);
  }
});
