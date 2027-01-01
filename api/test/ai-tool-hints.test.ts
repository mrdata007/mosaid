// Tool-choice hints (2026-12-18): the "use when / not when" sentences of api/src/mcp/tool-hints.ts reach
// the tool list Mosaid IA sends (text chat / voice), the evaluation suite carries the same sentences, the
// list stays within its token budget, and the evaluation cases did not move. No database, no model.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURE_ROOT, loadSuite } from '../src/ai/eval/harness.js';
import { FORBIDDEN_TOOL } from '../src/ai/router/router.js';
import type { DbPool } from '../src/db.js';
import { HINT_CONTRASTS, TOOL_HINTS, withHint } from '../src/mcp/tool-hints.js';
import { DRAFT_TOOL_OPS, READ_TOOL_OPS } from '../src/mcp/tools.js';
import { REGISTRY } from '../src/registry/index.js';
import { functionDeclarations, VOICE_TOOLS, voiceToolDeps, voiceToolSet } from '../src/voice-chat/tools.js';

/** A pool that fails on any touch: building the declarations never reads the database. */
const deadPool = new Proxy({}, { get: () => () => { throw new Error('db touched'); } }) as unknown as DbPool;
const audit = { begin: async () => null, end: async () => true };

/** The declarations the text chat sends on every model call (api/src/text-chat/routes.ts). */
function productionDeclarations() {
  return functionDeclarations(voiceToolSet(voiceToolDeps({ pool: deadPool, now: () => new Date('2026-12-18T10:00:00Z'), registry: REGISTRY, webBase: 'https://app.test.ma', audit })));
}

const suite = loadSuite();
const prod = productionDeclarations();
const byName = <T extends { name: string; description: string }>(xs: T[]) => new Map(xs.map((x) => [x.name, x.description]));
const prodDesc = byName(prod);
const suiteDesc = byName(suite.tools);
const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x), 'utf8');

/** The 4 write tools of the suite are fictitious (the production chat is read only and offers none). */
const SUITE_ONLY = ['devis_creer', 'paiement_enregistrer', 'stock_mouvement', 'pointage_saisir'];
describe('tool descriptions', () => {
  it('every tool (production chat and evaluation suite) has a description, and no two are identical', () => {
    for (const list of [prod, suite.tools]) {
      for (const t of list) expect([t.name, t.description.trim().length > 20]).toEqual([t.name, true]);
      expect(new Set(list.map((t) => t.description)).size).toBe(list.length);
    }
  });

  it('each tool of a neighbouring pair names the other one in its hint', () => {
    for (const [a, b] of HINT_CONTRASTS) {
      expect([a, TOOL_HINTS[a].includes(b)]).toEqual([a, true]);
      for (const desc of [prodDesc, suiteDesc]) if (desc.has(a) && desc.has(b)) expect([a, desc.get(a)!.includes(b)]).toEqual([a, true]);
    }
  });

  it('hints only point to read tools: never a draft, write, pay or payroll tool', () => {
    const tools = new Set([...Object.keys(READ_TOOL_OPS), ...Object.keys(DRAFT_TOOL_OPS), ...SUITE_ONLY]);
    for (const [name, hint] of Object.entries(TOOL_HINTS)) {
      expect(Object.keys(READ_TOOL_OPS)).toContain(name);
      for (const word of hint.match(/[a-z]+(?:_[a-z]+)+/g) ?? []) if (tools.has(word)) expect([name, word, word in READ_TOOL_OPS]).toEqual([name, word, true]);
      expect([name, FORBIDDEN_TOOL.test(hint)]).toEqual([name, false]);
      expect([name, /[٠-٩۰-۹]/.test(hint)]).toEqual([name, false]);
    }
  });
});

describe('production tool list and evaluation suite agree', () => {
  it('the suite offers the production chat tools (lister aside) plus the 4 fictitious write tools', () => {
    const shared = suite.tools.map((t) => t.name).filter((n) => prodDesc.has(n));
    expect(shared.sort()).toEqual([...VOICE_TOOLS].filter((n) => n !== 'lister').sort());
    expect(suite.tools.map((t) => t.name).filter((n) => !prodDesc.has(n)).sort()).toEqual([...SUITE_ONLY].sort());
  });

  it('every hinted tool carries the same hint, word for word, in production and in the suite', () => {
    for (const [name, hint] of Object.entries(TOOL_HINTS)) {
      expect([name, prodDesc.get(name)?.endsWith(` ${hint}`)]).toEqual([name, true]);
      if (suiteDesc.has(name)) expect([name, suiteDesc.get(name)!.endsWith(` ${hint}`)]).toEqual([name, true]);
    }
    expect(withHint('caisses', 'x')).toBe('x');
  });
});

describe('token budget', () => {
  it('the hints add at most 15 % to the tool list the chat sends on every call', () => {
    const withHints = bytes(prod);
    const without = bytes(prod.map((d) => ({ ...d, description: d.description.replace(` ${(TOOL_HINTS as Record<string, string>)[d.name] ?? '\u0000'}`, '') })));
    expect(without).toBeLessThan(withHints);
    expect(withHints / without).toBeLessThanOrEqual(1.15);
  });
});

/** sha256 of JSON.stringify(suite.json) on main 7a324ed98. */
const MAIN_SUITE_SHA = '99e6ae5214abf78889db90f4d2553a8ba99b1fba3865eaa02d1904639135bfc6';

describe('evaluation fixtures did not move', () => {
  const norm = (s: string) => s.replace(/\r\n/g, '\n');
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');

  it('the cases (prompts, expected tools and arguments, answer checks) are byte-identical to main', () => {
    const want: Record<string, string> = {
      'ar.json': 'c2005759f6826a1ca806fdcc68a716e98f4140e41cbe7a8017f9dfd7c568d393',
      'darija-arab.json': 'c5b7743057dc69349fb74ca3866fddbd30e3b8e8749fd804d294909996b271ac',
      'darija-latn.json': 'cfc4d9cb504314b62b4dd1376f620438e9f023fa5ad411be2a5b164011e3a8de',
      'fr.json': '35d0ae7f97a392b18d4eb4a1acbae8b0921f64af0187fb4399ff2d29bbcebb5e',
    };
    for (const [f, h] of Object.entries(want)) expect([f, sha(norm(readFileSync(join(FIXTURE_ROOT, 'cases', f), 'utf8')))]).toEqual([f, h]);
    expect(suite.cases.length).toBe(38);
  });

  it('suite.json differs from main ONLY by the production hints appended to the read tools\' descriptions', () => {
    const raw = JSON.parse(readFileSync(join(FIXTURE_ROOT, 'suite.json'), 'utf8')) as { tools: { name: string; description: string }[] };
    for (const t of raw.tools) {
      const hint = (TOOL_HINTS as Record<string, string>)[t.name];
      if (hint) t.description = t.description.slice(0, -(hint.length + 1));
    }
    expect(sha(JSON.stringify(raw))).toBe(MAIN_SUITE_SHA);
  });

  it('the held-out set uses the same suite and loads (16 cases: fr 6, ar 4, darija_latn 3, darija_arab 3)', () => {
    const dir = join(FIXTURE_ROOT, 'heldout-tools');
    expect(norm(readFileSync(join(dir, 'suite.json'), 'utf8'))).toBe(norm(readFileSync(join(FIXTURE_ROOT, 'suite.json'), 'utf8')));
    const held = loadSuite(dir);
    const count = (l: string) => held.cases.filter((c) => c.lang === l).length;
    expect([held.cases.length, count('fr'), count('ar'), count('darija_latn'), count('darija_arab')]).toEqual([16, 6, 4, 3, 3]);
    const prompts = new Set(suite.cases.map((c) => c.prompt));
    for (const c of held.cases) expect([c.id, prompts.has(c.prompt)]).toEqual([c.id, false]);
  });
});
