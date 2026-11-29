// The page context sent with text-chat questions: route ids + registry title only.
import { describe, expect, it } from 'vitest';
import { APPS } from '../../apps/registry';
import { pageContext, safeTitle } from '../page-context';

const titles: Record<string, string> = { 'ventes:menu.devis': 'Devis' };
const tr = (k: string) => titles[k];
const REC = '00000000-0000-4000-8000-0000000000AB';

describe('pageContext', () => {
  it('reads app / action / record uuid from /a/<app>/<action>/<id> and the title from the registry', () => {
    expect(pageContext('/a/ventes/devis', APPS, tr)).toEqual({ app: 'ventes', action: 'devis', title: 'Devis' });
    expect(pageContext(`/a/ventes/devis/${REC}`, APPS, tr)).toEqual({ app: 'ventes', action: 'devis', recordId: REC.toLowerCase(), title: 'Devis' });
  });

  it('leaves out a record segment that is not a uuid and a title that is unknown', () => {
    expect(pageContext('/a/ventes/devis/nouveau', APPS, tr)).toEqual({ app: 'ventes', action: 'devis', title: 'Devis' });
    expect(pageContext('/a/inconnu/ecran', APPS, tr)).toEqual({ app: 'inconnu', action: 'ecran' });
  });

  it('gives nothing outside app pages or for odd segments', () => {
    expect(pageContext('/', APPS, tr)).toBeUndefined();
    expect(pageContext('/a/ventes', APPS, tr)).toBeUndefined();
    expect(pageContext('/a/Ventes/devis', APPS, tr)).toBeUndefined();
    expect(pageContext('/login', APPS, tr)).toBeUndefined();
  });

  it('safeTitle keeps plain words (FR / AR) and drops markup, new lines and over-long text', () => {
    expect(safeTitle('Factures fournisseurs')).toBe('Factures fournisseurs');
    expect(safeTitle('الفواتير')).toBe('الفواتير');
    expect(safeTitle('Devis\n<b>x</b>')).toBe('Devis b x /b');
    expect(safeTitle('x'.repeat(200))).toHaveLength(80);
    expect(safeTitle('<>')).toBeUndefined();
    expect(safeTitle(undefined)).toBeUndefined();
  });
});
