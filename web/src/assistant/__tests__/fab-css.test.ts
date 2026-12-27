// G5 (UI review 2026-11-30) & UX-04: the floating "m" button never hides content: while it is mounted every
// scrollable screen (.o-content, .o-home, .o-offers) ends with room for it (desktop and phone, safe area included);
// on phone (< 48em) the FAB hides on sticky-action screens and external modal dialogs (while keeping dialogs inside
// .mo-asst-root such as NoticeDialog visible); dark mode gets a soft ring.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// a Windows checkout has CRLF: compare on LF
const css = readFileSync(join(process.cwd(), 'src/assistant/fab.css'), 'utf8').replace(/\r\n/g, '\n');

describe('assistant button CSS', () => {
  it('reserves room under the last row: button offset + 56 px + air, desktop and phone', () => {
    expect(css).toContain('--asst-button-size: calc(var(--mo-s-10) + var(--mo-s-3))');
    expect(css).toContain('inset-block-end: calc(var(--mo-s-6) + env(safe-area-inset-bottom, 0rem))');
    expect(css).toMatch(/\.o-webclient:has\(\.mo-asst-root\) :is\(\.o-content, \.o-home, \.o-offers\) \{\s*padding-block-end: calc\(var\(--mo-s-11\) \+ var\(--mo-s-7\) \+ env\(safe-area-inset-bottom, 0rem\)\);/);
    const phone = css.slice(css.indexOf('@media (width < 48em)'));
    expect(phone).toContain('--asst-phone-clearance: calc(var(--mo-s-11) + var(--mo-s-6) + env(safe-area-inset-bottom, 0rem))');
    expect(phone).toMatch(/\.mo-asst-root \{\s*position: relative;\s*inset: auto;\s*flex: 0 0 var\(--asst-phone-clearance\);/);
    expect(phone).toContain('padding-block-start: var(--mo-s-4)');
    expect(phone).toContain('align-self: flex-end');
    expect(phone).toContain('align-self: flex-start');
  });

  it('hides FAB on sticky-action screens and external dialogs across all viewports (desktop 1280x631 + phone)', () => {
    const base = css.slice(0, css.indexOf('@media (width < 48em)'));
    expect(base).toContain('.o-pt-bar');
    expect(base).toContain('.o-sticky-action');
    expect(base).toContain('.o-calc-actions--wizard');
    expect(base).toContain('.o-verif__bulk');
    expect(base).toMatch(/body:has\(\.o-dialog\) \.mo-asst-root:not\(:has\(\.o-dialog\)\)\s*\{\s*display: none;/);
  });

  it('UX-04 phone: hides FAB on sticky-action screens and external dialogs without self-hiding NoticeDialog inside .mo-asst-root', () => {
    const phone = css.slice(css.indexOf('@media (width < 48em)'));
    expect(phone).toContain('.o-pt-bar');
    expect(phone).toContain('.o-sticky-action');
    expect(phone).toContain('.o-form-view[data-sticky-action] .o-statusbar__buttons > .o-btn--primary');
    expect(phone).toContain('.o-calc-actions--wizard');
    expect(phone).toContain('.o-verif__bulk');
    expect(phone).toMatch(/body:has\(\.o-dialog\) \.mo-asst-root:not\(:has\(\.o-dialog\)\)\s*\{\s*display: none;/);
  });

  it('A-07 phone: one launcher, the header one; the floating button leaves no empty band', () => {
    expect(css).toMatch(/@media \(width < 48em\) \{\s*\.o-webclient:has\(\.o-assistant-shortcut\) \{\s*--asst-phone-clearance: env\(safe-area-inset-bottom, 0rem\);[^@]*\.mo-asst-fab \{ display: none; \}/);
  });

  it('desktop with a top bar: the floating button is not shown, and hides with dialogs like the rest', () => {
    expect(css).toMatch(/\.mo-asst-docked > \.mo-asst-fab \{\s*display: none;/);
    expect(css).toContain('body:has(.o-dialog) .mo-asst-docked:not(:has(.o-dialog))');
  });

  it('dark mode: a soft accent ring, not the light lavender one', () => {
    expect(css).toMatch(/html\[data-theme="dark"\] \.mo-asst-fab \{\s*border-color: rgb\(164 157 251 \/ 28%\);/);
  });

  it('logical properties only (RTL puts it bottom-left)', () => {
    expect(css).not.toMatch(/\b(left|right|margin-left|margin-right|padding-left|padding-right|bottom|top):/);
  });
});
