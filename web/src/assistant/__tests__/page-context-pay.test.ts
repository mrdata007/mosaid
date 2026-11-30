// Pay never goes to the assistant (spec 2026-11-30 §5.2), checked even if the contract's list of known screens
// (TEXT_CHAT_PAGES) one day named a pay screen: here every screen counts as known, and the pay screens still give
// nothing. Which screens are pay comes from the registry (an app / action gated by a payroll right, or an action
// whose record form has a payroll-gated tab: ActionDef.tabNeeds); the forms themselves are loaded here to check
// that tabNeeds says every such tab, and that no screen of TEXT_CHAT_PAGES hosts one.
import { TEXT_CHAT_PAGES } from '@erp/contract';
import { describe, expect, it, vi } from 'vitest';
import { APPS, type AppScreens } from '../../apps/registry';
import { isPayScreen, PAY_APPS, pageContext } from '../page-context';

vi.mock('@erp/contract', async (importOriginal) => ({ ...(await importOriginal<typeof import('@erp/contract')>()), isTextChatPage: () => true }));

const REC = '00000000-0000-4000-8000-0000000000ab';
const payroll = (codes: readonly string[] = []) => codes.filter((c) => c.startsWith('payroll.'));

/** Every app's screens (its lazy chunk and its small entry points), by action. */
async function allScreens(): Promise<Map<string, AppScreens>> {
  const out = new Map<string, AppScreens>();
  for (const app of APPS) {
    const parts = await Promise.all([app.loadScreens?.() ?? {}, ...Object.values(app.screenLoaders ?? {}).map((l) => l())]);
    out.set(app.id, Object.assign({}, ...parts) as AppScreens);
  }
  return out;
}

/** The payroll rights of the tabs of an action's record form. */
const tabPay = (screens: AppScreens | undefined, action: string) => (screens?.[action]?.form?.tabs ?? []).flatMap((t) => payroll(t.needs));

describe('pageContext and the pay screens', () => {
  it('with every screen known, a normal screen is named but a pay screen never is', () => {
    expect(pageContext('/a/ventes/devis')).toEqual({ app: 'ventes', action: 'devis' });
    expect(pageContext('/a/paie/mois')).toBeUndefined();
    expect(pageContext(`/a/paie/mois/${REC}`)).toBeUndefined();
    expect(pageContext(`/a/paie/mois?run=${REC}&step=controle&p=${REC}`)).toBeUndefined();
    // Employés: the record form hosts the Paie tab (payroll.view)
    expect(pageContext(`/a/employes/employes/${REC}`)).toBeUndefined();
    expect(pageContext('/a/employes/employes')).toBeUndefined();
    // fail closed: an action the registry does not know, in an app hosting pay
    expect(pageContext('/a/employes/inconnu')).toBeUndefined();
    expect(pageContext('/a/paie/autre')).toBeUndefined();
  });

  it('every app whose screens need a payroll right is a pay app; each of its actions is a pay screen', () => {
    const payApps = APPS.filter((a) => payroll(a.needs).length > 0 || Object.values(a.actions).some((x) => payroll(x.needs).length > 0));
    expect(payApps.map((a) => a.id)).toEqual(['paie']);
    expect([...PAY_APPS]).toEqual(['paie']);
    for (const a of payApps) for (const id of Object.keys(a.actions)) expect(isPayScreen(a.id, id), `${a.id}/${id}`).toBe(true);
  });

  it("tabNeeds says every payroll-gated tab of an action's form, and no TEXT_CHAT_PAGES screen hosts one", { timeout: 120_000 }, async () => {
    const screens = await allScreens();
    const hosts: string[] = [];
    for (const app of APPS) {
      for (const [id, action] of Object.entries(app.actions)) {
        const codes = tabPay(screens.get(app.id), id);
        if (codes.length === 0) continue;
        hosts.push(`${app.id}/${id}`);
        for (const c of codes) expect(action.tabNeeds ?? [], `${app.id}/${id} tabNeeds`).toContain(c);
        expect(isPayScreen(app.id, id), `${app.id}/${id}`).toBe(true);
      }
    }
    expect(hosts).toEqual(expect.arrayContaining(['employes/employes', 'employes/photo-manquante']));
    for (const where of Object.keys(TEXT_CHAT_PAGES)) {
      const [app, action] = where.split('/') as [string, string];
      expect(isPayScreen(app, action), where).toBe(false);
      expect(tabPay(screens.get(app), action), where).toEqual([]);
    }
  });
});
