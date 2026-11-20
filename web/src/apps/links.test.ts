// canOpenPath: a link between apps is drawn only when the person may open its target (app needs + action needs).
import { describe, expect, it } from 'vitest';
import { canOpenPath } from './links';
import { APPS } from './registry';

describe('canOpenPath', () => {
  it('needs the app and the action rights; refuses paths outside /a/<app>/<action>', () => {
    const g = (codes: string[]) => new Set(codes);
    expect(canOpenPath(APPS, g(['stock.view_movements']), '/a/inventaire/interne/x')).toBe(true);
    expect(canOpenPath(APPS, g([]), '/a/inventaire/interne/x')).toBe(false);
    // Réceptions in Inventaire also need purchases.view
    expect(canOpenPath(APPS, g(['stock.view_movements']), '/a/inventaire/receptions/r')).toBe(false);
    expect(canOpenPath(APPS, g(['stock.view_movements', 'purchases.view']), '/a/inventaire/receptions/r')).toBe(true);
    expect(canOpenPath(APPS, g(['sites.view']), '/a/chantiers/chantiers/p?x=1')).toBe(true);
    expect(canOpenPath(APPS, g(['sites.view']), '/a/nowhere/x')).toBe(false);
    expect(canOpenPath(APPS, g(['sites.view']), 'https://example.com/a/chantiers/chantiers')).toBe(false);
    expect(canOpenPath(APPS, g(['sites.view']), null)).toBe(false);
  });
});
