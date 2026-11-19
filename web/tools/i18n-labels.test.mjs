import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLabels, keysIn, lazyNamespaces, pick } from './i18n-labels.mjs';

const SRC = join(import.meta.dirname, '..', 'src');

describe('i18n first-load labels (tools/i18n-labels.mjs)', () => {
  it('reads literal keys and the fixed part of template keys, of the given namespaces only', () => {
    const code = "a('ventes:menu.devis'); b(`marches:menu.${id}`); c(\"ventes:app\"); d('shell:home'); e(`compta:x.y${n}`)";
    expect([...keysIn(code, ['ventes', 'marches', 'compta'])].sort()).toEqual(['compta:x', 'marches:menu', 'ventes:app', 'ventes:menu.devis']);
  });

  it('refuses a template that would take a whole catalogue', () => {
    expect(() => keysIn('k(`ventes:${s}`)', ['ventes'])).toThrow(/whole ventes catalogue/);
  });

  it('picks a leaf with its plural forms, or a subtree; skips a missing path', () => {
    const src = { a: { n: 'x', n_one: '1', n_other: '2', nb: 'no' }, t: { u: 'v' } };
    const dst = {};
    pick(src, 'a.n', dst);
    pick(src, 't', dst);
    pick(src, 'zz.q', dst);
    expect(dst).toEqual({ a: { n: 'x', n_one: '1', n_other: '2' }, t: { u: 'v' } });
  });

  it('on the real sources: app names and menus in, screen texts out', () => {
    expect(lazyNamespaces(SRC)).toEqual(expect.arrayContaining(['ventes', 'views', 'marches']));
    expect(lazyNamespaces(SRC)).not.toContain('shell');
    const labels = buildLabels(SRC);
    expect(labels.ventes?.app).toBe('Ventes');
    expect(labels.ventes?.devisForm).toBeUndefined();
    expect(Object.keys(labels.marches ?? {})).toEqual(expect.arrayContaining(['app', 'menu']));
  });
});
