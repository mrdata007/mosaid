// Pay never goes to the assistant (spec 2026-11-30 §5.2), checked even if the contract's list of known screens
// (TEXT_CHAT_PAGES) one day named a pay screen: here every screen counts as known, and the pay apps still give
// nothing. Every app of the registry whose screens need a payroll.* right must be one of those pay apps.
import { describe, expect, it, vi } from 'vitest';
import { APPS } from '../../apps/registry';
import { PAY_APPS, pageContext } from '../page-context';

vi.mock('@erp/contract', async (importOriginal) => ({ ...(await importOriginal<typeof import('@erp/contract')>()), isTextChatPage: () => true }));

const REC = '00000000-0000-4000-8000-0000000000ab';

describe('pageContext and the pay screens', () => {
  it('with every screen known, a normal screen is named but a pay screen never is', () => {
    expect(pageContext('/a/ventes/devis')).toEqual({ app: 'ventes', action: 'devis' });
    expect(pageContext('/a/paie/mois')).toBeUndefined();
    expect(pageContext(`/a/paie/mois/${REC}`)).toBeUndefined();
    expect(pageContext(`/a/paie/mois?run=${REC}&step=controle&p=${REC}`)).toBeUndefined();
  });

  it('every app whose screens need a payroll right is a pay app', () => {
    const payroll = (codes: readonly string[] = []) => codes.some((c) => c.startsWith('payroll.'));
    const payApps = APPS.filter((a) => payroll(a.needs) || payroll(a.anyOf) || Object.values(a.actions).some((x) => payroll(x.needs) || payroll(x.anyOf)));
    expect(payApps.map((a) => a.id)).toEqual(['paie']);
    for (const a of payApps) expect(PAY_APPS.has(a.id), a.id).toBe(true);
  });
});
