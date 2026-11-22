import { onboardingStatus, onboardingWelcomeOnce } from '@erp/contract';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { createMemoryRouter, Navigate, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { writeHomeStart } from '../../apps/accueil/start-pref';
import { fixture, fixtureTransport, type Answer } from '../../api/transport';
import { i18n, setLanguage } from '../../i18n';
import { SessionGate } from '../SessionGate';
import { useSession } from '../session';
import { SESSION_PROOF_HEADER } from '../web-api';
import { WelcomeGate } from '../welcome/WelcomeGate';
import { WelcomeDialog } from '../welcome/WelcomeDialog';

const proof = 'proof-for-the-signed-in-test-session';
const headers = new Headers({ [SESSION_PROOF_HEADER]: proof });
const signedIn = { state: 'signed_in', displayName: 'Samira Exemple' };
const pending = { ...signedIn, welcomePending: true, welcomeRole: 'workshop' };
function pendingAnswer() {
  let resolve!: (answer: Answer) => void;
  const promise = new Promise<Answer>((done) => { resolve = done; });
  return { promise, resolve };
}

const show: Answer = { status: 200, body: { data: { show: true } } };

function Page() {
  const session = useSession();
  return (
    <>
      <button onClick={() => session.onSignedOut()}>Application</button>
      <button onClick={() => void session.logout()}>Logout</button>
    </>
  );
}

function setup(options: { session?: object; path?: string; claim?: Promise<Answer>; postLogout?: Promise<Answer>; sessionProof?: string | null; accueil?: boolean; staleGuide?: boolean } = {}) {
  if (options.accueil) writeHomeStart('accueil');
  const transport = fixtureTransport([
    fixture(onboardingWelcomeOnce, { show: true }),
    fixture(onboardingStatus, {
      isOwner: true, hidden: false, total: 1, done: 0,
      steps: [{ key: 'company', state: 'open', destinations: ['company'] }],
    }),
  ], {
    'GET /v1/web/session?welcome=1': {
      status: 200,
      body: options.session ?? pending,
      headers: options.sessionProof === null ? undefined : headers,
    },
  });
  const post = transport.post;
  const get = transport.get;
  let loggedOut = false;
  transport.get = vi.fn((path) => loggedOut && options.postLogout ? options.postLogout : get(path));
  transport.post = vi.fn(async (path, body, requestHeaders) => {
    if (path === '/v1/web/logout') {
      loggedOut = true;
      return { status: 200, body: { ok: true } };
    }
    if (options.claim && path.endsWith(onboardingWelcomeOnce.name)) return options.claim;
    const answer = await post(path, body, requestHeaders);
    if (!path.endsWith(onboardingStatus.name)) return answer;
    const guideHeaders = options.staleGuide ? new Headers({ [SESSION_PROOF_HEADER]: 'other-session' }) : headers;
    return { ...answer, headers: guideHeaders };
  });
  const router = createMemoryRouter([
    { path: '/', element: options.accueil ? <Navigate to="/a/accueil/accueil" replace /> : <Page /> },
    { path: '/premiers-pas', element: <h1>Guide</h1> },
    { path: '/a/ventes/devis/:id', element: <Page /> },
    { path: '/a/accueil/accueil', element: <Page /> },
  ], { initialEntries: [options.path ?? '/'] });
  render(
    <StrictMode>
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <WelcomeGate router={router} />
        <RouterProvider router={router} />
      </SessionGate>
    </StrictMode>,
  );
  return { router, transport, claimCalls: () => vi.mocked(transport.post).mock.calls.filter(([path]) => path.endsWith(onboardingWelcomeOnce.name)) };
}

beforeEach(() => {
  // jsdom models the dialog element without the native modal methods.
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  }
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  if (i18n.language !== 'fr') await setLanguage('fr');
});

describe('first-session welcome', () => {
  it('negotiates bootstrap with an old server and never claims an absent hint', async () => {
    const { transport, claimCalls } = setup({ session: signedIn, sessionProof: null });
    expect(await screen.findByRole('button', { name: 'Application' })).toBeVisible();
    expect(transport.calls.some(({ name }) => name === 'GET /v1/web/session?welcome=1')).toBe(true);
    expect(claimCalls()).toHaveLength(0);
  });

  it('coalesces the claim under StrictMode, focuses the only button and restores focus on Escape', async () => {
    const pendingClaim = pendingAnswer();
    const { claimCalls } = setup({ claim: pendingClaim.promise });
    const application = await screen.findByRole('button', { name: 'Application' });
    application.focus();
    await waitFor(() => expect(claimCalls()).toEqual([[
      '/v1/op/onboarding.welcome_once', {}, { [SESSION_PROOF_HEADER]: proof },
    ]]));
    await act(() => pendingClaim.resolve(show));
    expect(await screen.findByRole('dialog', { name: 'Bienvenue, Samira' })).toHaveTextContent('Vos tâches du jour');
    const skip = screen.getByRole('button', { name: 'Passer' });
    expect(skip).toHaveFocus();
    expect(fireEvent.keyDown(skip, { key: 'Tab' })).toBe(false);
    fireEvent.keyDown(skip, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(application).toHaveFocus();
    expect(claimCalls()).toHaveLength(1);
  });

  it('redirects an eligible owner only from an ordinary startup', async () => {
    const { router, transport } = setup({ session: { ...pending, welcomeRole: 'owner' }, path: '/?lang=fr' });
    const skip = await screen.findByRole('button', { name: 'Passer' });
    await waitFor(() => expect(transport.calls.some(({ name }) => name === onboardingStatus.name)).toBe(true));
    fireEvent.click(skip);
    expect(await screen.findByRole('heading', { name: 'Guide' })).toBeVisible();
    expect(router.state.location.search).toBe('?lang=fr');
  });

  it('lets the saved Accueil destination mount and still routes an eligible owner to the guide', async () => {
    const { router, transport } = setup({ session: { ...pending, welcomeRole: 'owner' }, accueil: true });
    const skip = await screen.findByRole('button', { name: 'Passer' });
    expect(router.state.location.pathname).toBe('/a/accueil/accueil');
    await waitFor(() => expect(transport.calls.some(({ name }) => name === onboardingStatus.name)).toBe(true));
    fireEvent.click(skip);
    expect(await screen.findByRole('heading', { name: 'Guide' })).toBeVisible();
  });

  it('does not route to a guide read under another session proof', async () => {
    const { router, transport } = setup({ session: { ...pending, welcomeRole: 'owner' }, staleGuide: true });
    const skip = await screen.findByRole('button', { name: 'Passer' });
    await waitFor(() => expect(transport.calls.some(({ name }) => name === onboardingStatus.name)).toBe(true));
    fireEvent.click(skip);
    expect(router.state.location.pathname).toBe('/');
  });

  it('preserves an exact deep link when an owner skips', async () => {
    const { router, transport } = setup({ session: { ...pending, welcomeRole: 'owner' }, path: '/a/ventes/devis/new?keep=1#target' });
    fireEvent.click(await screen.findByRole('button', { name: 'Passer' }));
    expect(router.state.location).toMatchObject({ pathname: '/a/ventes/devis/new', search: '?keep=1', hash: '#target' });
    expect(transport.calls.some(({ name }) => name === onboardingStatus.name)).toBe(false);
  });

  it.each(['interaction', 'navigation', 'timeout', 'session change'] as const)('drops a late claim after %s', async (event) => {
    const pendingClaim = pendingAnswer();
    const { router, claimCalls } = setup({ claim: pendingClaim.promise });
    const application = await screen.findByRole('button', { name: 'Application' });
    await waitFor(() => expect(claimCalls()).toHaveLength(1));
    if (event === 'interaction') fireEvent.pointerDown(application);
    if (event === 'navigation') await act(() => router.navigate('/a/ventes/devis/new'));
    if (event === 'session change') fireEvent.click(application);
    if (event === 'timeout') await act(() => new Promise((resolve) => setTimeout(resolve, 1050)));
    await act(() => pendingClaim.resolve(show));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the explicit logout bootstrap when old app requests report no_session', async () => {
    const postLogout = pendingAnswer();
    const { transport } = setup({ session: signedIn, postLogout: postLogout.promise });
    const application = await screen.findByRole('button', { name: 'Application' });
    const count = vi.mocked(transport.get).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Logout' }));
    await waitFor(() => expect(transport.get).toHaveBeenCalledTimes(count + 1));
    fireEvent.click(application);
    await act(() => postLogout.resolve({ status: 200, body: { state: 'signed_out' } }));
    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeVisible();
  });

  it('fails open on an incomplete bootstrap without a session proof', async () => {
    const { claimCalls } = setup({ sessionProof: null });
    expect(await screen.findByRole('button', { name: 'Application' })).toBeVisible();
    expect(claimCalls()).toHaveLength(0);
  });

  it.each([409, 503])('leaves the app usable when the claim returns %s', async (status) => {
    const claim = pendingAnswer();
    const { claimCalls } = setup({ claim: claim.promise });
    expect(await screen.findByRole('button', { name: 'Application' })).toBeVisible();
    await waitFor(() => expect(claimCalls()).toHaveLength(1));
    await act(() => claim.resolve({ status, body: { code: status === 409 ? 'stale' : 'unavailable' } }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes automatically after five seconds with normal motion', () => {
    vi.useFakeTimers();
    const dismiss = vi.fn();
    render(<WelcomeDialog role="other" onDismiss={dismiss} />);
    expect(screen.getByRole('dialog', { name: 'Bienvenue' })).toBeVisible();
    act(() => vi.advanceTimersByTime(4999));
    expect(dismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it('keeps the still Arabic card open until its single action is used', async () => {
    await setLanguage('ar');
    vi.mocked(window.matchMedia).mockImplementation(() => ({
      matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }) as unknown as MediaQueryList);
    vi.useFakeTimers();
    const dismiss = vi.fn();
    render(<WelcomeDialog role="other" displayName="  سارة المثال" onDismiss={dismiss} />);
    const dialog = screen.getByRole('dialog', { name: 'مرحباً، سارة' });
    expect(dialog).toHaveAttribute('dir', 'rtl');
    expect(screen.getAllByRole('button')).toHaveLength(1);
    act(() => vi.advanceTimersByTime(6000));
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'متابعة' }));
    expect(dismiss).toHaveBeenCalledOnce();
  });
});
