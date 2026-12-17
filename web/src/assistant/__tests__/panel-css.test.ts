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
    const block = css.slice(start, css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(block).toContain('block-size: min(396px, calc(100dvh - 24px))');
    expect(block).toContain('max-block-size: calc(100dvh - 24px)');
    expect(block).toContain('inset-inline-end: 84px');
    expect(block).toMatch(/\.mo-asst-panel\[data-side="start"\]\s*\{[^}]*inset-inline-start: 84px/);
    expect(block).toMatch(/\.mo-asst-thread\s*\{[^}]*padding-block:\s*var\(--mo-s-1\)/);
    expect(block).toMatch(/\.mo-asst-empty\s+\.mo-mascot\s*\{[^}]*display:\s*none/);
    expect(block).toMatch(/@media \(width >= 64em\) and \(height < 35em\)/);
    expect(block).toContain(
      'inset-inline-start: calc(var(--design-gap) + (var(--design-rail) + var(--asst-button-size)) / 2 + var(--mo-s-4))',
    );
    expect(block).not.toMatch(/\b(left|right|top|bottom|margin-left|margin-right|padding-left|padding-right):/);
  });
});
