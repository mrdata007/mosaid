import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APPS } from '../../apps/registry';
import { APP_ICON_URLS, appIconUrl } from '../app-icons';

const dir = join(process.cwd(), 'src/shell/icons');
const EIGHT = ['ventes', 'comptabilite', 'achats', 'inventaire', 'fabrication', 'contacts', 'employes', 'parametres'];

describe('app icons (W10c-5)', () => {
  it('ships one distinct navigational symbol for every live app', () => {
    const sprite = readFileSync(join(process.cwd(), 'src/assets/app-symbols.svg'), 'utf8');
    const symbols = [...sprite.matchAll(/<symbol id="([^"]+)"[^>]*>([\s\S]*?)<\/symbol>/g)];
    expect(symbols.map((match) => match[1]).sort()).toEqual(APPS.map((app) => app.id).sort());
    expect(new Set(symbols.map((match) => match[2])).size).toBe(APPS.length);
  });

  it('the eight drawn icons are wired by app id; others have none', () => {
    expect(Object.keys(APP_ICON_URLS).sort()).toEqual([...EIGHT].sort());
    expect(appIconUrl('ventes')).toBeTruthy();
    expect(appIconUrl('crm')).toBeNull();
  });

  it('each is the designer file as drawn (square, shown at 48 px, no script, no foreign name)', () => {
    for (const f of readdirSync(dir)) {
      const svg = readFileSync(join(dir, f), 'utf8');
      const original = readFileSync(join(process.cwd(), '..', 'design/icons/apps', f), 'utf8');
      expect(svg).toBe(original);
      expect(svg).toMatch(/viewBox="0 0 (\d+) \1"/);
      expect(svg).toContain('width="48" height="48"');
      expect(svg.toLowerCase()).not.toContain('<script');
      expect(svg.toLowerCase()).not.toContain('odoo');
    }
  });
});
