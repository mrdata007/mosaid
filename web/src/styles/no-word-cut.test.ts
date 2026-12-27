// No word cut in the middle (Ali 2026-12-18: « Utilisateur / s » in the Bureau « Accès rapide » tiles). A UI label or
// title wraps between words only. This file reads every stylesheet of the app and fails when:
//  - `word-break: break-all` is used outside the few places that show raw URLs / codes (allow list below);
//  - `hyphens: auto` is used anywhere (the browser then cuts words with a hyphen);
//  - a label, caption or tile class gets `overflow-wrap: anywhere` or `word-break: break-all | break-word`
//    (in a row of tiles that lets each tile shrink below its longest word, then the word is cut).
// Kept on purpose (the text is the user's own data: a name, a file name, a code, which can be one long word):
// the allow list below, each with its reason. A new label class must use the default wrapping or break-word.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(process.cwd(), 'src');

function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...cssFiles(p));
    else if (p.endsWith('.css')) out.push(p);
  }
  return out;
}

interface Decl { file: string; line: number; selector: string; decl: string }

/** Every word-wrapping declaration with the selector of the rule it sits in (nested rules: the innermost selector). */
function wrapDecls(): Decl[] {
  const out: Decl[] = [];
  for (const file of cssFiles(src)) {
    const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    const stack: string[] = [];
    let buf = '';
    let line = 1;
    for (const ch of text) {
      if (ch === '\n') line++;
      if (ch === '{') { stack.push(buf.trim()); buf = ''; continue; }
      if (ch === '}') { stack.pop(); buf = ''; continue; }
      if (ch === ';') {
        const decl = buf.trim();
        if (/^(word-break|overflow-wrap|word-wrap|hyphens)\s*:/.test(decl)) {
          out.push({ file: relative(src, file).replace(/\\/g, '/'), line, selector: stack[stack.length - 1] ?? '', decl: decl.replace(/\s+/g, ' ') });
        }
        buf = '';
        continue;
      }
      buf += ch;
    }
  }
  return out;
}

const decls = wrapDecls();
const key = (d: Decl) => `${d.file} ${d.selector}`;

/** word-break: break-all only where a raw URL is shown. */
const BREAK_ALL_OK = new Set(['apps/inbox/inbox.css .o-inbox-links__url']);

/** Label-like selectors that keep overflow-wrap: anywhere, with the reason (user data that can be one long word). */
const LABEL_ANYWHERE_OK = new Map<string, string>([
  ['apps/calculateur/calc.css .o-calc-lc__label', 'the line name typed by the user (phone card, full width)'],
  ['apps/chantiers/chantiers.css .o-cw-cost-label', 'cost line name typed by the user'],
  ['apps/contacts/contacts.css .o-smart__label', 'phone smart buttons, one per grid column; follow-up candidate'],
  ['apps/crm/config.css label', 'pipeline stage names typed by the user'],
  ['apps/parametres/parametres.css .mo-admin__grid .mo-admin__code-label', 'permission codes'],
  ['apps/paie/paie.css .o-pa-step__label', 'payroll: out of scope (not touched)'],
  ['apps/paie/paie.css .o-pa-row__label', 'payroll: out of scope (not touched)'],
  ["views/bureau/bureau.css html[data-customer] [data-bureau=\"list\"] .o-list :is(.o-list__label,td[data-wrap] > :first-child:not(.o-badge),.o-list__expand-cell)", 'list cells: record data'],
]);

/** A class with « label » or « caption » in its name, a <label> element, the Bureau tiles, the Accueil pills, the app tiles
 *  (not attributes such as [data-label], which mark data cells). */
const LABELISH = /(\.[\w-]*(label|caption)[\w-]*|(^|[\s>+~,(])label\b|mo-launch|o-home-pill|o-home__pills|\.o-app\b)/;

describe('no word cut in the middle', () => {
  it('finds the wrapping rules (the parser works)', () => {
    expect(decls.length).toBeGreaterThan(100);
    expect(decls.some((d) => d.selector === '.o-inbox-links__url' && d.decl === 'word-break: break-all')).toBe(true);
  });

  it('word-break: break-all only on raw URLs', () => {
    const bad = decls.filter((d) => /word-break:\s*break-all/.test(d.decl) && !BREAK_ALL_OK.has(key(d)));
    expect(bad.map((d) => `${d.file}:${d.line} ${d.selector}`)).toEqual([]);
  });

  it('no hyphens: auto (it cuts words with a hyphen)', () => {
    const bad = decls.filter((d) => /^hyphens:\s*auto/.test(d.decl));
    expect(bad.map((d) => `${d.file}:${d.line} ${d.selector}`)).toEqual([]);
  });

  it('labels, captions and tiles never get overflow-wrap: anywhere or word-break: break-*', () => {
    const bad = decls.filter((d) =>
      LABELISH.test(d.selector)
      && /(overflow-wrap:\s*anywhere|word-break:\s*break-(all|word))/.test(d.decl)
      && !LABEL_ANYWHERE_OK.has(key(d)));
    expect(bad.map((d) => `${d.file}:${d.line} ${d.selector} { ${d.decl} }`)).toEqual([]);
  });

  it('the Bureau tiles, the app captions and the form labels wrap between words', () => {
    const at = (file: string, selector: string) => decls.filter((d) => d.file === file && d.selector === selector).map((d) => d.decl);
    expect(at('shell/bureau-launcher.css', '.mo-launch a')).toEqual([]);
    expect(at('shell/bureau-launcher.css', 'html[data-customer] .o-home .o-app .o-app__caption')).toEqual(['overflow-wrap: normal']);
    expect(at('views/form/form.css', '.o-field__label')).toEqual(['overflow-wrap: break-word']);
  });
});
