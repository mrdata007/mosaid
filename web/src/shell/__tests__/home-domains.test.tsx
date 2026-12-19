import { describe, expect, it } from 'vitest';
import { APPS } from '../../apps/registry';
import fr from '../../i18n/fr/shell.json';
import ar from '../../i18n/ar/shell.json';
import { domainHue, groupByDomain, HOME_DOMAINS, LEAD_APP } from '../home-domains';

describe('F2: Home domains', () => {
  it('every registered app is listed once, so none falls into office by accident', () => {
    const listed: string[] = HOME_DOMAINS.flatMap((d) => [...d.apps]);
    expect([...listed, LEAD_APP].sort()).toEqual(APPS.map((a) => a.id).sort());
  });

  it('groups without losing an app, in domain order, with one hue per domain', () => {
    const groups = groupByDomain(APPS);
    expect(groups.map((g) => g.id)).toEqual(HOME_DOMAINS.map((d) => d.id));
    expect(groups.flatMap((g) => g.apps)).toHaveLength(APPS.length - 1);
    expect(domainHue('ventes')).toBe(domainHue('crm'));
    expect(domainHue('ventes')).not.toBe(domainHue('achats'));
  });

  it('every domain has a French and an Arabic heading', () => {
    for (const { id } of HOME_DOMAINS) {
      expect(fr.domains[id]).toBeTruthy();
      expect(ar.domains[id]).toBeTruthy();
    }
  });
});
