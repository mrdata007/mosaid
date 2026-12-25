// Issue #268 (1136): no wage or per-employee labour cost reaches any AI model, enforced in the database. A scan over
// the installed database (real migrations, PGlite) that fails when a future change opens a new path:
//   1. every function a model-facing op reaches (MCP, voice and text chat tools, the finance agent's functions;
//      walked through every function call, any schema prefix or a bare name) whose code names a wage source (an
//      hourly cost, day / hourly rate, monthly base, a labour amount or the wage views) either applies the AI wall
//      (app._payroll_ai_channel / app._payroll_wall / app.require_payroll_enabled: it refuses or shows nothing on an
//      AI channel; the walk does not go below it) or is reviewed below (reason + sha256 of the reviewed body; the
//      walk does not go below a reviewed function either: its review covers what it returns);
//   2. every model-facing op whose OWN SQL names a wage source or returns a wage-like key (labour, wage, salary,
//      hourly, day rate) applies the AI wall in that SQL (runs.get, 1136).
//   3. (#281, 1340) every model-facing op whose OWN SQL reads an item cost / value source (item_costs,
//      stock_movement_values, item_catalog_costs) blanks it for manufactured items through app.ai_cost_hidden_items()
//      (the produced items on an AI channel, empty elsewhere): a made item's value or unit cost carries its runs'
//      labour (output value - materials, / minutes = an hourly rate). items.get, stock.items, stock.moves, runs.get.
//   4. (#343) the same cost sources, followed through the database like block 1 does for wages: every function AND view
//      a model-facing op reaches (op SQL > function > function > view ...; the finance / intake / notice_reader roots too)
//      whose code names a cost source (item_costs, stock_movement_values, item_catalog_costs, stock_count_line_costs,
//      stock_movements.value_centimes) or is one of the project / tender cost functions either applies the wall
//      (app.ai_cost_hidden_items: the walk does not go below it) or is reviewed below (reason + sha256 of the body).
//      Block 3 only reads an op's own SQL, so a future SECURITY DEFINER function or view that reads a made item's cost
//      for a model op passed it; block 4 closes that path.
// So adding, say, timesheets.list (app.timesheet_line_cost: the hourly cost of one person's line) to a model tool
// fails here until that path is walled. A negative probe (rolled back) proves a new reader and a new op are caught.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { MCP_INTERNAL_OPS, TOOL_OPS } from '../src/mcp/tools.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { READ_TOOL_OPS } from '../src/mcp/tools-read.js';
import { VOICE_TOOLS } from '../src/voice-chat/tools.js';

/** Reviewed functions that read a wage source, reachable from a model-facing op, without the wall. */
const REVIEWED: Record<string, [reason: string, sha256: string]> = {
  'app.run_step_times': ['0050 "time is not money": step, employee, minutes only; the hourly cost of app._run_minutes is not returned',
    '4a50b3126cd0b3afc065ce058b59b2d89e5d3d6db6eb9d20f210c857649df0fc'],
};

/** Reviewed functions / views that read a cost source, reachable from a model-facing op, without the wall. Exact list. */
const REVIEWED_COST: Record<string, [reason: string, sha256: string]> = {
  'finance._run_alert_rules': ['0709 nightly engine of the finance worker (no model): reads movement values to WRITE the A4_stock alert facts, returns only counts; ' +
    'every model-visible projection of those facts (app._finance_alert_project / _finance_can_see_alert / finance_alerts_list) walls the value of a made item on an AI channel (1450, #344); ' +
    're-reviewed 1601: the A5_customer alert takes off what was given back on the payment (app._refunded_live: customer_refunds and its lines only), no new cost read; ' +
    '1620: the A3_cash_limit amounts leave out documented cash (app._cgi_counted_cash: payment_allocations only) and the night a documented settlement is undone is read, no new cost read',
    '7abf83680069bc51cf84432a63f7103b492819107240c73a192999bb1da5b9e5'],
};

/**
 * Ops the model-backed routes run outside the tool lists, all on the AI channel: the tender reader
 * (api/src/ai/routes.ts: begin / finish and the document + file reads it opens), the voice name flow
 * (api/src/voice/routes.ts), and the text / voice chat begin (api/src/text-chat, api/src/voice-chat).
 */
const MODEL_ROUTE_OPS = ['ai.tender_read_begin', 'ai.tender_go_begin', 'ai.finish', 'drive_documents.get', 'files.get',
  'files.open_drive', 'voice.name_lookup', 'voice.name_begin', 'voice.name_finish', 'text_chat.begin', 'voice_chat.begin'];
/** Schemas whose every function runs for a model-backed worker (finance agent, inbox reader, notice reader): all roots. */
const MODEL_SCHEMAS = ['finance.', 'intake.', 'notice_reader.'];
const SCHEMAS = ['app', 'finance', 'auth', 'staff', 'intake', 'notice_reader', 'public'];
const BARE = ['app', 'finance', 'public'];
/** A wage source named in SQL code: the columns, the derived labour, the wage views, the pay terms table. */
const WAGE = /\b(?:hourly_cost_centimes|day_rate_centimes|hourly_rate_centimes|base_monthly_centimes|labou?r_centimes|employee_costs|employee_day_rates|employee_pay_terms)\b/i;
/** A wage-like key an op returns (a JSON key in its SQL). */
const WAGE_KEY = /'[a-z_]*(?:labou?r|wage|salar|hourly|day_?rate)[a-z_]*'/i;
const WALL = /\bapp\.(?:_payroll_ai_channel|_payroll_wall|require_payroll_enabled)\s*\(/;
/** An item cost / value source named in an op's SQL (#281): stock value, movement values, catalogue cost. */
const COST = /\b(?:item_costs|stock_movement_values|item_catalog_costs)\b/i;
/** The manufactured-item cost wall (1340): produced items on an AI channel, whose cost / value the op blanks. */
const MFG_WALL = /\bapp\.ai_cost_hidden_items\s*\(/;
/** The ops that show an item cost / value today (the tool host's MFG_COST_OPS, 0224); each must apply MFG_WALL. */
const MFG_COST_OPS = ['items.get', 'runs.get', 'stock.items', 'stock.moves'];
/** A cost source named in function / view code (#343): the item cost views and tables, the count-line costs, a movement's value. */
const COST_SRC = /\b(?:item_costs|stock_movement_values|item_catalog_costs|stock_count_line_costs|value_centimes)\b/i;
/** Project / tender cost functions: reaching one from a model op is a cost path by itself (its body is reviewed below if allowed). */
const COST_FUNCS = ['app.project_cost_lines', 'app.chantier_costs_by_lot', 'app.estimate_product_cost', 'app.tender_line_costs'];
/** The cost source relations (stock_movement_values is a view; item_costs, item_catalog_costs, stock_count_line_costs are tables): leaves of the walk, named in COST_SRC; their readers are what the walk reports. */
const COST_LEAVES = ['public.stock_movement_values', 'public.item_costs', 'public.item_catalog_costs', 'public.stock_count_line_costs'];
const CALL = /(?<![\w.])(?:([a-z_][a-z0-9_]*)\s*\.\s*)?([a-z_][a-z0-9_]*)\s*\(/gi;

type Bodies = Map<string, { raw: string; code: string; view?: boolean }>;
type Query = <T>(sql: string, args?: unknown[]) => Promise<T[]>;

const lf = (s: string) => s.replace(/\r\n/g, '\n');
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

/** Views of the model-visible schemas, by name (`public.item_costs`): their definition is code a function can reach. */
async function loadViews(q: Query, b: Bodies): Promise<Bodies> {
  const rows = await q<{ name: string; body: string }>(
    `SELECT schemaname || '.' || viewname AS name, definition AS body FROM pg_views WHERE schemaname = ANY ($1::text[])`, [SCHEMAS]);
  const out: Bodies = new Map(b);
  for (const r of rows) {
    // A view must never replace a function body of the same name (it would hide the function from every walk).
    expect(b.has(r.name.toLowerCase()), r.name).toBe(false);
    out.set(r.name.toLowerCase(), { raw: lf(r.body), code: stripComments(lf(r.body)), view: true });
  }
  return out;
}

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

/** The views a SQL text reads (FROM / JOIN, schema prefix or a bare name in public / app). */
const REL = /\b(?:from|join)\s+(?:([a-z_][a-z0-9_]*)\s*\.\s*)?([a-z_][a-z0-9_]*)/gi;
function views(b: Bodies, sql: string): string[] {
  const out = new Set<string>();
  for (const m of stripComments(sql).matchAll(REL)) {
    const rel = m[2]!.toLowerCase();
    for (const s of m[1] ? [m[1].toLowerCase()] : ['public', 'app']) if (b.get(`${s}.${rel}`)?.view) out.add(`${s}.${rel}`);
  }
  return [...out];
}

/** What one walk looks for: a source, the wall that stops the walk, the reviewed bodies, how the walk follows code. */
interface Policy {
  hit: (name: string, code: string) => boolean;
  wall: RegExp;
  reviewed: Record<string, [reason: string, sha256: string]>;
  follow: (b: Bodies, sql: string) => string[];
}
const WAGE_POLICY: Policy = { hit: (_n, code) => WAGE.test(code), wall: WALL, reviewed: REVIEWED, follow: calls };
/** Cost walk (#343): functions and views, any node that names a cost source or is a project / tender cost function. */
const COST_POLICY: Policy = {
  // The source views themselves are leaves: an op reading one directly is block 3's business (own SQL + the wall).
  hit: (name, code) => !COST_LEAVES.includes(name) && (COST_SRC.test(code) || COST_FUNCS.includes(name)),
  wall: MFG_WALL,
  reviewed: REVIEWED_COST,
  follow: (b, sql) => [...calls(b, sql), ...views(b, sql)],
};

const reviewedBy = (p: Policy, b: Bodies, fn: string) => p.reviewed[fn]?.[1] === sha(b.get(fn)?.raw ?? '');

/**
 * Every reachable node (function, or view for the cost walk) that reads a source and is neither walled nor a reviewed
 * body, with the path that reaches it. The walk stops at a walled node and at a reviewed one; a reviewed node is
 * reported in `reached`.
 */
function leaks(p: Policy, b: Bodies, roots: Record<string, string>, reached = new Set<string>()): string[] {
  const seen = new Map<string, string>();
  const stack: [string, string][] = [];
  for (const [root, sql] of Object.entries(roots)) for (const c of p.follow(b, sql)) stack.push([c, root]);
  while (stack.length) {
    const [fn, via] = stack.pop()!;
    if (seen.has(fn)) continue;
    seen.set(fn, via);
    const code = b.get(fn)?.code ?? '';
    if (p.wall.test(code)) continue;
    if (fn in p.reviewed) {
      reached.add(fn);
      if (reviewedBy(p, b, fn)) continue;
    }
    for (const c of p.follow(b, b.get(fn)?.raw ?? '')) if (!seen.has(c)) stack.push([c, `${via} > ${fn}`]);
  }
  return [...seen]
    .filter(([fn]) => { const code = b.get(fn)?.code ?? ''; return p.hit(fn, code) && !p.wall.test(code) && !reviewedBy(p, b, fn); })
    .map(([fn, via]) => `${fn} ${sha(b.get(fn)?.raw ?? '')} (via ${via})`).sort();
}
const wageLeaks = (b: Bodies, roots: Record<string, string>, reached = new Set<string>()): string[] => leaks(WAGE_POLICY, b, roots, reached);
const costLeaks = (b: Bodies, roots: Record<string, string>, reached = new Set<string>()): string[] => leaks(COST_POLICY, b, roots, reached);

/** Model-facing ops whose own SQL names a wage source or returns a wage-like key without the wall. */
const unwalledOps = (ops: Record<string, string>): string[] => Object.entries(ops)
  .filter(([, sql]) => { const code = stripComments(sql); return (WAGE.test(code) || WAGE_KEY.test(code)) && !WALL.test(code); })
  .map(([n]) => n).sort();

/** Model-facing ops whose own SQL reads an item cost / value source without the manufactured-item wall (#281). */
const unwalledCostOps = (ops: Record<string, string>): string[] => Object.entries(ops)
  .filter(([, sql]) => { const code = stripComments(sql); return COST_SRC.test(code) && !MFG_WALL.test(code); })
  .map(([n]) => n).sort();

const modelOps = (): Record<string, string> => {
  const roots: Record<string, string> = {};
  for (const name of new Set([...Object.values(TOOL_OPS).flat(), ...MCP_INTERNAL_OPS, ...MODEL_ROUTE_OPS])) {
    const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name);
    expect(e, name).toBeDefined();
    roots[name] = e!.sql;
  }
  return roots;
};
const modelRoots = (b: Bodies): Record<string, string> => {
  const roots = modelOps();
  for (const fn of b.keys()) if (MODEL_SCHEMAS.some((x) => fn.startsWith(x))) roots[fn] = `${fn}()`;
  return roots;
};

let t: TestDb;
let bodies: Bodies;

beforeAll(async () => {
  t = await createTestDb();
  bodies = await t.asAdmin(async (q) => loadViews(q as Query, await load(q as Query)));
}, 240_000);
afterAll(async () => { await t?.db.close(); });

it('the scan sees the installed wall: run_step_minutes refuses on an AI channel, runs.get is a model-facing op', () => {
  expect(bodies.size).toBeGreaterThan(500);
  expect(bodies.get('app.run_step_minutes')!.code).toMatch(/IF app\._payroll_ai_channel\(\) THEN\s+RAISE EXCEPTION 'forbidden_role'/);
  const roots = Object.keys(modelRoots(bodies));
  expect(roots).toContain('runs.get');
  // The voice and text chat tools are roots (their ops are in TOOL_OPS); so are the model routes and worker schemas.
  for (const tool of VOICE_TOOLS) for (const op of READ_TOOL_OPS[tool]) expect(roots, op).toContain(op);
  for (const op of MODEL_ROUTE_OPS) expect(roots, op).toContain(op);
  for (const x of MODEL_SCHEMAS) expect(roots.some((r) => r.startsWith(x)), x).toBe(true);
  expect(stripComments(REGISTRY.get('runs.get')!.sql)).toMatch(/has_permission\('costs\.view'\) AND NOT app\._payroll_ai_channel\(\)/);
});

it('every wage reader a model-facing op or the finance agent reaches applies the AI wall or is a reviewed body', () => {
  const reached = new Set<string>();
  expect(wageLeaks(bodies, modelRoots(bodies), reached)).toEqual([]);
  // The reviewed list is exact: each entry is reached and names a wage source (directly or through what it calls).
  expect([...reached].sort()).toEqual(Object.keys(REVIEWED).sort());
});

it('every model-facing op whose own SQL reads a wage or returns a wage-like key applies the AI wall in that SQL', () => {
  const ops = modelOps();
  expect(unwalledOps(ops)).toEqual([]);
  // runs.get is one of them (labourCentimes): the check is not empty.
  expect(Object.entries(ops).filter(([, sql]) => WAGE_KEY.test(stripComments(sql))).map(([n]) => n)).toContain('runs.get');
});

it('a wage op off the model tools today (timesheets.list: one person\'s hourly cost) would be caught if added', () => {
  const e = REGISTRY.get('timesheets.list')!;
  expect(Object.keys(modelOps())).not.toContain('timesheets.list');
  expect(wageLeaks(bodies, { 'timesheets.list': e.sql }).join('\n')).toMatch(/app\.timesheet_line_cost /);
});

it('negative probe (rolled back): a new wage reader called bare, naming the wall only in comments, and a new op are caught', async () => {
  const probe = new Error('rollback probe');
  let caught: string[] = [];
  await expect(t.asAdmin(async (q) => {
    await q(`CREATE FUNCTION public.zz_probe_wage() RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER AS $$
               -- looks walled: app._payroll_ai_channel()
               /* app._payroll_wall( */
               SELECT max(e.hourly_cost_centimes) FROM public.employees e
             $$`);
    await q(`CREATE FUNCTION app.zz_probe_root() RETURNS bigint LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
             BEGIN
               RETURN zz_probe_wage();
             END $$`);
    const withProbe = await load(q as Query);
    caught = wageLeaks(withProbe, { 'probe.op': 'SELECT app.zz_probe_root() AS n' });
    throw probe;
  })).rejects.toBe(probe);
  expect(caught).toEqual([expect.stringMatching(/^public\.zz_probe_wage [0-9a-f]{64} \(via probe\.op > app\.zz_probe_root\)$/)]);
  expect(unwalledOps({
    'probe.key': `SELECT json_build_object('id', r.id, 'wageCentimes', r.quantity) AS v FROM public.production_runs r -- app._payroll_ai_channel()`,
    'probe.col': 'SELECT e.day_rate_centimes FROM public.employee_day_rates e',
    'probe.ok': `SELECT json_build_object('labourCentimes', CASE WHEN NOT app._payroll_ai_channel() THEN 1 END) AS v`,
  })).toEqual(['probe.col', 'probe.key']);
  // A reviewed body rewritten no longer counts as reviewed.
  const old = bodies.get('app.run_step_times')!;
  const rewritten: Bodies = new Map(bodies);
  rewritten.set('app.run_step_times', { raw: `${old.raw}\n-- changed`, code: old.code });
  expect(wageLeaks(rewritten, { 'runs.get': REGISTRY.get('runs.get')!.sql }).join('\n')).toMatch(/app\._interval_minutes /);
});

describe('#281 a manufactured item\'s cost / value (it carries its runs\' labour) is blanked in SQL on an AI channel', () => {
  it('the wall helper is installed: produced items only, and only on an AI channel', () => {
    const code = bodies.get('app.ai_cost_hidden_items')?.code ?? '';
    expect(code).toMatch(/app\.produced_item_ids\(\)/);
    expect(code).toMatch(/WHERE app\._payroll_ai_channel\(\)/);
  });

  it('every model-facing op whose own SQL reads an item cost / value source applies the manufactured-item wall', () => {
    const ops = modelOps();
    expect(unwalledCostOps(ops)).toEqual([]);
    // Not empty: the four ops the tool host filters (0224) are model-facing, read a cost source and apply the wall.
    const readers = Object.entries(ops).filter(([, sql]) => COST.test(stripComments(sql))).map(([n]) => n);
    expect(readers).toEqual(expect.arrayContaining(MFG_COST_OPS));
    for (const name of MFG_COST_OPS) expect(stripComments(ops[name]!), name).toMatch(MFG_WALL);
  });

  it('negative probe: an op reading an item cost without the wall (or naming it only in a comment) is caught', () => {
    expect(unwalledCostOps({
      'probe.value': `SELECT json_build_object('valueCentimes', ic.total_value_centimes) AS v FROM public.item_costs ic -- app.ai_cost_hidden_items()`,
      'probe.move': 'SELECT v.value_centimes FROM public.stock_movement_values v',
      'probe.count': 'SELECT k.unit_cost_centimes FROM public.stock_count_line_costs k',
      'probe.ok': `SELECT ic.total_value_centimes FROM public.item_costs ic
                    WHERE NOT EXISTS (SELECT 1 FROM app.ai_cost_hidden_items() x WHERE x = ic.item_id)`,
    })).toEqual(['probe.count', 'probe.move', 'probe.value']);
  });
});

describe('#343 the cost sources are followed through database functions and views, not only the op\'s own SQL', () => {
  const opWith = (fn: string): [string, string] => {
    const hit = [...REGISTRY.entries()].find(([, e]) => e.sql.includes(fn));
    expect(hit, fn).toBeDefined();
    return [hit![0], hit![1].sql];
  };

  it('every function or view a model-facing op or worker reaches that reads a cost source applies the wall or is a reviewed body', () => {
    const reached = new Set<string>();
    expect(costLeaks(bodies, modelRoots(bodies), reached)).toEqual([]);
    // The reviewed list is exact: each entry is reached and names a cost source.
    expect([...reached].sort()).toEqual(Object.keys(REVIEWED_COST).sort());
  });

  it('the scan sees what it follows: views are loaded, the cost views are installed, a reviewed body is pinned by hash', () => {
    expect([...bodies.values()].filter((x) => x.view).length).toBeGreaterThan(5);
    expect(bodies.get('public.stock_movement_values')?.view).toBe(true);
    expect(bodies.get('app.ai_cost_hidden_items')?.code).toMatch(/app\.produced_item_ids\(\)/);
    for (const [fn, [, hash]] of Object.entries(REVIEWED_COST)) expect(sha(bodies.get(fn)?.raw ?? ''), fn).toBe(hash);
  });

  it('cost functions off the model tools today (project cost lines, chantier costs by lot, tender line costs) would be caught if added', () => {
    const model = Object.keys(modelOps());
    for (const fn of COST_FUNCS.filter((f) => f !== 'app.estimate_product_cost')) { // no op calls estimate_product_cost today
      const [name, sql] = opWith(fn);
      expect(model, name).not.toContain(name);
      expect(costLeaks(bodies, { [name]: sql }).join('\n'), name).toContain(`${fn} `);
    }
  });

  it('negative probe (rolled back): a definer function reading a movement value, a view over item_costs, a comment-only wall and a call to a project cost function are caught; a walled reader is not', async () => {
    const probe = new Error('rollback probe');
    let caught: string[] = [];
    let cleanRoot: string[] = [];
    await expect(t.asAdmin(async (q) => {
      await q(`CREATE FUNCTION public.zz_probe_value() RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER AS $$
                 SELECT sum(m.value_centimes) FROM public.stock_movements m
               $$`);
      await q(`CREATE VIEW public.zz_probe_cost_view AS SELECT c.item_id, c.total_value_centimes FROM public.item_costs c`);
      await q(`CREATE FUNCTION public.zz_probe_comment() RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER AS $$
                 -- looks walled: app.ai_cost_hidden_items()
                 SELECT max(c.total_value_centimes) FROM public.item_costs c
               $$`);
      await q(`CREATE FUNCTION public.zz_probe_walled() RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER AS $$
                 SELECT max(c.total_value_centimes) FROM public.item_costs c
                  WHERE NOT EXISTS (SELECT 1 FROM app.ai_cost_hidden_items() x WHERE x = c.item_id)
               $$`);
      await q(`CREATE FUNCTION app.zz_probe_root() RETURNS bigint LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
               BEGIN
                 PERFORM 1 FROM zz_probe_cost_view LIMIT 1;
                 PERFORM app.project_cost_lines(NULL);
                 PERFORM zz_probe_comment();
                 RETURN zz_probe_value();
               END $$`);
      await q(`CREATE FUNCTION app.zz_probe_clean_root() RETURNS bigint LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
               BEGIN RETURN zz_probe_walled(); END $$`);
      const withProbe = await loadViews(q as Query, await load(q as Query));
      caught = costLeaks(withProbe, { 'probe.op': 'SELECT app.zz_probe_root() AS n' });
      cleanRoot = costLeaks(withProbe, { 'probe.clean': 'SELECT app.zz_probe_clean_root() AS n' });
      throw probe;
    })).rejects.toBe(probe);
    expect(caught.map((c) => c.split(' ')[0]).sort()).toEqual([
      'app.project_cost_lines', 'public.zz_probe_comment', 'public.zz_probe_cost_view', 'public.zz_probe_value']);
    expect(caught.join('\n')).toMatch(/public\.zz_probe_value [0-9a-f]{64} \(via probe\.op > app\.zz_probe_root\)/);
    expect(cleanRoot).toEqual([]);
  });

  it('a reviewed body rewritten no longer counts as reviewed (the check pins the hash, not the name)', () => {
    const first = Object.keys(REVIEWED_COST)[0];
    if (!first) return; // empty review list: nothing to rewrite (see the exact-list test above)
    const old = bodies.get(first)!;
    const rewritten: Bodies = new Map(bodies);
    rewritten.set(first, { ...old, raw: `${old.raw}\n-- changed` });
    expect(costLeaks(rewritten, modelRoots(rewritten)).join('\n')).toContain(`${first} `);
  });
});
