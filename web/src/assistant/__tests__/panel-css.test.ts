// BUG-039: on phone landscape (e.g. 844x390), the assistant panel must sit beside the floating button and use full
// viewport height so mascot, greeting, suggestion chips, and composer fit instead of crushing to ~178px.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/assistant/panel.css'), 'utf8').replace(/\r\n/g, '\n');

describe('assistant panel CSS (BUG-039)', () => {
  it('compacts credits, empty state, and suggestion chips on short screens (height < 47.5em) with logical properties', () => {
    const start = css.indexOf('@media (height < 47.5em)');
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf('@media (width >= 48em) and (height < 47.5em)'));
    expect(block).toMatch(/\.mo-asst-panel\s+\.mo-asst-credits\s*\{[^}]*padding-block:\s*var\(--mo-s-2\)/);
    expect(block).toMatch(/\.mo-asst-panel\s+\.mo-asst-credits\s+\.mo-credits\s*\{[^}]*gap:\s*var\(--mo-s-1\)/);
    expect(block).toMatch(/\.mo-asst-empty\s*\{[^}]*gap:\s*var\(--mo-s-1\)/);
    expect(block).toMatch(/\.mo-asst-suggestions\s*\{[^}]*gap:\s*var\(--mo-s-2\)/);
    expect(block).not.toMatch(/\b(left|right|top|bottom|margin-left|margin-right|padding-left|padding-right):/);
  });

  it('docks beside the FAB on landscape & short zoomed screens (width >= 48em and height < 35em) with logical properties', () => {
    const start = css.indexOf('@media (width >= 48em) and (height < 35em)');
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf('/* Credit warning active'));
    expect(block).toContain('--asst-target: calc(var(--mo-s-8) + var(--mo-s-2))');
    expect(block).toContain('block-size: min(396px, calc(100dvh - 24px))');
    expect(block).toContain('max-block-size: calc(100dvh - 24px)');
    expect(block).toContain('inset-inline-end: 84px');
    expect(block).toMatch(/\.mo-asst-panel\[data-side="start"\]\s*\{[^}]*inset-inline-start: 84px/);
    expect(block).toMatch(/\.mo-asst-thread\s*\{[^}]*padding-block:\s*var\(--mo-s-1\)/);
    expect(block).toMatch(/\.mo-asst-empty\s+\.mo-mascot\s*\{[^}]*display:\s*none/);
    expect(block).toMatch(/\.mo-asst-panel\s+\.mo-asst-credits\s*\{[^}]*max-block-size:\s*35%/);
    expect(block).toMatch(/\.mo-asst-panel\s+\.mo-asst-credits\s+\.mo-credits\s*\{[^}]*font-size:\s*var\(--mo-text-xs\)/);
    expect(block).toMatch(/\.mo-asst-panel\s+\.mo-asst-credits\s+\.mo-credits__warning\s+:is\(button,\s*a\)\s*\{[^}]*min-block-size:\s*var\(--asst-target\)/);
    expect(block).not.toMatch(/\b(left|right|top|bottom|margin-left|margin-right|padding-left|padding-right):/);
  });

  it('clears the design rail on the start side across all desktop heights (width >= 64em) (REG-001 / REG-004)', () => {
    const start = css.indexOf('@media (width >= 64em) {');
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf('/* Credit warning active'));
    expect(css).not.toContain('@media (width >= 64em) and (height < 35em)');
    expect(block).toContain(
      'inset-inline-start: calc(var(--design-gap) + var(--design-rail) + var(--mo-s-4))',
    );
    expect(block).not.toContain('(var(--design-rail) + var(--asst-button-size)) / 2');
    expect(block).not.toMatch(/\b(left|right|top|bottom|margin-left|margin-right|padding-left|padding-right):/);
  });

  it('compacts credits and empty state whenever credit warning_80 is active across viewports (REG-003)', () => {
    const start = css.indexOf('/* Credit warning active');
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(block).toMatch(/\.mo-asst-panel:has\(\.mo-credits__warning\)\s+\.mo-asst-credits\s*\{[^}]*padding-block:\s*var\(--mo-s-2\)[^}]*padding-inline:\s*var\(--mo-s-3\)/);
    expect(block).toMatch(/\.mo-asst-panel:has\(\.mo-credits__warning\)\s+\.mo-credits\s*\{[^}]*font-size:\s*var\(--mo-text-xs\)[^}]*line-height:\s*var\(--mo-leading-tight\)/);
    expect(block).toMatch(/\.mo-asst-panel:has\(\.mo-credits__warning\)\s+\.mo-credits__warning\s+:is\(button,\s*a\)\s*\{[^}]*min-block-size:\s*var\(--asst-target\)/);
    expect(block).toMatch(/\.mo-asst-panel:has\(\.mo-credits__warning\)\s+\.mo-asst-empty\s+\.mo-mascot,\s*\.mo-asst-panel:has\(\.mo-credits__warning\)\s+\.mo-asst-empty__hint\s*\{[^}]*display:\s*none/);
    expect(block).toMatch(/@media \(height < 47\.5em\)[\s\S]*?\.mo-asst-head[\s\S]*?\.mo-asst-dock[\s\S]*?\.mo-asst-composer/);
    expect(block).toMatch(/@media \(width >= 48em\) and \(height >= 35em\) and \(height < 47\.5em\)[\s\S]*?inline-size:\s*min\(480px,\s*calc\(100vw - 32px\)\)/);
    expect(block).not.toMatch(/\b(left|right|top|bottom|margin-left|margin-right|padding-left|padding-right):/);
  });
});
