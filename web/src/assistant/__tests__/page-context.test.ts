// The page context sent with text-chat questions: route ids of a known screen only (no title, no text).
import { TEXT_CHAT_PAGES } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { APPS, findAction } from '../../apps/registry';
import { PAY_APPS, pageContext } from '../page-context';

const REC = '00000000-0000-4000-8000-0000000000AB';

describe('pageContext', () => {
  it('reads app / action / record uuid from /a/<app>/<action>/<id> of a known screen', () => {
    expect(pageContext('/a/ventes/devis')).toEqual({ app: 'ventes', action: 'devis' });
    expect(pageContext(`/a/ventes/devis/${REC}`)).toEqual({ app: 'ventes', action: 'devis', recordId: REC.toLowerCase() });
    expect(pageContext('/a/comptabilite/factures?filtre=1')).toEqual({ app: 'comptabilite', action: 'factures' });
  });

  it('leaves out a record segment that is not a uuid', () => {
    expect(pageContext('/a/ventes/devis/nouveau')).toEqual({ app: 'ventes', action: 'devis' });
  });

  it('gives nothing outside the known screens', () => {
    expect(pageContext('/')).toBeUndefined();
    expect(pageContext('/a/ventes')).toBeUndefined();
    expect(pageContext('/a/Ventes/devis')).toBeUndefined();
    expect(pageContext('/a/parametres/societe')).toBeUndefined();
    expect(pageContext('/a/inconnu/ecran')).toBeUndefined();
    expect(pageContext('/login')).toBeUndefined();
  });

  it('never names a pay screen (spec §5.2): /a/paie/* gives nothing, and no known screen is in a pay app', () => {
    expect(pageContext('/a/paie/mois')).toBeUndefined();
    expect(pageContext(`/a/paie/mois/${REC}`)).toBeUndefined();
    expect(pageContext(`/a/paie/mois?run=${REC}&p=${REC}`)).toBeUndefined();
    for (const where of Object.keys(TEXT_CHAT_PAGES)) expect(PAY_APPS.has(where.split('/')[0]!), where).toBe(false);
  });

  it('every known screen of the contract is a real app / action of the registry', () => {
    for (const where of Object.keys(TEXT_CHAT_PAGES)) {
      const [app, action] = where.split('/') as [string, string];
      expect(findAction(APPS, app, action, true), where).not.toBeNull();
    }
  });
});
