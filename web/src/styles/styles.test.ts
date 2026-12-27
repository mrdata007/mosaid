import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const web = process.cwd();
const read = (p: string) => readFileSync(join(web, p));

describe('styles', () => {
  it('tokens.css is byte-identical to design/tokens.css', () => {
    expect(read('src/styles/tokens.css').equals(read('../design/tokens.css'))).toBe(true);
  });

  it('metrics are measured: provisional only on the verdict F1-F3, V4 polish, V6, V8 and plan 4b values (read from JPEGs or not captured, cataloguer to measure); every variable has a value', () => {
    const css = read('src/styles/odoo-metrics.css').toString('utf8');
    const provisional = css
      .split(/\r?\n/)
      .filter((l) => /provisional/i.test(l))
      .map((l) => /^\s*(--o-[a-z0-9-]+):/.exec(l)?.[1] ?? l.trim());
    expect(provisional.sort()).toEqual(
      [
        '--o-activity-note-h',
        '--o-activity-row-gap',
        '--o-cal-chip-gap',
        '--o-cal-chip-h',
        '--o-cal-day-gap',
        '--o-chatter-composer-max-h',
        '--o-chatter-composer-tools-h',
        '--o-chatter-composer-tools-inset',
        '--o-chatter-composer-tools-pad',
        '--o-dialog-close-pull',
        // verdict V4 polish (W12-W14 list), read from the JPEGs
        '--o-activity-plus',
        '--o-cal-mini-dot-gap',
        '--o-cal-mini-dot-h',
        '--o-cal-mini-dot-w',
        '--o-chatter-count-raise',
        '--o-chatter-follower-pad-block',
        '--o-dialog-close-icon',
        '--o-dialog-close-stroke',
        // V6 Produits: product card and sheet, read from V-10-produits-kanban.jpg / V-11-produit-form.jpg
        '--o-kanban-product-h',
        '--o-kanban-product-image',
        '--o-kanban-product-gap',
        '--o-kanban-star-w',
        '--o-list-blank-row-h',
        '--o-kanban-star-h',
        '--o-product-star-w',
        '--o-product-star-gap',
        '--o-product-star-icon',
        '--o-product-checks-gap',
        '--o-product-check-next',
        '--o-product-check-label-gap',
        '--o-tab-fields-pad',
        // V5-fix: the italic help under Politique de facturation, read from V-11-produit-form.jpg
        '--o-field-note-gap',
        '--o-smart-more-w',
        '--o-smart-menu-w',
        // V9: the e-mail composer preview, read from V-03-dialog-envoyer-par-email.jpg (no metrics file)
        '--o-email-label-w',
        '--o-email-row-gap',
        '--o-email-body-pad-inline',
        '--o-email-par-gap',
        '--o-email-file-w',
        '--o-email-file-pad',
        '--o-email-file-gap',
        '--o-email-file-icon',
        '--o-email-pad-top',
        '--o-email-body-pad-top',
        '--o-email-body-min',
        '--o-email-file-top',
        // plan 4b Brief W: the "Verrouillé" pill (lock states never captured), V-20 values read from the JPEG,
        // the plan strip (Mosaid-only, no reference)
        '--o-lock-badge-font',
        '--o-lock-badge-pad-block',
        '--o-lock-badge-pad-inline',
        '--o-lock-badge-gap',
        '--o-settings-tab-gap',
        '--o-settings-tab-icon',
        '--o-settings-row-gap',
        '--o-settings-boxes-pad-block-end',
        '--o-settings-help',
        '--o-settings-help-gap',
        '--o-settings-help-font',
        '--o-plan-strip-pad-block',
        '--o-plan-strip-pad-inline',
        '--o-plan-strip-gap',
        // V5 À facturer: the Créer les factures dialog, the C-11 ribbon, the V-09 illustration (read from the JPEGs)
        '--o-invoice-choice-label-w',
        '--o-invoice-choice-row-gap',
        '--o-invoice-choice-pad-top',
        '--o-invoice-choice-pad-bottom',
        '--o-ribbon-box',
        '--o-ribbon-pad-block',
        '--o-ribbon-shift',
        '--o-help-art',
      ].sort(),
    );
    const values = css.split('\n').filter((l) => /^\s*--o-[a-z0-9-]+:/.test(l));
    expect(values.length).toBeGreaterThan(80);
    for (const line of values) expect(line).toMatch(/:\s*\S.*;/);
  });

  it('office screens use the measured system font stack (Segoe UI on Windows), no font of the reference', () => {
    const css = read('src/styles/odoo-metrics.css').toString('utf8');
    const font = /--o-font:\s*([^;]+);/.exec(css)?.[1] ?? '';
    expect(font).toMatch(/^-apple-system, BlinkMacSystemFont, "Segoe UI"/);
    expect(font.toLowerCase()).not.toContain('unicode support');
  });

  it('brand map = the measured colours with one swap: only the indigo family and the focus ring come from Mosaid', () => {
    const css = read('src/styles/brand-map.css').toString('utf8');
    const roles = Object.fromEntries(
      css
        .split(/\r?\n/)
        .map((l) => /^\s*(--o-[a-z0-9-]+):\s*([^;]+);/.exec(l))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => [m[1], m[2]!.trim()]),
    );
    const mosaid = [...css.matchAll(/var\((--mo-[a-z0-9-]+)\)/g)].map((m) => m[1]);
    expect(new Set(mosaid)).toEqual(new Set(['--mo-indigo', '--mo-indigo-hover', '--mo-indigo-100', '--mo-focus']));
    // W-D4b §1 "stays as measured"
    expect(roles['--o-color-navbar-bg']).toBe('#ffffff');
    expect(roles['--o-color-page']).toBe('#f9fafb');
    expect(roles['--o-color-border']).toBe('#d8dadd');
    expect(roles['--o-color-secondary-bg']).toBe('#e7e9ed');
    expect(roles['--o-color-text']).toBe('#374151');
    expect(roles['--o-color-text-strong']).toBe('#111827');
    expect(roles['--o-color-muted']).toBe('#5f636f');
    expect(roles['--o-color-link']).toBe('#017e84');
    expect(roles['--o-color-action-bg']).toBe('#e6f2f3');
    expect(roles['--o-color-row-selected-bg']).toBe('#d1ecf1');
    expect(roles['--o-color-badge-text']).toBe('#ffffff');
    expect(roles['--o-color-badge-success']).toBe('#28a745');
    expect(roles['--o-color-badge-info']).toBe('#17a2b8');
    expect(roles['--o-color-badge-neutral']).toBe('#d8dadd');
    expect(roles['--o-color-home-bg']).toBe('#e7e9ed');
    expect(roles['--o-color-home-tile']).toBe('#ffffff');
    // the one swap
    expect(roles['--o-color-primary']).toBe('var(--mo-indigo)');
    expect(roles['--o-color-primary-hover']).toBe('var(--mo-indigo-hover)');
    expect(roles['--o-color-primary-light']).toBe('var(--mo-indigo-100)');
  });

  it('copied screens never read a Mosaid-only colour (--mo-nav-*, the --mo-*-bg status pairs, the draft pill)', () => {
    // read = var(--mo-...) in CSS or a TSX style; comments may name them
    const forbidden = /var\(\s*--mo-(nav-|(ok|warn|danger|info|draft|neutral)(-[a-z]+)?\)|e-[0-9]|focus-on-dark)/;
    const roots = ['src/views', 'src/shell', 'src/apps'];
    const files = [
      'src/styles/brand-map.css',
      'src/styles/base.css',
      ...roots.flatMap((r) => (readdirSync(join(web, r), { recursive: true }) as string[]).map((f) => join(r, f))),
    ].filter((f) => /\.(css|tsx?)$/.test(f) && !/__tests__/.test(f));
    expect(files.length).toBeGreaterThan(20);
    const hits = files.flatMap((f) =>
      read(f)
        .toString('utf8')
        .split(/\r?\n/)
        .map((line, i) => (forbidden.test(line) ? `${f}:${i + 1}: ${line.trim()}` : null))
        .filter((x): x is string => x !== null),
    );
    expect(hits).toEqual([]);
  });

  it('every CSS variable read without a fallback is defined somewhere (an unknown one silently drops the declaration)', () => {
    const files = (readdirSync(join(web, 'src'), { recursive: true }) as string[])
      .filter((f) => /\.(css|tsx?)$/.test(f) && !/__tests__|\.test\./.test(f))
      .map((f) => join('src', f));
    const text = files.map((f) => read(f).toString('utf8'));
    // a definition: « --x: » in CSS or a style object, ['--x' as string]: in TSX, setProperty('--x')
    const defined = new Set(text.flatMap((s) => [...s.matchAll(/(--[\w-]+)['"]?(?:\s+as\s+string)?\]?\s*:|setProperty\(\s*['"](--[\w-]+)/g)].map((m) => m[1] ?? m[2])));
    const missing = files.flatMap((f, i) =>
      [...text[i]!.matchAll(/var\(\s*(--[\w-]*\w)\s*\)/g)].filter((m) => !defined.has(m[1])).map((m) => `${f}: ${m[1]}`),
    );
    expect(missing).toEqual([]);
  });

  it('the Mosaid layer is one switch, off unless VITE_MO_LAYER=1, and badges hide the shape without it', () => {
    const list = read('src/views/list/list.css').toString('utf8');
    expect(list).toMatch(/\.o-badge \.mo-shape \{[^}]*display: none;/);
    expect(list).toMatch(/\[data-mo-layer\] \.o-badge \.mo-shape \{[^}]*display: inline;/);
  });

  it('A1-A4: phone layout guards (Accueil grid/wrap, VAT stacked table, 1-col form + borders, stacked button gap)', () => {
    const accueil = read('src/apps/accueil/accueil.css').toString('utf8');
    expect(accueil).toContain('minmax(min(100%, 260px), 1fr)');
    expect(accueil).toMatch(/\.o-accueil__tile\s*\{[^}]*min-inline-size:\s*0/);
    expect(accueil).toMatch(/\.o-accueil__big\s*\{[^}]*min-inline-size:\s*0/);

    const portfolio = read('src/apps/comptabilite/portfolio.css').toString('utf8');
    expect(portfolio).toMatch(/\.o-pf-table\s*\{[^}]*table-layout:\s*auto/);
    expect(portfolio).toMatch(/@media\s*\(width\s*<\s*48em\)[\s\S]*\.o-pf-table\s+tbody\s+td\[data-label\]:not\(:first-child\)::before/);

    const form = read('src/views/form/form.css').toString('utf8');
    expect(form).toMatch(/\.o-field__input\s*\{[^}]*border:\s*(?:1px|var\(--o-hairline\)) solid var\(--o-color-border-strong\)/);
    expect(form).toMatch(/@media\s*\(width\s*<\s*48em\)[\s\S]*\.o-field\s*\{[^}]*grid-template-columns:\s*1fr/);

    const base = read('src/styles/base.css').toString('utf8');
    expect(base).toContain('.mo-money--wrap-currency');
    expect(base).toContain('margin-block-start: var(--mo-s-4)');
  });

  it('Wave 13 CSS guards: burger scroll cue, 40px tap targets, rail width, tabular numerals', () => {
    const customer = read('src/styles/customer.css').toString('utf8');
    expect(customer).toContain('--design-rail: clamp(208px');
    expect(customer.match(/\.o-navbar__burger\s+\.o-dropdown__menu\s*\{[^}]*scroll-padding-block:\s*var\(--mo-s-3\)/g)?.length).toBeGreaterThanOrEqual(2);

    const shell = read('src/shell/shell.css').toString('utf8');
    expect(shell).toMatch(/\.o-dropdown__menu\[data-scroll-more\]\s*\{\s*box-shadow:\s*inset\b/);

    const layout = read('src/styles/customer-layout.css').toString('utf8');
    expect(layout).toMatch(/\.o-partner-extra summary\s*\{[^}]*min-block-size:\s*max\(var\(--mo-s-9\),/);
    expect(layout).not.toMatch(/\.o-partner-extra summary\s*\{[^}]*display:\s*flex/);

    const kanban = read('src/views/kanban/kanban.css').toString('utf8');
    expect(kanban).toMatch(/\.o-kanban__quick\s*\{[^}]*min-block-size:\s*var\(--mo-s-9\)/);

    const finance = read('src/apps/comptabilite/finance/finance.css').toString('utf8');
    expect(finance).toMatch(/\.mo-fin-card\s+\.o-link\s*\{[^}]*min-block-size:\s*40px/);

    const wsPage = read('src/apps/ventes/wholesale/wholesale-page.css').toString('utf8');
    expect(wsPage).toMatch(/\.mo-ws-table\s+:is\(th,\s*td\)\[data-num\][^}]*font-variant-numeric:\s*tabular-nums/);

    const listCss = read('src/views/list/list.css').toString('utf8');
    expect(listCss).toMatch(/\.o-list\s+\[data-num\]\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
    expect(listCss).toMatch(/html\[data-customer\]\s+\.o-list-view\s+\.o-list__select\s*\{[^}]*min-block-size:\s*var\(--design-hit\)/);
    expect(listCss).toMatch(/html\[data-customer\]\s+\.o-list-view\s+\.o-list__sort\s*\{[^}]*min-block-size:\s*var\(--design-hit\)/);
    expect(listCss).toMatch(/html\[data-customer\]\s+\.o-list-view\s+\.o-searchview__toggle\s*\{[^}]*align-self:\s*stretch/);
  });
});

describe('custom properties in the token-fixed files', () => {
  // H10: these files once read --o-brand / --o-border / --o-muted ... that nothing defines, so the hex fallbacks
  // always won (teal instead of indigo, no dark mode). Every --o-* they read must be declared somewhere in src/.
  const FILES = [
    'src/views/chatter/chatter.css',
    'src/apps/comptabilite/cash-forecast/cash-forecast.css',
    'src/apps/comptabilite/relances.css',
    'src/apps/comptabilite/finance/finance.css',
    'src/apps/calculateur/ai-help.css',
    'src/apps/paie/paie.css',
  ];
  const walk = (dir: string): string[] =>
    readdirSync(join(web, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : /\.(css|tsx?)$/.test(e.name) ? [join(dir, e.name)] : []));

  it('no --o-* variable is read without being declared; none carries a hex fallback', () => {
    const declared = new Set<string>();
    for (const f of walk('src')) for (const m of read(f).toString('utf8').matchAll(/(--o-[a-z0-9-]+)\s*:/g)) declared.add(m[1]!);
    for (const f of FILES) {
      const css = read(f).toString('utf8');
      const undefinedVars = [...css.matchAll(/var\((--o-[a-z0-9-]+)/g)].map((m) => m[1]!).filter((n) => !declared.has(n));
      expect({ file: f, undefinedVars: [...new Set(undefinedVars)] }).toEqual({ file: f, undefinedVars: [] });
      expect({ file: f, hexFallbacks: css.match(/var\(--o-[a-z0-9-]+,\s*#[0-9a-fA-F]{3,8}\)/g) ?? [] }).toEqual({ file: f, hexFallbacks: [] });
    }
  });
});
