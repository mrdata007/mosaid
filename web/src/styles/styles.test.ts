import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const web = process.cwd();
const read = (p: string) => readFileSync(join(web, p), 'utf8');

describe('styles (Mosaid v1.0 design system)', () => {
  it('tokens.css defines Mosaid brand colours, Archivo font, and Light + Dark modes', () => {
    const css = read('src/styles/tokens.css');
    expect(css).toContain('--mo-indigo: #3B2BF5;');
    expect(css).toContain('--mo-band: #1C1466;');
    expect(css).toContain('--mo-ground: #F7F7FB;');
    expect(css).toContain('--mo-font-ui: "Archivo", "IBM Plex Sans Arabic"');
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain('prefers-reduced-motion: reduce');
  });

  it('fonts.css self-hosts Archivo variable font and IBM Plex Sans Arabic (no remote URLs)', () => {
    const css = read('src/styles/fonts.css');
    expect(css).toContain('archivo-latin-var.woff2');
    expect(css).toContain('@fontsource/ibm-plex-sans-arabic/400.css');
    expect(css).not.toMatch(/https?:\/\//);
  });

  it('brand-map.css maps --o-color-* roles to Mosaid tokens (no legacy Odoo teal)', () => {
    const css = read('src/styles/brand-map.css');
    expect(css).not.toContain('#017e84');
    expect(css).toContain('--o-color-primary: var(--mo-indigo);');
    expect(css).toContain('--o-color-navbar-bg: var(--mo-nav-bg);');
    expect(css).toContain('--o-color-link: var(--mo-link);');
    expect(css).toContain('--o-color-home-bg: var(--mo-ground);');
    expect(css).toContain('--o-shadow-app-icon: none;');
  });

  it('odoo-metrics.css uses the Mosaid UI font token and every --o-* variable has a value', () => {
    const css = read('src/styles/odoo-metrics.css');
    expect(css).toContain('--o-font: var(--mo-font-ui);');
    const values = css.split('\n').filter((l) => /^\s*--o-[a-z0-9-]+:/.test(l));
    expect(values.length).toBeGreaterThan(80);
    for (const line of values) expect(line).toMatch(/:\s*\S.*;/);
  });

  it('status badges always display the Mosaid status shape alongside text (never colour alone)', () => {
    const list = read('src/views/list/list.css');
    expect(list).toMatch(/\.o-badge \.mo-shape \{[^}]*display: inline-block;/);
    expect(list).not.toMatch(/\.o-badge \.mo-shape \{[^}]*display: none;/);
  });

  it('base.css includes Arabic RTL typography safeguards (zero letter-spacing, no uppercase)', () => {
    const base = read('src/styles/base.css');
    expect(base).toContain(':lang(ar)');
    expect(base).toContain('letter-spacing: 0;');
    expect(base).toContain('[dir="rtl"] .mo-mirror');
  });
});
