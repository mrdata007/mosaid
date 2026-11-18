// Proves the two custom lint rules really fail a planted mistake and pass once it is removed
// (plan risk 8: the linter is not typescript-eslint, so its rules are checked here).
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';

const web = process.cwd();
const fixture = (name: string) => join(web, 'lint-fixtures', name);

function oxlint(file: string) {
  const r = spawnSync(process.execPath, [join(web, 'node_modules/oxlint/bin/oxlint'), '-c', join(web, '.oxlintrc.json'), '--deny-warnings', file], {
    encoding: 'utf8',
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

async function cssLint(file: string) {
  const r = await stylelint.lint({ files: [file], configFile: join(web, '.stylelintrc.json') });
  return r.errored;
}

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return tsxFiles(p);
    return p.endsWith('.tsx') && !p.includes('__tests__') && !p.endsWith('.test.tsx') ? [p] : [];
  });
}

describe('lint rules', () => {
  it('fails on a literal string in JSX, passes without it', () => {
    const bad = oxlint(fixture('literal-bad.tsx'));
    expect(bad.code).not.toBe(0);
    expect(bad.out).toContain('jsx-no-literals');
    expect(oxlint(fixture('literal-good.tsx')).code).toBe(0);
  });

  it('fails on importing zod directly', () => {
    const bad = oxlint(fixture('zod-bad.ts'));
    expect(bad.code).not.toBe(0);
    expect(bad.out).toContain('no-restricted-imports');
  });

  it('fails on margin-left, passes on margin-inline-start', async () => {
    expect(await cssLint(fixture('physical-bad.css'))).toBe(true);
    expect(await cssLint(fixture('logical-good.css'))).toBe(false);
  });

  it('views/ and shell/ CSS: a raw px or a colour value fails, tokens pass', async () => {
    const lint = async (code: string, file: string) =>
      (await stylelint.lint({ code, codeFilename: join(web, file), configFile: join(web, '.stylelintrc.json') })).errored;
    expect(await lint('.a { padding: 4px; }', 'src/views/list/x.css')).toBe(true);
    expect(await lint('.a { color: #fff; }', 'src/shell/x.css')).toBe(true);
    expect(await lint('.a { color: rgb(0 0 0); }', 'src/views/x.css')).toBe(true);
    expect(await lint('.a { padding: var(--o-list-cell-pad-block); color: var(--o-color-text); }', 'src/views/list/x.css')).toBe(false);
    // outside views/ and shell/ the size rule does not apply (auth card, tokens)
    expect(await lint('.a { padding: 4px; }', 'src/auth/x.css')).toBe(false);
  });

  // oxlint's rule cannot check only some attributes without flagging className / id too,
  // so user-facing attributes are checked here: their value must come from t(), never a literal.
  it('no literal text in aria-label / title / placeholder / alt in src/', () => {
    const literalAttr = /\s(aria-label|title|placeholder|alt)=["']/;
    const offenders = tsxFiles(join(web, 'src')).filter((f) => literalAttr.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
