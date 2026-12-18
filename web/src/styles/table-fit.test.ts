// Visual audit T2 (2026-12-18): the one shared rule for tables wider than their box (styles/table-fit.css) is loaded
// with the app, scrolls inside its box with a cue mirrored in Arabic, turns data-entry rows into labelled cards on a
// phone, and every screen that asks for cards gives each cell its label. The geometry itself is proven in the browser
// (e2e/table-fit.spec.ts).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const web = process.cwd();
const read = (p: string) => readFileSync(join(web, p), 'utf8').replace(/\r\n/g, '\n');
const css = read('src/styles/table-fit.css');

function rule(selector: string): string {
  const start = css.indexOf(`\n\n${selector} {`);
  if (start < 0) throw new Error(`no rule ${selector}`);
  return css.slice(start, css.indexOf('}', start));
}

describe('table-fit.css', () => {
  it('is loaded with the app (CSS only: no JavaScript added to the first load)', () => {
    expect(read('src/main.tsx')).toContain("import './styles/table-fit.css';");
  });

  it('never clips silently: the box scrolls sideways and shows a shade on the hidden side', () => {
    expect(rule('.mo-tfit')).toMatch(/overflow-x: auto;/);
    expect(rule('.mo-tfit')).toMatch(/container-type: scroll-state;/);
    expect(css).toMatch(/@container scroll-state\(scrollable: inline-end\) \{\s*\.mo-tfit::after \{\s*opacity: 1;/);
    expect(css).toMatch(/@container scroll-state\(scrollable: inline-start\) \{\s*\.mo-tfit:not\(\[data-sticky-first\]\)::before \{\s*opacity: 1;/);
    // browsers without scroll-state queries still get shadows
    expect(css).toMatch(/@supports not \(container-type: scroll-state\)/);
  });

  it('mirrors the shades in Arabic and uses logical sides only', () => {
    expect(rule('.mo-tfit:dir(rtl)::before')).toContain('to left');
    expect(rule('.mo-tfit:dir(rtl)::after')).toContain('to right');
    expect(rule('.mo-tfit::before')).toContain('inset-inline-start: 0');
    expect(rule('.mo-tfit::after')).toContain('inset-inline-end: 0');
    expect(css).not.toMatch(/(^|\s)(left|right|margin-left|margin-right|padding-left|padding-right):/m);
  });

  it('turns data-entry rows into labelled cards at 480 px and below', () => {
    expect(css).toMatch(/@media \(width <= 30em\)/);
    expect(css).toContain('.mo-tfit > .mo-tstack > tbody > tr > td[data-label]::before {\n    content: attr(data-label);');
  });

  it('every table that asks for cards labels its cells', () => {
    const walk = (dir: string): string[] =>
      readdirSync(join(web, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === '__tests__' ? [] : walk(join(dir, e.name))) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []));
    const users = walk('src').filter((f) => read(f).includes('mo-tstack'));
    expect(users.length).toBeGreaterThanOrEqual(3);
    // cards use display block/grid: explicit roles keep the table structure for screen readers (Safari drops it)
    for (const f of users) expect({ file: f, labels: read(f).includes('data-label='), roles: /mo-tstack[^>]*role="table"/.test(read(f)) && read(f).includes('role="cell"') }).toEqual({ file: f, labels: true, roles: true });
  });
});
