import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { parseSync, Visitor, type ESTree } from 'vite';
import { expect, it } from 'vitest';

const src = new URL('../src/', import.meta.url);
const sdk = /^(?:openai|@openai\/agents(?:-core|-openai|-realtime)?|@anthropic-ai\/(?:sdk|bedrock-sdk|vertex-sdk)|@google\/(?:genai|generative-ai)|@google-cloud\/(?:vertexai|aiplatform)|@azure\/openai|@ai-sdk\/(?:openai|anthropic|google(?:-vertex)?))(?:\/|$)/;
const endpoint = /^(?:https?|wss):\/\/(?:api\.(?:anthropic\.com|openai\.com|elevenlabs\.io)|generativelanguage\.googleapis\.com|(?:[\w-]+-)?aiplatform\.googleapis\.com|[\w-]+\.openai\.azure\.com)(?:[/:]|$)/i;
const localClient = /(?:^|\/)(?:ai\/(?:client|anthropic|gemini|openai)|voice(?:-chat)?\/(?:client|live|bridge|provider)|text-chat\/client|(?:inbox|notice-reader|finance)\/(?:client|model-reader|reader|store|worker))$/;
// These imports are just data. Every new export of a client module requires the channel by default.
const dataOnly = new Set(['PRICED_MODELS', 'ModelRequest', 'ModelUsage', 'FinanceAgentMode', 'FunctionDeclaration']);
const modelClientName = /(?:Model|Anthropic|Gemini|OpenAI|TextChat|Live)Client$|^(?:ModelDocReader|SpeechProvider|runFinanceWorker|runNoticeReader|runInboxOnce)$/;
const modelRoute = /^\/(?!\.well-known\/|admin\/v1\/ai\/usage(?:\/|$))(?:[^/?#]+\/)*(?:ai|assistant|chat|llm|models?|text-chat|voice(?:-chat)?|mcp|inbox-reader|notice-reader|finance-agent)(?:[/?#]|$)/i;
const registrar = /^register(?:Ai|Model|Assistant|Chat|Voice(?:Chat)?|TextChat|Mcp|InboxReader|NoticeReader|FinanceAgent).*Routes?$/;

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
  return { model, marked };
}

it('discovers model clients and routes anywhere under api/src and requires a real AI channel at each boundary', () => {
  const modelFiles: string[] = [];
  const missing: string[] = [];
  for (const entry of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    const file = entry.replaceAll('\\', '/');
    if (!/\.[cm]?[jt]sx?$/.test(file) || /\.d\.[cm]?ts$/.test(file)) continue;
    const code = readFileSync(new URL(file, src), 'utf8');
    const { model, marked } = inspect(file, code);
    if (model) {
      modelFiles.push(file);
      if (!marked) missing.push(file);
    }
    if (model || marked) {
      expect(code, file).not.toMatch(/\b(?:payroll|payslips|pay_runs|salary_advances)\.|\b(?:public\.(?:pay_runs|payslips|salary_advances)|app\._?payroll_)\w*/);
    }
  }
  expect(modelFiles).toEqual(expect.arrayContaining([
    'inbox/model-reader.ts', 'notice-reader/worker.ts', 'voice-chat/live.ts',
  ]));
  expect(missing.sort(), 'Model entry points missing aiChannel or inAiTransaction').toEqual([]);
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
  ]) expect(inspect(file, unused + code), code).toEqual({ model: true, marked: false });
  const route = "app.get('/v1/ai/new', read); ";
  expect(inspect(file, route + "import { runOp } from '../../executor.js'; runOp({ aiChannel: false }, op);").marked).toBe(false);
  expect(inspect(file, route + "import { inAiTransaction as tx } from '../../executor.js'; tx(pool, read);").marked).toBe(true);
  expect(inspect(file, route + "import { aiChannel as wrap } from '../../ai/channel.js'; app.post('/v1/ai/new', wrap(read));").marked).toBe(true);
});
