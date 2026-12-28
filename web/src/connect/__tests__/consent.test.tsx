// The AI connector's consent page (MCP plan §3.1 steps 3-5, §3.3): states, the PIN before approving,
// the https-only exit, the French sentences for each refusal; nothing stored, the handle never logged.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { ApiFailure } from '../../api/errors';
import { fixtureTransport, type Answer, type RouteFixtures, type Transport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import { appRoutes } from '../../router';
import { consentErrorKey, readHandle, safeRedirect } from '../consent-api';
import { browser } from '../ConsentPage';
import { consentRoutes, DEMO_DENIED, DEMO_REDIRECT, DEMO_REQ, demoRequest, failAnswer, type ConsentRouteOptions } from '../fixtures';

const PIN = '482913';
const PATH = '/connecteurs/autoriser';
const signedIn: Answer = { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } };

function setup(opts: ConsentRouteOptions & { session?: Answer; search?: string; extra?: RouteFixtures; wrap?: (t: Transport) => Transport } = {}) {
  const search = opts.search ?? `?req=${DEMO_REQ}`;
  window.history.replaceState(null, '', PATH + search);
  const transport = fixtureTransport([], { 'GET /v1/web/session': opts.session ?? signedIn, ...consentRoutes(opts), ...opts.extra });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [PATH + search] });
  const user = userEvent.setup();
  render(
    <SessionGate transport={opts.wrap ? opts.wrap(transport) : transport} queryClient={createQueryClient()}>
      <RouterProvider router={router} />
    </SessionGate>,
  );
  const names = () => transport.calls.map((c) => c.name);
  return { transport, user, names };
}

const ready = () => screen.findByRole('heading', { name: 'Relier Claude à Mosaid' });
/** A dead end offers no action: the only button is the language switch. */
const onlyLanguageSwitch = () => expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: 'العربية' })]);
const draftsBox = () => screen.getByRole('checkbox', { name: /Préparer des brouillons/ });

async function typeStepUpPin(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
  await user.type(within(dialog).getByLabelText(/^Code PIN/), PIN);
  await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
}

let assign: ReturnType<typeof vi.spyOn>;
const logSpies: ReturnType<typeof vi.spyOn>[] = [];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  assign = vi.spyOn(browser, 'assign').mockImplementation(() => undefined);
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) logSpies.push(vi.spyOn(console, m));
});

afterEach(() => {
  // nothing kept in the browser; the handle and the PIN never reach a log line
  expect(localStorage.length + sessionStorage.length).toBe(0);
  for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toMatch(new RegExp(`${DEMO_REQ}|${PIN}`));
  logSpies.splice(0).forEach((s) => s.mockRestore());
  assign.mockRestore();
  window.history.replaceState(null, '', '/');
});

describe('consent-api helpers', () => {
  it('readHandle: only the 43-character shape', () => {
    expect(readHandle(`?req=${DEMO_REQ}`)).toBe(DEMO_REQ);
    expect(readHandle('')).toBeNull();
    expect(readHandle('?req=short')).toBeNull();
    expect(readHandle(`?req=${DEMO_REQ}x`)).toBeNull();
    expect(readHandle(`?req=${DEMO_REQ.slice(0, 42)}%2F`)).toBeNull();
  });

  it('safeRedirect: absolute https only', () => {
    expect(safeRedirect(DEMO_REDIRECT)).toBe(DEMO_REDIRECT);
    for (const bad of ['http://claude.ai/x', 'javascript:alert(1)', 'data:text/html,x', '/relative', '//claude.ai/x', 'https://u:p@claude.ai/x', 'not a url', ''])
      expect(safeRedirect(bad)).toBeNull();
  });

  it('consentErrorKey: API codes -> sentence keys', () => {
    const k = (code: string, status = 400) => consentErrorKey(new ApiFailure(status, code as never));
    expect(k('not_found', 404)).toBe('expired');
    expect(k('invalid_input')).toBe('expired');
    expect(k('forbidden_role', 403)).toBe('forbidden');
    expect(k('connectors_off', 409)).toBe('connectors_off');
    expect(k('drafts_off', 409)).toBe('drafts_off');
    expect(k('pin_required', 401)).toBe('pin');
    expect(k('rate_limited', 429)).toBe('rate_limited');
    expect(k('network', 0)).toBe('network');
    expect(k('internal', 500)).toBe('other');
    expect(consentErrorKey(new Error('x'))).toBe('other');
  });
});

describe('consent page states', () => {
  it('loading while the request is read', async () => {
    let release: (a: Answer) => void = () => undefined;
    setup({
      wrap: (t) => ({
        ...t,
        post: (path, body) => (path === '/v1/connectors/request' ? new Promise<Answer>((r) => (release = r)) : t.post(path, body)),
      }),
    });
    expect(await screen.findByText('Chargement de la demande…')).toBeInTheDocument();
    release({ status: 200, body: demoRequest() });
    expect(await ready()).toBeInTheDocument();
  });

  it('browser not enrolled -> "cannot link", nothing else, no request sent', async () => {
    const { names } = setup({ session: { status: 200, body: { state: 'no_device' } } });
    expect(await screen.findByRole('heading', { name: 'Ce navigateur ne peut pas relier un assistant' })).toBeInTheDocument();
    onlyLanguageSwitch();
    expect(screen.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/');
    expect(names()).toEqual(['GET /v1/web/session']);
  });

  it('missing or malformed req -> expired sentence, nothing sent', async () => {
    const { names } = setup({ search: '' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Cette demande a expiré. Recommencez depuis Claude / ChatGPT.');
    onlyLanguageSwitch();
    // 1130: signed in, the documents gate reads terms.pending first (none here); nothing about the request is sent
    expect(names()).toEqual(['GET /v1/web/session', 'terms.pending']);
  });

  it('expired / unknown request (404) -> expired sentence, no buttons', async () => {
    setup({ request: failAnswer(404, 'not_found') });
    expect(await screen.findByRole('alert')).toHaveTextContent('Cette demande a expiré. Recommencez depuis Claude / ChatGPT.');
    expect(screen.queryByRole('button', { name: 'Autoriser' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Retour à Mosaid' })).toHaveAttribute('href', '/');
  });

  it('normal: assistant, declared name, company, person and role, ticks, warning, abroad note', async () => {
    const { transport } = setup();
    expect(await ready()).toBeInTheDocument();
    expect(transport.calls.find((c) => c.name === 'POST /v1/connectors/request')?.input).toEqual({ req: DEMO_REQ });
    expect(screen.getByText('Nom déclaré, non vérifié : Claude Desktop')).toBeInTheDocument();
    expect(screen.getByText('Atlas Menuiserie SARL')).toBeInTheDocument();
    expect(screen.getByText('Samir Démo — Directeur')).toBeInTheDocument();
    const read = screen.getByRole('checkbox', { name: /Lire/ });
    expect(read).toBeChecked();
    expect(read).toBeDisabled();
    expect(draftsBox()).not.toBeChecked();
    expect(draftsBox()).toBeEnabled();
    expect(screen.getByText(/Enregistrer des paiements, modifier le stock, valider ou comptabiliser, envoyer/)).toBeInTheDocument();
    expect(screen.getByText("N'acceptez que si vous venez vous-même de cliquer sur Connecter dans Claude / ChatGPT.")).toBeInTheDocument();
    expect(screen.getByText(/envoyé à ses serveurs, hors du Maroc/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Autoriser' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Refuser' })).toBeEnabled();
  });

  it('the language switch turns the page to Arabic without reading the request again', async () => {
    const { user, names } = setup();
    await ready();
    await user.click(screen.getByRole('button', { name: 'العربية' }));
    expect(await screen.findByRole('button', { name: 'Français' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Relier Claude à Mosaid' })).toBeNull();
    expect(names().filter((n) => n === 'POST /v1/connectors/request')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Français' }));
    await ready();
    localStorage.clear(); // the chosen language is the one thing the switch keeps
  });

  it('the declared name is never the title (an empty one is not shown)', async () => {
    setup({ request: { status: 200, body: demoRequest({ assistant: 'ChatGPT', vendor: 'chatgpt', clientNameUnverified: '' }) } });
    expect(await screen.findByRole('heading', { name: 'Relier ChatGPT à Mosaid' })).toBeInTheDocument();
    expect(screen.queryByText(/Nom déclaré/)).toBeNull();
  });

  it("company's drafts switch off -> tick disabled with the reason", async () => {
    setup({ request: { status: 200, body: demoRequest({ draftsAllowed: false }) } });
    await ready();
    expect(draftsBox()).toBeDisabled();
    expect(draftsBox()).not.toBeChecked();
    expect(draftsBox()).toHaveAccessibleDescription("Désactivé : le propriétaire de la société n'a pas autorisé les brouillons.");
  });

  it('no connectors.link right / shop account (forbidden_role) -> plain sentence, no buttons', async () => {
    setup({ request: failAnswer(403, 'forbidden_role') });
    expect(await screen.findByRole('alert')).toHaveTextContent('Votre compte ne peut pas relier un assistant IA depuis ce navigateur.');
    onlyLanguageSwitch();
  });

  it('connectors off or vendor not ticked -> plain sentence', async () => {
    setup({ request: failAnswer(409, 'connectors_off') });
    expect(await screen.findByRole('alert')).toHaveTextContent("Les connecteurs IA ne sont pas autorisés pour votre société, ou cet assistant n'est pas accepté.");
  });

  it('offline while reading -> error with retry', async () => {
    let n = 0;
    const { user } = setup({
      request: () => {
        n += 1;
        if (n === 1) throw new TypeError('Failed to fetch');
        return { status: 200, body: demoRequest() };
      },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Pas de connexion au serveur');
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await ready()).toBeInTheDocument();
  });
});

describe('approve and deny', () => {
  it('Autoriser -> PIN again (step-up) -> approve with drafts -> leaves for the https redirect', async () => {
    const { user, transport, names } = setup();
    await ready();
    await user.click(draftsBox());
    await user.click(screen.getByRole('button', { name: 'Autoriser' }));
    expect(names()).not.toContain('POST /v1/connectors/approve');
    await typeStepUpPin(user);
    await waitFor(() => expect(assign).toHaveBeenCalledWith(DEMO_REDIRECT));
    expect(names().slice(-2)).toEqual(['POST /v1/auth/step-up', 'POST /v1/connectors/approve']);
    expect(transport.calls.find((c) => c.name === 'POST /v1/connectors/approve')?.input).toEqual({ req: DEMO_REQ, drafts: true });
    expect(await screen.findByRole('status')).toHaveTextContent("Retour vers l'assistant…");
    expect(window.location.href).not.toContain(PIN);
  });

  it('drafts stay off by default', async () => {
    const { user, transport } = setup();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Autoriser' }));
    await typeStepUpPin(user);
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(transport.calls.find((c) => c.name === 'POST /v1/connectors/approve')?.input).toEqual({ req: DEMO_REQ, drafts: false });
  });

  it('PIN cancelled -> nothing approved, a sentence, buttons back', async () => {
    const { user, names } = setup();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Autoriser' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(await screen.findByText("Code PIN annulé. Rien n'a été relié. Recommencez et saisissez le code.")).toBeInTheDocument();
    expect(names()).not.toContain('POST /v1/connectors/approve');
    expect(screen.getByRole('button', { name: 'Autoriser' })).toBeEnabled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('wrong PIN -> the dialog says so, nothing approved', async () => {
    const { user, names } = setup({ stepUp: failAnswer(401, 'invalid_login') });
    await ready();
    await user.click(screen.getByRole('button', { name: 'Autoriser' }));
    await typeStepUpPin(user);
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('Code PIN incorrect. Réessayez.');
    expect(names()).not.toContain('POST /v1/connectors/approve');
  });

  it('pin_required on approve (window closed) -> PIN once more, then retried', async () => {
    const { user, names } = setup({ approve: [failAnswer(401, 'pin_required'), { status: 200, body: { redirectTo: DEMO_REDIRECT } }] });
    await ready();
    await user.click(screen.getByRole('button', { name: 'Autoriser' }));
    await typeStepUpPin(user);
    await typeStepUpPin(user);
    await waitFor(() => expect(assign).toHaveBeenCalledWith(DEMO_REDIRECT));
    expect(names().filter((n) => n === 'POST /v1/connectors/approve')).toHaveLength(2);
  });

  it('Refuser -> deny (no PIN) -> leaves with access_denied', async () => {
    const { user, transport, names } = setup();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(DEMO_DENIED));
    expect(names()).not.toContain('POST /v1/auth/step-up');
    expect(transport.calls.find((c) => c.name === 'POST /v1/connectors/deny')?.input).toEqual({ req: DEMO_REQ });
  });

  it.each(['http://claude.ai/api/mcp/auth_callback?code=x', 'javascript:alert(1)', '/a/ventes/devis'])('a non-https redirect (%s) is refused', async (bad) => {
    const { user } = setup({ deny: { status: 200, body: { redirectTo: bad } } });
    await ready();
    await user.click(screen.getByRole('button', { name: 'Refuser' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("L'adresse de retour vers l'assistant n'est pas sûre.");
    expect(assign).not.toHaveBeenCalled();
  });

  it('drafts_off on approve -> sentence, stays on the page', async () => {
    const { user } = setup({ approve: failAnswer(409, 'drafts_off') });
    await ready();
    await user.click(draftsBox());
    await user.click(screen.getByRole('button', { name: 'Autoriser' }));
    await typeStepUpPin(user);
    expect(await screen.findByText(/Les brouillons ne sont pas autorisés pour votre société/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Autoriser' })).toBeEnabled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('request expired between reading and approving -> expired card', async () => {
    const { user } = setup({ approve: failAnswer(404, 'not_found') });
    await ready();
    await user.click(screen.getByRole('button', { name: 'Autoriser' }));
    await typeStepUpPin(user);
    expect(await screen.findByText('Cette demande a expiré. Recommencez depuis Claude / ChatGPT.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Autoriser' })).toBeNull();
  });

  it('right removed meanwhile (forbidden_role on approve) -> plain sentence', async () => {
    const { user } = setup({ approve: failAnswer(403, 'forbidden_role') });
    await ready();
    await user.click(screen.getByRole('button', { name: 'Autoriser' }));
    await typeStepUpPin(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Votre compte ne peut pas relier un assistant IA');
  });

  it('rate limited on deny -> sentence', async () => {
    const { user } = setup({ deny: failAnswer(429, 'rate_limited') });
    await ready();
    await user.click(screen.getByRole('button', { name: 'Refuser' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Trop d'essais. Attendez une minute puis réessayez.");
  });

  it('session gone (no_session) -> the "session expired" card', async () => {
    const { user } = setup({ deny: failAnswer(401, 'no_session') });
    await ready();
    await user.click(screen.getByRole('button', { name: 'Refuser' }));
    expect(await screen.findByRole('heading', { name: 'Session expirée' })).toBeInTheDocument();
  });

  it('a double click sends one request', async () => {
    const { user, names } = setup();
    await ready();
    const deny = screen.getByRole('button', { name: 'Refuser' });
    await user.dblClick(deny);
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(names().filter((n) => n === 'POST /v1/connectors/deny')).toHaveLength(1);
  });
});
