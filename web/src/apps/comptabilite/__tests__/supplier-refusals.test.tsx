// A new supplier or customer with the ICE of another one says so (midscene test, 2026-12-22), in French and Arabic, wherever the form is
// opened: Comptabilité, Achats and Contacts share the definitions. Invented data.
import { customersCreate, mePermissions, suppliersCreate, type OpDef } from '@erp/contract';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import arVentes from '../../../i18n/ar/ventes.json';
import arViews from '../../../i18n/ar/views.json';
import frVentes from '../../../i18n/fr/ventes.json';
import frViews from '../../../i18n/fr/views.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { salesServer } from '../../ventes/fixtures';
import { comptaServer } from '../fixtures';

const VIEWS: ViewRenderers = { form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null) };
const RIGHTS = ['sales.view', 'partners.view', 'partners.edit', 'purchases.view', 'purchases.draft', 'purchase_prices.view', 'supplier_payments.view'];
const WORDS = { fr: { form: frVentes.clientForm, save: frViews.form.save }, ar: { form: arVentes.clientForm, save: arViews.form.save } };

/** Opens the new form at `path`, types a name and an ICE, saves; the server refuses with `code`. Answers what the person reads. */
async function refused(lang: keyof typeof WORDS, path: string, op: OpDef, status: number, code: string): Promise<HTMLElement> {
  await setLanguage(lang);
  const transport = fixtureTransport(
    [failure(op, status, code), fixture(mePermissions, RIGHTS), ...companyServer(), ...comptaServer().entries, ...salesServer().entries, ...chatterServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } },
  );
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={createMemoryRouter(appRoutes(), { initialEntries: [path] })} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const user = userEvent.setup();
  const words = WORDS[lang];
  // the first visit of an app loads its screens
  await user.type(await screen.findByRole('textbox', { name: words.form.name }, { timeout: 15_000 }), 'Bois du Test');
  await user.type(screen.getByRole('textbox', { name: words.form.ice }), '001122334000055');
  await user.click(screen.getByRole('button', { name: words.save }));
  const alert = await screen.findByRole('alert');
  expect(transport.calls.filter((c) => c.name === op.name)).toHaveLength(1);
  return alert;
}

afterEach(() => setLanguage('fr'));

describe('an ICE already used', () => {
  it.each(['/a/comptabilite/fournisseurs/new', '/a/achats/fournisseurs/new', '/a/contacts/fournisseurs/new'])('supplier: %s', async (path) => {
    expect(await refused('fr', path, suppliersCreate, 409, 'duplicate_partner')).toHaveTextContent(/^Un autre fournisseur a déjà cet ICE/);
  });

  it('supplier: in Arabic', async () => {
    expect(await refused('ar', '/a/achats/fournisseurs/new', suppliersCreate, 409, 'duplicate_partner')).toHaveTextContent(/^يوجد مورّد آخر بنفس التعريف الموحد للمقاولة \(ICE\)/);
  });

  it('customer: Contacts says the same as Ventes', async () => {
    expect(await refused('fr', '/a/contacts/contacts/new', customersCreate, 409, 'duplicate_partner')).toHaveTextContent(/^Un autre client a déjà cet ICE/);
  });

  it('customer: in Arabic', async () => {
    expect(await refused('ar', '/a/contacts/contacts/new', customersCreate, 409, 'duplicate_partner')).toHaveTextContent(/^يوجد زبون آخر بنفس التعريف الموحد للمقاولة \(ICE\)/);
  });
});

describe('the other refusals of a new supplier', () => {
  it.each([
    [409, 'invalid_ice', /15 chiffres/],
    [400, 'invalid_event', /attestation fiscale \(jamais dans le futur\)/],
    [500, 'internal', /^Le serveur a rencontré un problème\. Réessayez dans un instant\.$/],
  ] as const)('%s %s', async (status, code, text) => {
    const alert = await refused('fr', '/a/comptabilite/fournisseurs/new', suppliersCreate, status, code);
    expect(alert.querySelector('.o-state__title')).toHaveTextContent(text);
  });
});
