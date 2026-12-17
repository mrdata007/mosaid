// BUG-039: on phone landscape (e.g. 844x390), the assistant panel must sit beside the floating button and use full
// viewport height so mascot, greeting, suggestion chips, and composer fit instead of crushing to ~178px.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/assistant/panel.css'), 'utf8').replace(/\r\n/g, '\n');

describe('assistant panel CSS (BUG-039)', () => {
  it('uses full height beside the FAB in phone landscape (width >= 48em and height < 32em) with logical properties', () => {
    const start = css.indexOf('@media (width >= 48em) and (height < 32em)');
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(block).toContain('block-size: calc(100dvh - 24px)');
    expect(block).toContain('max-block-size: calc(100dvh - 24px)');
    expect(block).toContain('inset-inline-end: 84px');
    expect(block).toMatch(/\.mo-asst-panel\[data-side="start"\]\s*\{[^}]*inset-inline-start: 84px/);
    expect(block).not.toMatch(/\b(left|right|top|bottom|margin-left|margin-right|padding-left|padding-right):/);
  });
});
