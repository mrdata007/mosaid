// Issue #183 (1135): no RH Drive row or metadata reaches any AI model. A scan over the installed database (real
// migrations, PGlite) that fails when a future change opens a new path:
//   1. every public drive_* table app_user can read has row security, and each of its read policies either applies
//      the AI wall (app._payroll_ai_channel(): app.ai_channel = '1' or a connector device) or goes only through the
//      Drive visibility rule (app.drive_doc_visible / app.drive_level, RH = 'none' on an AI channel, or the
//      documents policy itself) with no permission branch around it; else it is reviewed below (reason + hash);
//   2. every SECURITY DEFINER function (it reads past row security) that a model-facing op reaches (MCP, voice and
//      text chat tools; walked through every function call, any schema) and that reads a Drive table is reviewed
//      below with the reason it shows no RH row to an AI channel, pinned to the sha256 of the reviewed body;
//   3. the model-facing ops that read a Drive table themselves (under row security) are the pinned list.
// A negative probe (rolled back) proves a new definer reader and a new open policy are caught.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { MCP_INTERNAL_OPS, TOOL_OPS } from '../src/mcp/tools.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { VOICE_TOOLS } from '../src/voice-chat/tools.js';
import { READ_TOOL_OPS } from '../src/mcp/tools-read.js';

/** Reviewed SECURITY DEFINER Drive readers reachable from a model-facing op: reason + sha256 of the body (prosrc). */
const REVIEWED_FUNCTIONS: Record<string, [reason: string, sha256: string]> = {
  'app.drive_level': ["the wall itself (0950): 'none' for the RH tree (and an unresolved ancestry) on an AI channel, owner included",
    '85a27805bc6f6b6b927343c0d8b2c73cbbe647555bbf76b16540a98c915ffd58'],
  'app.drive_can_read': ['1264: an AI channel also refuses live and retained employee identity references; the 4-argument visibility gate still checks folder, type and generic record links',
    'ca0aa309a7c47d7a4032738d3637222ca2d4e15e399ddc021a3e413c2742e7e8'],
  // #268: reached once the model routes (api/src/ai/routes.ts) are roots.
  'app.drive_open_file': ['1264: a file version yields Drive metadata and a key only if its document passes app.drive_can_read',
    '058b0c37eee95eb651f054078a2ba6aaecf38c595b6792977cd961fddcabee95'],
  'app.ai_tender_read_begin_once': ['0141: every asked document must pass app.drive_can_read (and sit in the tender read folder) before any name is returned',
    '2f774f82bc644c409cd7be2395e5a77db1886a55d7b24c85d65d8f7d442269ac'],
  'app.tender_requirement_states': ['0068: the linked document name / expiry only when app.drive_can_read passes',
    '45a55cde3bb9a0afd566fbc5744dde43084aceb723cbda0fd79ec3b47ba7711b'],
  'app._chatter_require_before_crm': ['drive_document records: an existence check by id, then app.drive_can_read; raises or passes, returns no Drive field',
    '1e4a7210a9d31f4c49db2722c06aab39f881474de22ce535697526abb6ef14da'],
  // 1310: Mosaid IA filing proposals (proposer_classement_document).
  'app.ai_draft_filing_propose': ['1310: the document must pass app.drive_doc_visible (RH none on an AI channel) and app._ai_filing_walled, the target folder app.drive_level and the RH / identity checks, else not_found; link types refused as app._drive_check_link; returns only the new proposal id',
    'ca3f5d56becbe73b96f0f1e00e8cac518ba37340006eb35aca9255ce6c05cf67'],
  'app._ai_filing_walled': ['1310: answers true / false only (RH tree, identity folder / type / reference, HR-routed inbox document); returns no Drive field',
    '0ea634c43c888520b48ecf116197a4bb2c4d7eb220c13daee9df3ef55f97451a'],
  'app._drive_doc_is_rh_or_identity': ['1254: answers true / false only (RH root, identity type, HR record link); fails closed; returns no Drive field',
    '1158d6617e53fb8b085c526ecca8cc58cb6d12a9b5a4cb9403ee1fcb8b7f594f'],
  'app._ai_draft_visible': ['1310: a filing proposal is visible only if its document passes app.drive_doc_visible and NOT app._ai_filing_walled (a transfer only if neither store is hidden from the caller); 1440: a calculator proposal (calc_lines / calc_prices) is never visible here (false before any read); returns a boolean',
    'd9cd81014d25fdf67f91b3bb93417a77081e398f7cef98c21c2209284e4c53e2'],
  'app._ai_draft_json': ['1310: names the document / folders / tags of a proposal (the target folder only when app.drive_level lets the viewer open it); called only by app.ai_draft_get and app.ai_drafts_list after app._ai_draft_visible passed (the document is visible and outside the HR wall)',
    'af4371ae697f0809fcbd62e6e53c317fa7ff28c1706e043e1f984451b773d203'],
};

/** Reviewed read policies on Drive tables that neither apply the AI wall nor go only through the Drive rule. */
const REVIEWED_POLICIES: Record<string, [reason: string, sha256: string]> = {
  'drive_purge_queue.drive_purge_queue_none': ['always false: no session reads the purge queue',
    '3863992c87884d6c6fe6a1ffc08e7a28e43fd0c29fce2dcbb6405b11650a5580'],
};

/**
 * Model-facing ops whose own SQL reads a Drive table, under row security (drive_documents_select -> drive_doc_visible):
 * the documents tools, and the document counts of projects.get / tenders.get.
 */
const DRIVE_OPS = ['drive_documents.get', 'drive_documents.list', 'projects.get', 'tenders.get'];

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
/** A Drive table named in code: built from the installed public drive_* relations (a new one is covered too). */
let READS_DRIVE = /$^/;
const driveTablesRe = (tables: string[]) => new RegExp(`\\b(?:${tables.join('|')})\\b(?!\\s*\\()`, 'i');
const WALL = /\bapp\._payroll_ai_channel\s*\(/;
const DRIVE_RULE = /\bapp\.drive_doc_visible\s*\(|\bapp\.drive_level\s*\(|\bFROM\s+(?:public\.)?drive_documents\b/i;
const CALL = /(?<![\w.])(?:([a-z_][a-z0-9_]*)\s*\.\s*)?([a-z_][a-z0-9_]*)\s*\(/gi;

type Bodies = Map<string, { raw: string; code: string; definer: boolean }>;
type Query = <T>(sql: string, args?: unknown[]) => Promise<T[]>;
type Policy = { name: string; qual: string };

const lf = (s: string) => s.replace(/\r\n/g, '\n');
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

async function load(q: Query): Promise<Bodies> {
  const rows = await q<{ name: string; body: string; definer: boolean }>(
    `SELECT n.nspname || '.' || p.proname AS name, string_agg(p.prosrc, E'\\n' ORDER BY p.oid::regprocedure::text) AS body,
            bool_or(p.prosecdef) AS definer
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_language l ON l.oid = p.prolang
      WHERE n.nspname = ANY ($1::text[]) AND l.lanname IN ('sql', 'plpgsql')
      GROUP BY 1`, [SCHEMAS]);
  return new Map(rows.map((r) => [r.name.toLowerCase(), { raw: lf(r.body), code: stripComments(lf(r.body)), definer: r.definer }]));
}

/** Read policies (SELECT or ALL) on every public drive_* table, and the drive_* tables app_user reads without RLS. */
async function policies(q: Query): Promise<{ list: Policy[]; open: string[]; tables: string[] }> {
  const tables = (await q<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm') AND c.relname LIKE 'drive\\_%' ORDER BY 1`)).map((r) => r.name);
  const list = await q<Policy>(
    `SELECT c.relname || '.' || p.polname AS name, coalesce(pg_get_expr(p.polqual, p.polrelid), '') AS qual
       FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname LIKE 'drive\\_%' AND p.polcmd IN ('r', '*') ORDER BY 1`);
  const open = (await q<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm') AND c.relname LIKE 'drive\\_%'
        AND has_table_privilege('app_user', c.oid, 'SELECT') AND NOT (c.relkind IN ('r', 'p') AND c.relrowsecurity)
      ORDER BY 1`)).map((r) => r.name);
  return { list, open, tables };
}

const unwalledPolicies = (list: Policy[]): string[] => list
  .filter(({ name, qual }) => !WALL.test(qual) && !(DRIVE_RULE.test(qual) && !/has_permission/.test(qual))
    && REVIEWED_POLICIES[name]?.[1] !== sha(qual))
  .map(({ name, qual }) => `${name} ${sha(qual)}: ${qual}`);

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

/** Every reachable SECURITY DEFINER function whose code names a Drive table, with the path that reaches it. */
function definerDriveReaders(b: Bodies, roots: Record<string, string>): Map<string, string> {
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
  for (const [fn, via] of seen) {
    const f = b.get(fn);
    if (f?.definer && READS_DRIVE.test(f.code)) readers.set(fn, via);
  }
  return readers;
}

const unreviewed = (b: Bodies, readers: Map<string, string>): string[] => [...readers]
  .filter(([fn]) => REVIEWED_FUNCTIONS[fn]?.[1] !== sha(b.get(fn)!.raw))
  .map(([fn, via]) => `${fn} ${sha(b.get(fn)!.raw)} (via ${via})`).sort();

const modelRoots = (): Record<string, string> => {
  const roots: Record<string, string> = {};
  for (const name of new Set([...Object.values(TOOL_OPS).flat(), ...MCP_INTERNAL_OPS, ...MODEL_ROUTE_OPS])) {
    const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name);
    expect(e, name).toBeDefined();
    roots[name] = e!.sql;
  }
  for (const fn of bodies.keys()) if (MODEL_SCHEMAS.some((x) => fn.startsWith(x))) roots[fn] = `${fn}()`;
  return roots;
};

let t: TestDb;
let bodies: Bodies;
let pol: { list: Policy[]; open: string[]; tables: string[] };

beforeAll(async () => {
  t = await createTestDb();
  [bodies, pol] = await t.asAdmin(async (q) => [await load(q as Query), await policies(q as Query)] as const);
  READS_DRIVE = driveTablesRe(pol.tables);
}, 240_000);
afterAll(async () => { await t?.db.close(); });

it('the voice and text chat tools are model-facing roots of this scan (their ops are in TOOL_OPS)', () => {
  const roots = Object.keys(modelRoots());
  for (const tool of VOICE_TOOLS) for (const op of READ_TOOL_OPS[tool]) expect(roots, op).toContain(op);
  for (const op of MODEL_ROUTE_OPS) expect(roots, op).toContain(op);
  for (const x of MODEL_SCHEMAS) expect(roots.some((r) => r.startsWith(x)), x).toBe(true);
  expect(bodies.get('app.drive_level')!.code).toMatch(/v_ai AND \(NOT FOUND OR v_root_key = 'rh'\)/);
  expect(bodies.get('app.drive_doc_visible')!.code).toMatch(/p_linked_type IN \('employee', 'attendance_sheet'\) AND app\._payroll_ai_channel\(\)/);
  // 1137 (#268): a CIN copy is hidden from AI in any folder; the documents policy and app.drive_can_read pass the type.
  expect(bodies.get('app.drive_doc_visible')!.code).toMatch(/lower\(p_doc_type\) IN \('cin', 'cni', 'carte_sejour', 'passeport'\) AND app\._payroll_ai_channel\(\)/);
  expect(bodies.get('app.drive_can_read')!.code).toMatch(/app\.drive_doc_visible\(d\.folder_id, d\.linked_type, d\.linked_id, d\.doc_type\)/);
  expect(bodies.get('app.drive_can_read')!.code).toMatch(/app\._payroll_ai_channel\(\) AND app\._drive_identity_reference\(d\.company_id, d\.id, true\)/);
  expect(bodies.get('app.worker_check_photo')!.code).toMatch(/IF app\._payroll_ai_channel\(\) THEN\s+RAISE EXCEPTION 'not_found'/);
});

it('every Drive table app_user reads has row security; every read policy applies the AI wall or only the Drive rule', () => {
  expect(pol.open).toEqual([]);
  expect(pol.list.map((p) => p.name)).toEqual(expect.arrayContaining([
    'drive_documents.drive_documents_select', 'drive_folders.drive_folders_select', 'drive_events.drive_events_select']));
  expect(unwalledPolicies(pol.list)).toEqual([]);
  const docs = pol.list.find((p) => p.name === 'drive_documents.drive_documents_select')!;
  expect(docs.qual).toMatch(/drive_doc_visible\(folder_id, linked_type, linked_id, doc_type\)/);
  expect(docs.qual).toMatch(/THEN app\.drive_can_read\(id\)/);
});

it('every SECURITY DEFINER Drive reader a model-facing op reaches is reviewed (reason + body hash)', () => {
  const readers = definerDriveReaders(bodies, modelRoots());
  expect(unreviewed(bodies, readers)).toEqual([]);
  for (const fn of Object.keys(REVIEWED_FUNCTIONS)) expect(readers.has(fn), fn).toBe(true);
});

it('the model-facing ops that read a Drive table themselves are the pinned list', () => {
  const direct = Object.entries(modelRoots()).filter(([, sql]) => READS_DRIVE.test(stripComments(sql))).map(([n]) => n).sort();
  expect(direct).toEqual(DRIVE_OPS);
});

it('negative probe (rolled back): a new definer Drive reader and an open policy are caught', async () => {
  const probe = new Error('rollback probe');
  let caught: string[] = [];
  let open: string[] = [];
  await expect(t.asAdmin(async (q) => {
    await q(`CREATE FUNCTION public.zz_probe_drive_names() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $$
               -- looks walled: app._payroll_ai_channel()
               SELECT string_agg(f.name, ',') FROM public.drive_folders f
             $$`);
    await q(`CREATE FUNCTION app.zz_probe_root() RETURNS text LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
             BEGIN
               RETURN zz_probe_drive_names();
             END $$`);
    await q(`CREATE POLICY zz_probe_open ON public.drive_folders FOR SELECT TO app_user
               USING (company_id = app.current_company_id() AND (app.drive_level(id) <> 'none' OR app.has_permission('drive.view')))`);
    const withProbe = await load(q as Query);
    caught = unreviewed(withProbe, definerDriveReaders(withProbe, { 'probe.op': 'SELECT app.zz_probe_root() AS n' }));
    open = unwalledPolicies((await policies(q as Query)).list).map((s) => s.split(' ')[0]!);
    throw probe;
  })).rejects.toBe(probe);
  expect(caught).toEqual([expect.stringMatching(/^public\.zz_probe_drive_names [0-9a-f]{64} \(via probe\.op > app\.zz_probe_root\)$/)]);
  expect(open).toEqual(['drive_folders.zz_probe_open']);
});
