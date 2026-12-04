import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync, Visitor, type ESTree } from 'vite';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const header = '| area | workflow | steps | roles | test file::test name | status |';

function isTest(node: ESTree.Node): boolean {
  return node.type === 'Identifier' && (node.name === 'it' || node.name === 'test');
}

function isRegistration(callee: ESTree.CallExpression['callee']): boolean {
  if (isTest(callee)) return true;
  const member = callee.type === 'CallExpression' ? callee.callee : callee;
  if (member.type !== 'MemberExpression' || member.computed || member.property.type !== 'Identifier') return false;
  if (!isTest(member.object)) return false;
  return callee.type === 'CallExpression'
    ? ['skipIf', 'runIf'].includes(member.property.name)
    : ['fails', 'fail'].includes(member.property.name);
}

function registeredTitles(file: string, source: string): Set<string> {
  const { program, errors } = parseSync(file, source);
  expect(errors, file).toEqual([]);
  const titles = new Set<string>();
  new Visitor({
    CallExpression({ callee, arguments: args }) {
      if (!isRegistration(callee) || args.length < 2) return;
      const title = args[0];
      if (title?.type === 'Literal' && typeof title.value === 'string') titles.add(title.value);
      if (title?.type === 'TemplateLiteral' && title.expressions.length === 0) titles.add(title.quasis[0]!.value.cooked!);
    },
  }).visit(program);
  return titles;
}

function brokenReferences(markdown: string, readSource: (file: string) => string | undefined): string[] {
  const lines = markdown.split(/\r?\n/);
  const table = lines.findIndex((line) => line.trim() === header);
  const firstRow = table + 2;
  let end = firstRow;
  while (lines[end]?.startsWith('|')) end++;
  if (table < 0 || firstRow === end) return ['Missing workflow table or rows'];

  const errors: string[] = [];
  const references = new Map<string, Set<string>>();
  function add(file: string, title?: string) {
    if (!references.has(file)) references.set(file, new Set());
    if (title !== undefined) references.get(file)!.add(title);
  }

  for (const [i, line] of lines.entries()) {
    if (i >= firstRow && i < end) {
      // A GFM table can contain a literal pipe in a cell when it is escaped.
      const cells = line.trimEnd().slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'));
      if (!line.trimEnd().endsWith('|') || cells.length !== 6) {
        errors.push(`Line ${i + 1}: expected six workflow columns`);
        continue;
      }
      for (const entry of cells[4]!.split(/<br\s*\/?>/i)) {
        const match = /^`([^`]+?)::([^`]+)`$/.exec(entry.trim());
        // R2 gap marker: allowed only on a row that is not green.
        if (entry.trim() === 'NO E2E TEST') {
          if (cells[5] === 'green') errors.push(`Line ${i + 1}: NO E2E TEST row cannot be green`);
        } else if (match) add(match[1]!, match[2]!);
        else errors.push(`Line ${i + 1}: invalid test reference ${entry}`);
      }
    } else {
      // The issue summary and profile list also cite files, sometimes without a title.
      for (const [, span] of line.matchAll(/`([^`]+)`/g)) {
        const ref = /^([\w.-]+\/[^:\s]+\.\w+)(?:::(.+))?$/.exec(span!);
        if (ref) add(ref[1]!, ref[2]);
      }
    }
  }

  for (const [file, titles] of references) {
    const source = readSource(file);
    if (source === undefined) errors.push(`Missing file: ${file}`);
    else if (titles.size) {
      const actual = registeredTitles(file, source);
      for (const title of titles) {
        if (!actual.has(title)) errors.push(`Unknown test: ${file}::${title}`);
      }
    }
  }
  return errors;
}

describe('release workflow catalogue', () => {
  it('resolves every referenced file and complete Vitest or Playwright test title', () => {
    const markdown = readFileSync(resolve(root, 'docs/launch/workflow-catalogue.md'), 'utf8');
    const errors = brokenReferences(markdown, (file) => {
      if (isAbsolute(file) || file.split(/[/\\]/).includes('..')) return;
      const path = resolve(root, file);
      if (statSync(path, { throwIfNoEntry: false })?.isFile()) return readFileSync(path, 'utf8');
    });
    expect(errors).toEqual([]);
  });

  const table = (references: string) => [
    header,
    '| --- | --- | --- | --- | --- | --- |',
    `| stock | count | post | owner | ${references} | green |`,
  ].join('\n');

  it('accepts multiple exact titles, escaped pipes and conditional tests', () => {
    const markdown = table('`api/a.ts::one \\| two`<br>`api/a.ts::known issue`<br>`web/b.ts::renders`');
    const files: Record<string, string> = {
      'api/a.ts': "it.skipIf(!onPg)('one | two', run);\nit.fails('known issue', run);",
      'web/b.ts': 'test(\n  `renders`,\n  run);',
    };
    expect(brokenReferences(markdown, (file) => files[file])).toEqual([]);
  });

  it('rejects missing files, prefixes, comments and Playwright annotations', () => {
    const markdown = 'See `api/gone.ts`.\n' +
      table('`api/a.ts::prefix`<br>`web/b.ts::screen`<br>`web/b.ts::comment`<br>`web/b.ts::annotation`<br>`web/gone.ts::gone`');
    const files: Record<string, string> = {
      'api/a.ts': "it('prefix and suffix', run);",
      'web/b.ts': "test('screen in Arabic', run); // test('comment', run)\ntest.fail(true, 'annotation');",
    };
    expect(brokenReferences(markdown, (file) => files[file])).toEqual([
      'Missing file: api/gone.ts', 'Unknown test: api/a.ts::prefix', 'Unknown test: web/b.ts::screen',
      'Unknown test: web/b.ts::comment', 'Unknown test: web/b.ts::annotation', 'Missing file: web/gone.ts',
    ]);
  });

  it('accepts a NO E2E TEST marker only on a row that is not green', () => {
    const row = (status: string) => table('NO E2E TEST<br>`api/a.ts::one`').replace('| green |', `| ${status} |`);
    const files: Record<string, string> = { 'api/a.ts': "it('one', run);" };
    expect(brokenReferences(row('no e2e test'), (file) => files[file])).toEqual([]);
    expect(brokenReferences(row('green'), (file) => files[file])).toEqual(['Line 3: NO E2E TEST row cannot be green']);
  });

  it('rejects a missing test title or a pipe that splits a workflow column', () => {
    expect(brokenReferences(table('`api/a.ts`'), () => '')).toEqual(['Line 3: invalid test reference `api/a.ts`']);
    expect(brokenReferences(table('`api/a.ts::one | two`'), () => '')).toEqual(['Line 3: expected six workflow columns']);
  });
});
