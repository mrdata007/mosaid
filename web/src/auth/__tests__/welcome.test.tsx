import { onboardingStatus, onboardingWelcomeOnce, type OnboardingStatus } from '@erp/contract';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useLayoutEffect } from 'react';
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
const guideStatus: OnboardingStatus = {
  isOwner: true, hidden: false, total: 1, done: 0,
  steps: [{ key: 'company', state: 'open', destinations: ['company'] }],
};
const eligibleGuide: Answer = { status: 200, headers, body: { data: guideStatus } };

function Page({ bind }: { bind: (session: ReturnType<typeof useSession>) => void }) {
  const session = useSession();
  useLayoutEffect(() => { return bind(session); }, [bind, session]);
  return (
    <>
      <button onClick={() => session.onSignedOut()}>Application</button>
      <button onClick={() => void session.logout()}>Logout</button>
    </>
  );
}

function setup(options: { session?: object; path?: string; claim?: Promise<Answer>; guide?: Promise<Answer>; postLogout?: Promise<Answer>; sessionProof?: string | null; accueil?: boolean; staleGuide?: boolean; onStepUpCommit?: () => void } = {}) {
  if (options.accueil) writeHomeStart('accueil');
  const transport = fixtureTransport([
    fixture(onboardingWelcomeOnce, { show: true }),
    fixture(onboardingStatus, guideStatus),
  ], {
    'GET /v1/web/session?welcome=1&app=1': {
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
    if (options.guide && path.endsWith(onboardingStatus.name)) return options.guide;
    const answer = await post(path, body, requestHeaders);
    if (!path.endsWith(onboardingStatus.name)) return answer;
    const guideHeaders = options.staleGuide ? new Headers({ [SESSION_PROOF_HEADER]: 'other-session' }) : headers;
    return { ...answer, headers: guideHeaders };
  });
  let session: ReturnType<typeof useSession> | undefined;
  const page = <Page bind={(value) => {
    session = value;
    if (value.stepUpOpen) options.onStepUpCommit?.();
  }} />;
  const router = createMemoryRouter([
    { path: '/', element: options.accueil ? <Navigate to="/a/accueil/accueil" replace /> : page },
    { path: '/premiers-pas/activer', element: <h1>Guide</h1> },
    { path: '/a/ventes/devis/:id', element: page },
    { path: '/a/accueil/accueil', element: page },
  ], { initialEntries: [options.path ?? '/'] });
  render(
    <StrictMode>
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <WelcomeGate router={router} />
        <RouterProvider router={router} />
      </SessionGate>
    </StrictMode>,
  );
  return {
    router,
    transport,
    claimCalls: () => vi.mocked(transport.post).mock.calls.filter(([path]) => path.endsWith(onboardingWelcomeOnce.name)),
    guideCalls: () => vi.mocked(transport.post).mock.calls.filter(([path]) => path.endsWith(onboardingStatus.name)),
    signOut: () => session?.onSignedOut(),
    stepUp: () => { void session?.requestStepUp(); },
  };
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
    expect(transport.calls.some(({ name }) => name === 'GET /v1/web/session?welcome=1&app=1')).toBe(true);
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

  it('dismisses the modal immediately and redirects when pending owner eligibility succeeds', async () => {
    const guide = pendingAnswer();
    const { router, guideCalls } = setup({ session: { ...pending, welcomeRole: 'owner' }, guide: guide.promise });
    const skip = await screen.findByRole('button', { name: 'Passer' });
    await waitFor(() => expect(guideCalls()).toHaveLength(1));
    fireEvent.keyDown(skip, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/');
    await act(() => guide.resolve(eligibleGuide));
    expect(await screen.findByRole('heading', { name: 'Guide' })).toBeVisible();
  });

  it.each(['interaction', 'navigation', 'sign-out', 'step-up', 'deadline'] as const)(
    'drops deferred guide navigation after %s following dismissal',
    async (event) => {
      const guide = pendingAnswer();
      const { router, guideCalls, signOut, stepUp } = setup({
        session: { ...pending, welcomeRole: 'owner' }, guide: guide.promise,
      });
      const skip = await screen.findByRole('button', { name: 'Passer' });
      await waitFor(() => expect(guideCalls()).toHaveLength(1));
      if (event === 'deadline') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      fireEvent.keyDown(skip, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
      if (event === 'interaction') fireEvent.pointerDown(screen.getByRole('button', { name: 'Application' }));
      if (event === 'navigation') await act(() => router.navigate('/a/ventes/devis/new?keep=1'));
      if (event === 'sign-out') act(signOut);
      if (event === 'step-up') act(stepUp);
      if (event === 'deadline') act(() => vi.advanceTimersByTime(1001));
      await act(() => guide.resolve(eligibleGuide));
      expect(router.state.location.pathname).toBe(event === 'navigation' ? '/a/ventes/devis/new' : '/');
      if (event === 'navigation') expect(router.state.location.search).toBe('?keep=1');
    },
  );

  it('rejects a guide callback during the step-up commit before passive cleanup', async () => {
    let deliver: (() => void) | undefined;
    // Deliver the continuation during the sibling's layout effect to exercise the commit gap.
    const guide = new Promise<boolean>(() => {});
    vi.spyOn(guide, 'then').mockImplementation((accept) => {
      deliver = () => { accept?.(true); };
      return new Promise<never>(() => {});
    });
    const prepare = vi.spyOn(await import('../welcome/welcome'), 'prepareWelcome')
      .mockResolvedValue({ Dialog: WelcomeDialog, guide });
    const onStepUpCommit = vi.fn(() => deliver?.());
    try {
      const { router, stepUp } = setup({ session: { ...pending, welcomeRole: 'owner' }, onStepUpCommit });
      fireEvent.keyDown(await screen.findByRole('button', { name: 'Passer' }), { key: 'Escape' });
      expect(deliver).toBeTypeOf('function');
      act(stepUp);
      expect(onStepUpCommit).toHaveBeenCalled();
      expect(router.state.location.pathname).toBe('/');
    } finally {
      prepare.mockRestore();
    }
  });

  it.each([
    { ...eligibleGuide, body: { data: { ...guideStatus, hidden: true } } },
    { status: 503, body: { code: 'unavailable' } },
  ])('keeps the start page if the deferred eligibility probe is negative or fails (%j)', async (answer) => {
    const guide = pendingAnswer();
    const { router, guideCalls } = setup({ session: { ...pending, welcomeRole: 'owner' }, guide: guide.promise });
    const skip = await screen.findByRole('button', { name: 'Passer' });
    await waitFor(() => expect(guideCalls()).toHaveLength(1));
    fireEvent.click(skip);
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(() => guide.resolve(answer));
    expect(router.state.location.pathname).toBe('/');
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
    const { transport, signOut } = setup({ session: signedIn, postLogout: postLogout.promise });
    await screen.findByRole('button', { name: 'Application' });
    const count = vi.mocked(transport.get).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Logout' }));
    await waitFor(() => expect(transport.get).toHaveBeenCalledTimes(count + 1));
    expect(screen.queryByRole('button', { name: 'Application' })).not.toBeInTheDocument();
    act(signOut);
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
