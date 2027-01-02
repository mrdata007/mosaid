import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { parseSync, Visitor, type ESTree } from 'vite';
import { expect, it } from 'vitest';

const src = new URL('../src/', import.meta.url);
const sdk = /^(?:openai|@openai\/agents(?:-core|-openai|-realtime)?|@anthropic-ai\/(?:sdk|bedrock-sdk|vertex-sdk)|@google\/(?:genai|generative-ai)|@google-cloud\/(?:vertexai|aiplatform)|@azure\/openai|@ai-sdk\/(?:openai|anthropic|google(?:-vertex)?))(?:\/|$)/;
const endpoint = /^(?:https?|wss):\/\/(?:api\.(?:anthropic\.com|openai\.com|elevenlabs\.io)|generativelanguage\.googleapis\.com|(?:[\w-]+-)?aiplatform\.googleapis\.com|[\w-]+\.openai\.azure\.com|bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com)(?:[/:]|$)/i;
const localClient = /(?:^|\/)(?:ai\/(?:client|anthropic|gemini|openai)|ai\/router\/(?:index|router|adapters\/[\w-]+)|ai\/eval\/harness|voice(?:-chat)?\/(?:client|live|bridge|provider)|text-chat\/client|(?:inbox|notice-reader|finance)\/(?:client|model-reader|reader|store|worker))$/;
// These imports are just data. Every new export of a client module requires the channel by default.
const dataOnly = new Set(['PRICED_MODELS', 'ModelRequest', 'ModelUsage', 'FinanceAgentMode', 'FunctionDeclaration', 'RouteTable', 'Price']);
const modelClientName = /(?:Model|Anthropic|Gemini|OpenAI|TextChat|Live)Client$|^(?:ModelDocReader|SpeechProvider|runFinanceWorker|runNoticeReader|runInboxOnce|createRouter|realAdaptersFromEnv|ModelRouter|ChatAdapter|runEval)$/;
const modelRoute = /^\/(?!\.well-known\/|admin\/v1\/ai\/usage(?:\/|$))(?:[^/?#]+\/)*(?:ai|assistant|chat|llm|models?|text-chat|voice(?:-chat)?|mcp|inbox-reader|notice-reader|finance-agent)(?:[/?#]|$)/i;
const registrar = /^register(?:Ai|Model|Assistant|Chat|Voice(?:Chat)?|TextChat|Mcp|InboxReader|NoticeReader|FinanceAgent).*Routes?$/;

/** Executor and channel entry points, also recognised as a member call (deps.runOp, ex.inTransaction). */
const BOUNDARY = new Set(['runOp', 'runBatch', 'inTransaction', 'verifyOpAccess', 'inAiTransaction', 'aiChannel']);

function name(node?: ESTree.Node | null): string | undefined {
  if (node?.type === 'Identifier') return node.name;
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral') return node.quasis.map(q => q.value.cooked ?? '').join('param');
}

function inspect(file: string, code: string) {
  const { program, errors } = parseSync(file, code);
  expect(errors, file).toEqual([]);
  const bindings = new Map<string, ESTree.Expression>();
  const executors = new Map<string, string>();
  let model = /(?:^|\/)(?:(?:inbox|notice-reader|finance)\/(?:worker|store)|mcp\/run)\.[cm]?[jt]s$/.test(file);
  let marked = false;
  const modulePath = (specifier: string) => posix.normalize(posix.join(posix.dirname(file), specifier)).replace(/\.[cm]?[jt]s$/, '');
  const modelImport = (specifier: string, symbols?: string[]) => {
    const path = modulePath(specifier);
    if (sdk.test(specifier) || symbols?.some(s => modelClientName.test(s)) ||
      (localClient.test(path) && (!symbols?.length || symbols.some(s => !dataOnly.has(s))))) model = true;
  };
  // Resolve aliases and named route/dependency constants before inspecting their uses.
  new Visitor({
    ImportDeclaration(node) {
      const specifier = node.source.value;
      const symbols: string[] = [];
      for (const s of node.specifiers) {
        if (s.type !== 'ImportSpecifier') { symbols.push('*'); continue; }
        const imported = name(s.imported)!;
        symbols.push(imported);
        if (['executor', 'ai/channel'].includes(modulePath(specifier))) executors.set(s.local.name, imported);
      }
      modelImport(specifier, symbols);
    },
    VariableDeclarator({ id, init }) {
      if (id.type === 'Identifier' && init) bindings.set(id.name, init);
      if (id.type === 'Identifier' && registrar.test(id.name)) model = true;
    },
    FunctionDeclaration({ id }) { if (id && registrar.test(id.name)) model = true; },
  }).visit(program);
  function resolve(node?: ESTree.Node): ESTree.Node | undefined {
    return node?.type === 'Identifier' ? bindings.get(node.name) ?? node : node;
  }
  function property(node: ESTree.Node | undefined, key: string) {
    if (node?.type !== 'ObjectExpression') return;
    for (const p of node.properties) if (p.type === 'Property' && name(p.key) === key) return p.value;
  }
  new Visitor({
    ImportExpression({ source }) { modelImport(name(resolve(source)) ?? ''); },
    ExportAllDeclaration({ source }) { modelImport(source.value); },
    ExportNamedDeclaration({ source, specifiers }) {
      if (source) modelImport(source.value, specifiers.map(s => name(s.local)!));
    },
    Literal({ value }) { if (typeof value === 'string' && endpoint.test(value)) model = true; },
    TemplateElement({ value }) { if (endpoint.test(value.raw)) model = true; },
    CallExpression({ callee, arguments: args }) {
      if (callee.type === 'Identifier') {
        if (callee.name === 'require') modelImport(name(resolve(args[0])) ?? '');
        const fn = executors.get(callee.name);
        if (fn === 'aiChannel' || fn === 'inAiTransaction') marked = true;
        if (fn === 'runOp' || fn === 'runBatch' || fn === 'inTransaction' || fn === 'verifyOpAccess') {
          const marker = property(resolve(args[fn === 'inTransaction' ? 2 : 0]), 'aiChannel');
          if (marker?.type === 'Literal' && marker.value === true) marked = true;
        }
      }
      if (callee.type !== 'MemberExpression') return;
      const method = name(callee.property);
      if (!method || !['get', 'post', 'put', 'patch', 'delete', 'all', 'route', 'register'].includes(method)) return;
      const route = method === 'route' ? property(resolve(args[0]), 'url')
        : method === 'register' ? property(resolve(args[1]), 'prefix') : args[0];
      if (route && modelRoute.test(name(resolve(route)) ?? '')) model = true;
    },
  }).visit(program);

  // Per call site (C2, lead follow-up on #203): one marked call no longer covers the whole file.
  // Every database entry point of a model file must carry the marker itself (aiChannel: true in its
  // options, inAiTransaction, or lexically inside an aiChannel(...) wrapper), and every fetch / WebSocket
  // whose URL is not a literal must be listed in DYNAMIC_URLS (an unlisted vendor or a neutral route name).
  const unmarked: string[] = [];
  const dynamicUrls: string[] = [];
  const snippet = (node: { start: number; end: number }) => code.slice(node.start, node.end).replace(/\s+/g, ' ');
  const literalUrl = (node?: ESTree.Node): boolean => {
    const r = resolve(node);
    return (r?.type === 'Literal' && typeof r.value === 'string') || (r?.type === 'TemplateLiteral' && r.expressions.length === 0);
  };
  // The enclosing route ("POST /v1/op/:name") or registrar names a site in the reviewed list.
  const walk = (node: unknown, wrapped: boolean, where: string): void => {
    if (Array.isArray(node)) {
      for (const n of node) walk(n, wrapped, where);
      return;
    }
    if (!node || typeof node !== 'object' || typeof (node as { type?: unknown }).type !== 'string') return;
    const n = node as ESTree.Node;
    let inside = wrapped;
    let at = where;
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression') {
      const method = name(n.callee.property);
      const path = name(resolve(n.arguments[0] as ESTree.Node | undefined));
      if (method && ['get', 'post', 'put', 'patch', 'delete', 'all'].includes(method) && path?.startsWith('/')) at = `${method.toUpperCase()} ${path}`;
    }
    if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && /^register\w*Routes?$/.test(n.callee.name)) at = n.callee.name;
    if (n.type === 'CallExpression' || n.type === 'NewExpression') {
      // A member callee (deps.runOp, ex.inTransaction, globalThis.fetch) is judged by its property name: the
      // scan cannot see where the object came from, so it treats it as the real entry point (fail closed).
      const member = n.callee.type === 'MemberExpression' && !n.callee.computed ? name(n.callee.property) : undefined;
      const callee = n.callee.type === 'Identifier' ? n.callee.name : member;
      const fn = n.callee.type === 'Identifier' ? executors.get(n.callee.name) : member && BOUNDARY.has(member) ? member : undefined;
      if (fn === 'aiChannel' || fn === 'inAiTransaction') inside = true;
      if (!wrapped && (fn === 'runOp' || fn === 'runBatch' || fn === 'inTransaction' || fn === 'verifyOpAccess')) {
        const marker = property(resolve(n.arguments[fn === 'inTransaction' ? 2 : 0] as ESTree.Node | undefined), 'aiChannel');
        if (!(marker?.type === 'Literal' && marker.value === true)) unmarked.push(`${file}: ${fn} in ${at}`);
      }
      if ((callee === 'fetch' || callee === 'WebSocket') && !literalUrl(n.arguments[0] as ESTree.Node | undefined)) {
        dynamicUrls.push(`${file}: ${snippet(n)}`);
      }
    }
    for (const [key, value] of Object.entries(n)) if (key !== 'type') walk(value, inside, at);
  };
  walk(program, false, 'module');
  return { model, marked, unmarked, dynamicUrls };
}

/**
 * Reviewed human routes in a file that also hosts model routes (server.ts registers both). They stay
 * unmarked on purpose: marking them would put every human request behind the AI wall. A new unmarked
 * database entry point in any model file fails the test until it is reviewed here.
 */
const HUMAN_SITES = [
  'server.ts: inTransaction in GET /healthz',
  'server.ts: verifyOpAccess in POST /v1/op/:name',
  'server.ts: runOp in POST /v1/op/:name',
  'server.ts: inTransaction in registerMailUnsubscribeRoute',
];

/**
 * Payroll op namespaces, payroll tables and their functions (C2: pay terms, facts, rubrics, RIB). C7 (0976): the
 * payslip tables (payslip_mentions), the payslip PDF route and its renderer. W4-4: occasional payees, payments and
 * their ledger events (the /v1/payroll/ routes are already named). C8 (1000-1003, 1035+): advances, pay run
 * payments, transfer batches, settlement ledger events, and the advance receipt PDF renderer. C11 (1110-1111):
 * the salary declaration's tables (payroll_dts_declarants, employee_pay_identities, payroll_ir_remittances),
 * its helpers and the XML writer.
 */
const PAY_NAMES = /\b(?:payroll|payslips|pay_runs|salary_advances)\.|\b(?:public\.(?:pay_runs|payslips|payslip_\w+|salary_advances|salary_advance_recoveries|pay_run_payments|payroll_transfer_batch\w*|ledger_payroll_settlement_events)|app\.(?:_?payroll_|salary_advances?_)|employee_pay_|pay_rubrics|employee_rib_|payroll_settings|payslip_mentions|pay_run_payments|payroll_transfer_batch|salary_advance_recoveries|ledger_payroll_settlement_events|renderPayslip|renderAdvanceReceiptPdf|(?:ledger_)?occasional_pay(?:ee|ment)|cnss_preetabli|pay_declarations|payroll_(?:dts|ir|opening)_|app\._dts_|dtsXml)\w*|\/v1\/payroll\//;

/** Each computed model URL needs a review of how its destination is restricted. */
const DYNAMIC_URLS = [
  'ai/gemini.ts: fetch(url, { ...init, redirect: \'error\' })',
  // Model router (reviewed 2026-12-03): google.ts = fixed GOOGLE_GENERATE_BASE + a GEMINI_MODEL_RE model name;
  // bedrock.ts = https://bedrock-runtime.<AWS_REGION_RE region>.amazonaws.com + a fixed path (model id
  // checked by BEDROCK_MODEL_RE and URI-encoded). No environment variable can change either host.
  'ai/router/adapters/bedrock.ts: fetch(url, { ...init, redirect: \'error\' })',
  'ai/router/adapters/google.ts: fetch(url, { ...init, redirect: \'error\' })',
  // Ali's decision, 2026-12-16. Only named AI_ENDPOINTS approved per workflow by the router.
  // The adapter rechecks the base URL (HTTPS in production) and refuses all redirects.
  'ai/router/adapters/openai-compat.ts: fetch(url, { ...init, redirect: \'error\' })',
  'text-chat/client.ts: fetch(url, init)',
  'voice-chat/live.ts: new WebSocket(url, { headers } as unknown as string[])',
];

it('discovers model clients and routes anywhere under api/src and requires a real AI channel at each boundary', () => {
  const modelFiles: string[] = [];
  const missing: string[] = [];
  const unmarkedSites: string[] = [];
  const dynamic: string[] = [];
  for (const entry of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    const file = entry.replaceAll('\\', '/');
    if (!/\.[cm]?[jt]sx?$/.test(file) || /\.d\.[cm]?ts$/.test(file)) continue;
    const code = readFileSync(new URL(file, src), 'utf8');
    const { model, marked, unmarked, dynamicUrls } = inspect(file, code);
    if (model) {
      modelFiles.push(file);
      if (!marked) missing.push(file);
      unmarkedSites.push(...unmarked);
      dynamic.push(...dynamicUrls);
    }
    if (model || marked) {
      expect(code, file).not.toMatch(PAY_NAMES);
    }
  }
  expect(modelFiles).toEqual(expect.arrayContaining([
    'inbox/model-reader.ts', 'notice-reader/worker.ts', 'voice-chat/live.ts',
  ]));
  expect(missing.sort(), 'Model entry points missing aiChannel or inAiTransaction').toEqual([]);
  expect(unmarkedSites.sort(), 'Database entry points in model files without their own AI marker').toEqual([...HUMAN_SITES].sort());
  expect(dynamic.sort(), 'fetch / WebSocket with a computed URL in a model file: review it and list it').toEqual([...DYNAMIC_URLS].sort());
});

it('checks each call site: a marked call no longer covers an unmarked one, and a computed URL needs a reviewed entry', () => {
  const file = 'features/new/assistant.ts';
  const head = "import { runOp, inTransaction, inAiTransaction } from '../../executor.js'; import { aiChannel } from '../../ai/channel.js';\n" +
    "app.post('/v1/assistant/turn', handle);\n";
  const one = inspect(file, head + 'runOp({ pool, aiChannel: true }, entry, token, input);\nrunOp({ pool }, other, token, input);');
  expect(one).toMatchObject({ model: true, marked: true });
  expect(one.unmarked).toEqual([`${file}: runOp in module`]);
  expect(inspect(file, head + 'const exec = { pool, aiChannel: true }; runOp(exec, e, t, i); inTransaction(pool, read, { aiChannel: true });').unmarked).toEqual([]);
  expect(inspect(file, head + 'const run = aiChannel(async () => { await runOp({ pool }, e, t, i); await inTransaction(pool, read); });').unmarked).toEqual([]);
  expect(inspect(file, head + 'inAiTransaction(pool, read); inTransaction(pool, write);').unmarked).toEqual([`${file}: inTransaction in module`]);
  expect(inspect(file, head + "api.post('/v1/report', async () => runOp({ pool }, e, t, i));").unmarked).toEqual([`${file}: runOp in POST /v1/report`]);
  // Member callees count too: an injected executor is still a database entry point.
  expect(inspect(file, head + 'deps.runOp({ pool }, e, t, i); ex.inTransaction(pool, read); deps.runOp({ pool, aiChannel: true }, e, t, i);').unmarked)
    .toEqual([`${file}: runOp in module`, `${file}: inTransaction in module`]);
  expect(inspect(file, head + 'deps.inAiTransaction(pool, read); const go = deps.aiChannel(async () => ex.runBatch({ pool }, t, b, i, run));').unmarked).toEqual([]);
  expect(inspect(file, head + "inAiTransaction(pool, read); globalThis.fetch(vendorUrl, init);").dynamicUrls).toEqual([`${file}: globalThis.fetch(vendorUrl, init)`]);
  expect(inspect(file, head + "inAiTransaction(pool, read); fetch(vendor + '/v1'); fetch('https://example.org/x'); const u = 'wss://x.test'; new WebSocket(u);").dynamicUrls)
    .toEqual([`${file}: fetch(vendor + '/v1')`]);
});

it('bans every payroll name in model-facing files, including the C2 tables and functions', () => {
  for (const text of ['payroll.employee_profile', 'app.employee_pay_profile($1)', 'public.employee_pay_facts', 'app.pay_rubrics_list()',
    'app.employee_rib_set_once', 'app.payroll_rib_key', 'payroll_settings', 'pay_runs.open', 'app._payroll_wall()']) {
    expect(text).toMatch(PAY_NAMES);
  }
  // W4-4: occasional outside workers (ops, functions, tables, the ledger-side events).
  for (const text of ['payroll.occasional_get', 'app.payroll_occasional_confirm_once($1, $2)', 'public.occasional_payee_name_tokens',
    'public.occasional_payees', 'FROM occasional_payments', 'public.ledger_occasional_payment_events']) {
    expect(text).toMatch(PAY_NAMES);
  }
  // 1120: CNSS e-BDS (ops, functions, tables, routes).
  for (const text of ['payroll.cnss_month', 'app.payroll_cnss_month($1, $2)', 'public.cnss_preetablis', 'FROM cnss_preetabli_lines',
    'public.pay_declarations', '/v1/payroll/cnss/bds']) {
    expect(text).toMatch(PAY_NAMES);
  }
  // C11 (1110-1111): the salary declaration (ops, tables, functions, the file route and its writer).
  for (const text of ['payroll.dts_year', 'payroll.ir_remittance_add', 'public.payroll_dts_declarants', 'FROM payroll_ir_remittances',
    'public.employee_pay_identities', 'app.payroll_dts_year($1)', 'app._dts_ir_due(2026)', "'/v1/payroll/dts/file'", 'dtsXml(y)']) {
    expect(text).toMatch(PAY_NAMES);
  }
  // 1177-1179: the opening year to date (ops, table, functions).
  for (const text of ['payroll.opening_ytd_list', 'public.payroll_opening_ytd', 'FROM payroll_opening_ytd',
    'app.payroll_opening_ytd_set_once($1, $2, $3, $4::jsonb)', 'app._payroll_opening_ytd(c, e, 2026)']) {
    expect(text).toMatch(PAY_NAMES);
  }
  for (const text of ['payments.list', 'app.record_customer_payment_once', 'employees.pay_basis', 'pay_basis']) expect(text).not.toMatch(PAY_NAMES);
});

it('C7: the payslip op, table, function, PDF route and renderer are payroll names; the payslip PDF files are no model file', () => {
  for (const text of ['payroll.payslip_print', 'app.payroll_payslip_print($1, $2)', 'public.payslip_mentions', 'FROM payslip_mentions',
    "'/v1/payroll/payslips/:id/pdf'", 'renderPayslip(doc)']) {
    expect(text).toMatch(PAY_NAMES);
  }
  for (const file of ['pdf/payslip-route.ts', 'pdf/payslip.ts', 'pdf/routes.ts']) {
    expect(inspect(file, readFileSync(new URL(file, src), 'utf8')), file).toMatchObject({ model: false, marked: false });
  }
});

it('C8: the transfer/payment/advance ops, tables, functions, routes and receipt renderer are payroll names and not model files', () => {
  for (const text of [
    'payroll.payment_sources', 'payroll.advances_list', 'payroll.advance_get', 'payroll.advance_give',
    'payroll.run_payments_list', 'payroll.run_pay', 'payroll.run_payment_cancel', 'payroll.transfer_batches_list',
    'payroll._transfer_data', 'payroll._transfer_batch_record',
    'public.pay_run_payments', 'public.payroll_transfer_batches', 'public.salary_advances',
    'public.salary_advance_recoveries', 'public.ledger_payroll_settlement_events',
    'FROM pay_run_payments', 'FROM payroll_transfer_batches', 'FROM salary_advance_recoveries',
    'FROM ledger_payroll_settlement_events',
    'app.salary_advance_give_once($1)', 'app.salary_advances_list($1)', 'app.salary_advance_get($1)',
    'app.payroll_run_payment_cancel_once($1, $2, $3)', 'app.payroll_run_pay_once($1)', 'app.payroll_run_payments_list($1)', 'app.payroll_payment_sources()',
    'app._payroll_run_transfer_data($1, $2)', 'app._payroll_transfer_batch_record($1)', 'app.payroll_transfer_batches_list($1)',
    "'/v1/payroll/runs/:id/transfer-file'", "'/v1/payroll/advances/:id/pdf'", 'renderAdvanceReceiptPdf(a)',
    // 1171 (P1-12): the void of an exported transfer file
    'payroll.transfer_batch_void', 'public.payroll_transfer_batch_voids', 'FROM payroll_transfer_batch_voids',
    'app.payroll_transfer_batch_void_once($1, $2, $3)',
  ]) {
    expect(text).toMatch(PAY_NAMES);
  }
  for (const file of ['payroll/routes.ts', 'payroll/bank-file.ts', 'pdf/advance-receipt.ts']) {
    expect(inspect(file, readFileSync(new URL(file, src), 'utf8')), file).toMatchObject({ model: false, marked: false });
  }
});

it('rejects new unmarked SDKs, adapters and HTTP routes even when a comment or unused option claims a channel', () => {
  const file = 'features/new/report.ts';
  const unused = "import { inAiTransaction } from '../../executor.js'; const options = { aiChannel: true }; // inAiTransaction(pool, read)\n";
  for (const code of [
    "import Anthropic from '@anthropic-ai/sdk';", "const sdk = await import('@google/genai');",
    "const sdk = require('openai/resources');", "import type { ModelClient as Reader } from '../../ai/client.js';",
    "import * as voice from '../../voice-chat/live.js';", "import { runFinanceWorker as work } from '../../finance/worker.js';",
    "import { newModelClient as make } from './new-adapter.js';", "const moduleName = '@google/generative-ai'; await import(moduleName);",
    "export function registerAssistantRoutes(app) { app.post(importedPath, handle); }",
    "const path = '/v1/reports/assistant'; api.route({method:'POST', url:path, handler});",
    "api.post('/v1/chat/turn', handle);", "fetch('https://api.openai.com/v1/responses');",
    "import { createRouter } from '../../ai/router/index.js';", "fetch('https://bedrock-runtime.eu-west-3.amazonaws.com/model/x/converse');",
  ]) expect(inspect(file, unused + code), code).toMatchObject({ model: true, marked: false });
  const route = "app.get('/v1/ai/new', read); ";
  expect(inspect(file, route + "import { runOp } from '../../executor.js'; runOp({ aiChannel: false }, op);").marked).toBe(false);
  expect(inspect(file, route + "import { inAiTransaction as tx } from '../../executor.js'; tx(pool, read);").marked).toBe(true);
  expect(inspect(file, route + "import { aiChannel as wrap } from '../../ai/channel.js'; app.post('/v1/ai/new', wrap(read));").marked).toBe(true);
});
