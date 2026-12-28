// Everyday mistakes say their real reason, where the person is looking (midscene test, 2026-12-22): a new customer with the ICE of
// another one, Confirmer and « Envoyer par e-mail » on a quote with no line. In French and Arabic, invented data; never
// "Une erreur est survenue. Réessayez.", and the answer is brought into view.
import { customersCreate, mePermissions, quotesConfirm } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry, type RouteFixtures } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import arCommon from '../../../i18n/ar/common.json';
import arVentes from '../../../i18n/ar/ventes.json';
import arViews from '../../../i18n/ar/views.json';
import frCommon from '../../../i18n/fr/common.json';
import frVentes from '../../../i18n/fr/ventes.json';
import frViews from '../../../i18n/fr/views.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { demoQuote, salesServer } from '../fixtures';
import { resetNextSteps } from '../next-step';

const VIEWS: ViewRenderers = { form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null) };
const RIGHTS = ['sales.view', 'sales.manage', 'sale_prices.view', 'partners.view', 'partners.edit'];
const EMPTY = '00000000-0000-4000-8000-000000000990';
const SEND = 'POST /v1/sales/send-document';
const PREPARE = 'POST /v1/sales/send-document/prepare';

const WORDS = {
  fr: { common: frCommon, ventes: frVentes, views: frViews, ice: /Un autre client a déjà cet ICE/, noLine: /Ce devis n'a aucune ligne/, notSent: /Rien n'a été envoyé\./ },
  ar: { common: arCommon, ventes: arVentes, views: arViews, ice: /يوجد زبون آخر بنفس التعريف الموحد للمقاولة/, noLine: /لا يحتوي عرض الأثمان هذا على أي سطر/, notSent: /لم يُرسل أي شيء/ },
} as const;
const LANGS = ['fr', 'ar'] as const;

/** A saved draft with no line, as the server answers it. */
const emptyQuote = () => ({ ...demoQuote('draft', EMPTY), htCentimes: 0, vatCentimes: 0, ttcCentimes: 0, lines: [] });
const prepared = {
  kind: 'quote', id: EMPTY, status: 'draft', displayNumber: null, companyName: 'Atelier Démo', companyEmail: 'contact@atelier-demo.ma',
  customerId: demoQuote('draft').customerId, customerName: 'Menuiserie Atlas', customerEmail: 'client@exemple.ma', language: 'fr', lastSentAt: null,
};
const refuse = (status: number, code: string, more: object = {}) => ({ status, body: { code, ...more } });

function renderAt(path: string, opts: { first?: FixtureEntry[]; routes?: RouteFixtures } = {}) {
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, RIGHTS), ...companyServer(), ...salesServer([emptyQuote()]).entries, ...chatterServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } }, [PREPARE]: { status: 200, body: prepared }, ...opts.routes },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

// the first visit of a file loads the app's screens
const FIRST = { timeout: 15_000 };

/** Everything brought into view, in order (jsdom has no layout: the page itself is checked in e2e/refusal-visible.spec.ts). */
function watchScroll() {
  const shown: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) { shown.push(this); };
  onTestFinished(() => void Reflect.deleteProperty(Element.prototype, 'scrollIntoView'));
  return shown;
}

beforeEach(() => resetNextSteps());
afterEach(async () => {
  resetNextSteps();
  await setLanguage('fr');
});

describe.each(LANGS)('an everyday mistake says its reason (%s)', (lang) => {
  const w = WORDS[lang];
  beforeEach(() => setLanguage(lang));

  it('a new customer with the ICE of another one: which customer to look for; what was typed stays', async () => {
    const shown = watchScroll();
    const { user, calls, router } = renderAt('/a/ventes/clients/new', { first: [failure(customersCreate, 409, 'duplicate_partner')] });
    await user.type(await screen.findByRole('textbox', { name: w.ventes.clientForm.name }, FIRST), 'Menuiserie Test');
    await user.type(screen.getByRole('textbox', { name: w.ventes.clientForm.ice }), '001122334000055');
    await user.click(screen.getByRole('button', { name: w.views.form.save }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(w.ice);
    expect(alert).not.toHaveTextContent(w.common.errors.generic);
    expect(shown.at(-1)).toBe(alert);
    expect(calls('customers.create')).toHaveLength(1);
    // the field is drawn again after the save: what was typed is still there
    expect(screen.getByRole('textbox', { name: w.ventes.clientForm.name })).toHaveValue('Menuiserie Test');
    expect(router.state.location.pathname).toBe('/a/ventes/clients/new');
  });

  it('Confirmer on a quote with no line: add a line first', async () => {
    const shown = watchScroll();
    const { user, calls } = renderAt(`/a/ventes/devis/${EMPTY}`, { first: [failure(quotesConfirm, 400, 'empty_document')] });
    await user.click(await screen.findByRole('button', { name: w.ventes.devisForm.actions.confirm }, FIRST));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(w.noLine);
    expect(alert).not.toHaveTextContent(w.common.errors.generic);
    expect(shown.at(-1)).toBe(alert);
    expect(calls('quotes.confirm')).toHaveLength(1);
  });

  it('« Envoyer par e-mail » on a quote with no line: the reason, nothing was sent, brought into view at each click', async () => {
    const shown = watchScroll();
    const { user, calls } = renderAt(`/a/ventes/devis/${EMPTY}`, { routes: { [SEND]: refuse(400, 'empty_document') } });
    await user.click(await screen.findByRole('button', { name: w.ventes.devisForm.actions.email }, FIRST));
    const dialog = await screen.findByRole('dialog', { name: w.ventes.send.titleQuote });
    // found again at each click: the window draws a new button after « Envoi en cours… »
    const send = async () => user.click(await within(dialog).findByRole('button', { name: w.ventes.send.send }));
    await send();
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(w.noLine);
    expect(alert).toHaveTextContent(w.notSent);
    expect(alert).not.toHaveTextContent(w.ventes.send.errors.generic);
    expect(shown.at(-1)).toBe(alert);
    // the same answer after a second click is brought back into view
    const before = shown.length;
    await send();
    await waitFor(() => expect(calls(SEND)).toHaveLength(2));
    await waitFor(() => expect(shown.length).toBe(before + 1));
    expect(shown.at(-1)).toBe(within(dialog).getByRole('alert'));
  });
});

describe('the other refusals of these screens', () => {
  it.each([
    [409, 'invalid_ice', /ICE n'est pas accepté.*15 chiffres/],
    [400, 'invalid_event', /vérifiez le nom, les numéros \(IF, RC, patente\) et le délai de paiement/],
    [500, 'internal', /^Le serveur a rencontré un problème\. Réessayez dans un instant\.$/],
  ] as const)('a new customer: %s %s', async (status, code, text) => {
    const { user } = renderAt('/a/ventes/clients/new', { first: [failure(customersCreate, status, code)] });
    await user.type(await screen.findByRole('textbox', { name: 'Nom' }), 'Menuiserie Test');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect((await screen.findByRole('alert')).querySelector('.o-state__title')).toHaveTextContent(text);
  });

  it.each([
    [409, 'project_closed', /projet ou le chantier est clôturé ou annulé/],
    [409, 'invalid_rate', /taux de TVA n'est plus actif/],
    [409, 'value_changed', /Les données ont changé entre-temps/],
  ] as const)('Confirmer: %s %s', async (status, code, text) => {
    const { user } = renderAt(`/a/ventes/devis/${EMPTY}`, { first: [failure(quotesConfirm, status, code)] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it.each([
    // the reason, then what happened to the mail
    [409, 'project_closed', {}, /clôturé ou annulé : rien ne peut plus y être ajouté\. Rouvrez-le d'abord\. Rien n'a été envoyé\.$/],
    // numbered and marked as sent before the PDF was refused: that is what the person must know
    [409, 'too_large', { markedSent: true }, /Le devis est maintenant numéroté et marqué envoyé/],
    [409, 'too_large', { markedSent: false }, /Le PDF est trop lourd pour un e-mail\. Rien n'a été envoyé/],
    // nobody knows the reason: no invented one, and no promise about the mail
    [500, 'internal', {}, /^Le serveur a rencontré un problème\. Réessayez dans un instant\. Rien n'a été envoyé\.$/],
  ] as const)('« Envoyer par e-mail »: %s %s %o', async (status, code, more, text) => {
    const { user } = renderAt(`/a/ventes/devis/${EMPTY}`, { routes: { [SEND]: refuse(status, code, more) } });
    await user.click(await screen.findByRole('button', { name: 'Envoyer par e-mail' }));
    const dialog = await screen.findByRole('dialog', { name: 'Envoyer le devis par e-mail' });
    await user.click(await within(dialog).findByRole('button', { name: 'Envoyer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(text);
  });

  it('« Envoyer par e-mail »: a company in read-only is told so, not that the person has no right', async () => {
    const { user } = renderAt(`/a/ventes/devis/${EMPTY}`, { routes: { [SEND]: refuse(403, 'account_read_only') } });
    await user.click(await screen.findByRole('button', { name: 'Envoyer par e-mail' }));
    const dialog = await screen.findByRole('dialog', { name: 'Envoyer le devis par e-mail' });
    await user.click(await within(dialog).findByRole('button', { name: 'Envoyer' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).not.toHaveTextContent(frCommon.errors.forbidden);
    expect(alert).toHaveTextContent(/lecture seule/);
  });

  it('« Envoyer par e-mail » without an address: nothing is sent and the field to fill has the cursor', async () => {
    const { user, calls } = renderAt(`/a/ventes/devis/${EMPTY}`, { routes: { [PREPARE]: { status: 200, body: { ...prepared, customerEmail: null } } } });
    await user.click(await screen.findByRole('button', { name: 'Envoyer par e-mail' }));
    const dialog = await screen.findByRole('dialog', { name: 'Envoyer le devis par e-mail' });
    await user.click(await within(dialog).findByRole('button', { name: 'Envoyer' }));
    expect(within(dialog).getByRole('textbox', { name: "E-mail du client" })).toHaveFocus();
    expect(within(dialog).getByText(frVentes.send.errors.badAddress)).toBeInTheDocument();
    expect(calls(SEND)).toHaveLength(0);
  });
});
