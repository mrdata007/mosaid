// The trial strip is the site's indigo announcement bar (owner 2026-12-17, landing/styles.css .announce a): its
// colours read from the token files with their WCAG 2 contrast, and the motion rules read from plan.css (the
// sheen never takes a click, nothing moves under prefers-reduced-motion, the read-only tone keeps its look).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const web = process.cwd();
const css = (p: string) => readFileSync(join(web, p), 'utf8').replace(/\r\n/g, '\n');

function block(source: string, selector: string): Record<string, string> {
  const start = source.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no block ${selector}`);
  const body = source.slice(start, source.indexOf('\n}', start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) out[m[1]!] = m[2]!.replace(/\/\*.*$/, '').trim();
  return out;
}
const tokens = block(css('src/styles/tokens.css'), ':root');
const brandMap = block(css('src/styles/brand-map.css'), ':root');
const customer = css('src/styles/customer.css');
const plain = { ...tokens, ...brandMap };
const light = { ...plain, ...block(customer, 'html[data-customer]') };
const dark = { ...light, ...block(customer, "html[data-customer][data-theme='dark']") };
function value(map: Record<string, string>, name: string, depth = 0): string {
  const v = map[name];
  if (!v || depth > 8) throw new Error(`no value for ${name}`);
  const ref = /^var\((--[a-z0-9-]+)\)$/.exec(v);
  return ref ? value(map, ref[1]!, depth + 1) : v.toLowerCase();
}
const long = (hex: string) => (hex.length === 4 ? `#${hex.slice(1).split('').map((c) => c + c).join('')}` : hex);
const channel = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
function luminance(hex: string): number {
  const h = long(hex).replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(h.slice(i, i + 2), 16) / 255));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const ratio = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe('trial strip = the site announcement bar', () => {
  for (const [theme, map] of [['plain', plain], ['light', light], ['dark', dark]] as const) {
    it(`${theme}: brand indigo with white text, contrast >= 4.5:1 (measured 7.37:1)`, () => {
      const bg = value(map, '--o-color-plan-trial-bg');
      const ink = long(value(map, '--o-color-plan-trial-text'));
      expect(bg).toBe('#3b2bf5');
      expect(ink).toBe('#ffffff');
      expect(ratio(ink, bg)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(ink, bg)).toBeCloseTo(7.37, 1);
    });
  }

  const plan = css('src/shell/plan.css');
  it('the sheen never takes a click and the bar keeps no overflow: hidden (the 44 px tap areas stay tappable)', () => {
    const before = plan.slice(plan.indexOf(".o-plan-strip[data-tone='trial']::before {"));
    expect(before.slice(0, before.indexOf('}'))).toMatch(/pointer-events: none;/);
    expect(before.slice(0, before.indexOf('}'))).toMatch(/animation: o-plan-strip-sweep 4\.5s ease-in-out 1s infinite;/);
    for (const m of plan.matchAll(/(\.o-plan-strip\[data-tone='trial'\][^{]*)\{([^}]*)\}/g)) {
      // the sentence alone is cut on one line at desktop; the bar and its links never are
      if (!m[1]!.includes('> .o-plan-strip__text')) expect(m[2]).not.toMatch(/overflow/);
    }
    expect(plan).toMatch(/animation: o-plan-strip-nudge 1\.6s ease-in-out infinite;/);
    expect(plan).toMatch(/\[dir='rtl'\] \.o-plan-strip__arrow \{\s*animation-name: o-plan-strip-nudge-rtl;/);
  });

  it('nothing moves under prefers-reduced-motion, in either direction', () => {
    const at = plan.indexOf('@media (prefers-reduced-motion: reduce)');
    expect(at).toBeGreaterThan(0);
    const rule = plan.slice(at, plan.indexOf('\n}', at));
    expect(rule).toContain(".o-plan-strip[data-tone='trial']::before");
    // more specific than [dir='rtl'] .o-plan-strip__arrow, so the Arabic arrow stops too
    expect(rule).toContain(".o-plan-strip[data-tone='trial'] .o-plan-strip__arrow");
    expect(rule).toMatch(/animation: none;/);
  });

  for (const [theme, map] of [['plain', plain], ['light', light], ['dark', dark]] as const) {
    it(`${theme}: the paid renewal keeps the former warning colours, not the indigo`, () => {
      const old = theme === 'plain' ? ['#895928', '#ffffff'] : [value(map, '--mo-warn-bg'), value(map, '--mo-warn-ink')];
      expect([value(map, '--o-color-plan-renewal-bg'), long(value(map, '--o-color-plan-renewal-text'))]).toEqual(old);
      expect(value(map, '--o-color-plan-renewal-bg')).not.toBe(value(map, '--o-color-plan-trial-bg'));
      expect(ratio(long(value(map, '--o-color-plan-renewal-text')), value(map, '--o-color-plan-renewal-bg'))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('the renewal tone gets none of the indigo rules: only its two colours, no shape, no sheen, no arrow', () => {
    const rules = [...plan.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.includes("data-tone='renewal'"));
    expect(rules).toHaveLength(1);
    expect(rules[0]![2]!.trim().split(/;\s*/).filter(Boolean)).toEqual([
      'background: var(--o-color-plan-renewal-bg)',
      'color: var(--o-color-plan-renewal-text)',
    ]);
    // every indigo rule is keyed on the trial tone, never on a bare .o-plan-strip
    for (const m of plan.matchAll(/([^{}]+)\{[^}]*(?:plan-trial|o-plan-strip-sweep|border-radius|box-shadow)[^}]*\}/g)) {
      if (m[1]!.includes('o-plan-lock')) continue;
      expect(m[1]).toMatch(/data-tone='trial'|@keyframes/);
    }
  });

  it('the read-only tone keeps its red', () => {
    expect(plan).toMatch(/\.o-plan-strip\[data-tone='read-only'\] \{\s*background: var\(--o-color-plan-read-only-bg\);\s*color: var\(--o-color-plan-read-only-text\);\s*\}/);
  });
});
