// Poste de travail over the invented shop-floor server: the tile by right, the whole flow (face -> next job
// Commencer -> Pause -> Commencer -> Terminé -> the run -> Matière utilisée sent as a proposed line), a tap already
// made elsewhere said in words (nothing written), refusals in plain French with the same event id after a network
// failure, the empty / error states and the return to "Qui êtes-vous ?" after 60 s untouched.
import { employeesFaces, mePermissions, shopfloorBoard, stepsRecord } from '@erp/contract';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS, visibleApps, visibleMenu } from '../../registry';
import { POSTE } from '../app';
import { resetPending } from '../events';
import { posteServer, POSTE_NOW, PS_ITEMS, PS_RUNS, PS_STEPS, PS_UNITS, PS_WORKERS, type PosteOptions } from '../fixtures';
import { IDLE_MS } from '../poste';

const SHOP = ['production.draft'];
const apps = [...APPS.filter((a) => a.id !== POSTE.id), POSTE];
const ME = PS_WORKERS.youssef;
const BASE = '/a/poste/travail';

function renderAt(
  path: string,
  opts: { permissions?: string[]; first?: FixtureEntry[] | ((s: ReturnType<typeof posteServer>) => FixtureEntry[]); server?: PosteOptions; shared?: boolean } = {},
) {
  const s = posteServer(opts.server);
  const first = typeof opts.first === 'function' ? opts.first(s) : (opts.first ?? []);
  const transport = fixtureTransport([...first, fixture(mePermissions, opts.permissions ?? SHOP), ...companyServer({ isOwner: false }), ...s.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Téléphone atelier', shared: opts.shared ?? false } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name);
  return { s, router, user: userEvent.setup(), calls, ops: () => transport.calls.filter((c) => !c.name.includes(' ')).map((c) => c.name) };
}

const region = (name: string) => screen.getByRole('region', { name });
const stepRow = (name: string) => screen.getByRole('listitem', { name });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(POSTE_NOW));
  resetPending();
});
afterEach(() => vi.useRealTimers());

describe('Poste de travail by right', () => {
  it('production.draft opens the one screen; nobody else sees the tile', () => {
    expect(visibleApps([POSTE], new Set(SHOP)).map((a) => a.id)).toEqual(['poste']);
    expect(visibleMenu(POSTE, new Set(SHOP)).map((n) => n.id)).toEqual(['travail']);
    expect(visibleApps([POSTE], new Set(['production.manage', 'production.confirm', 'sales.view']))).toEqual([]);
  });
});

describe('the worker day', () => {
  it('face -> Commencer the next job -> Pause -> Commencer -> Terminé -> the run -> material proposed', async () => {
    const { user, calls, router, s, ops } = renderAt(BASE);
    expect(await screen.findByRole('heading', { name: 'Qui êtes-vous ?' })).toBeInTheDocument();
    const grid = screen.getByRole('list', { name: 'Ouvriers' });
    expect(within(grid).getAllByRole('button').map((b) => b.textContent)).toEqual(['HHamid Tazi', 'KKhadija Alami', 'RRachid Fassi', 'YYoussef Amrani']);
    await user.click(within(grid).getByRole('button', { name: 'Youssef Amrani' }));
    expect(router.state.location.search).toBe(`?w=${ME.id}`);

    // Mon travail: nothing now; the next job = the tente 6x3's Découpe (the tente 3x3's next step is Hamid's)
    expect(await within(await screen.findByRole('region', { name: 'En cours' })).findByText("Vous n'êtes sur aucune étape.")).toBeInTheDocument();
    const next = region('Prochain travail');
    expect(next).toHaveTextContent('1. Découpe');
    expect(next).toHaveTextContent('Tente structure 6 m × 3 m');
    expect(next).toHaveTextContent('OF 2026/0008 · Quantité : 2');
    const all = region('Tous les travaux');
    expect(within(all).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Tente pliante 3 m × 3 mOF 2026/0007 · Quantité : 31/5 étapes',
      'Tente structure 6 m × 3 mOF 2026/0008 · Quantité : 20/2 étapes',
      'Estrade 200 × 100 cmOF 2026/0009 · Quantité : 12,50/3 étapes',
      'Porte de sécurité 90 × 210 cm avec serrure 3 pointsOF 2026/0010 · Quantité : 10/4 étapes',
    ]);
    // no stock figure, no price on the shop floor
    expect(document.body.textContent).not.toMatch(/DH|stock :|120/);

    await user.click(within(next).getByRole('button', { name: 'Commencer' }));
    await waitFor(() => expect(within(region('En cours')).getByText('Tente structure 6 m × 3 m')).toBeInTheDocument());
    const start = calls('steps.record')[0]!.input as Record<string, string>;
    expect(start).toMatchObject({ runId: PS_RUNS.tente6, stepId: PS_STEPS.tente6Decoupe, employeeId: ME.id, kind: 'start', deviceAt: new Date(POSTE_NOW).toISOString() });
    // the board is read again before and after the write
    expect(ops().slice(-3)).toEqual(['shopfloor.board', 'steps.record', 'shopfloor.board']);

    await user.click(within(region('En cours')).getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(within(region('En cours')).getByText("Vous n'êtes sur aucune étape.")).toBeInTheDocument());
    expect((calls('steps.record')[1]!.input as Record<string, string>).kind).toBe('finish');

    // Reprendre the same step: a new event (the first start succeeded)
    await user.click(within(region('Prochain travail')).getByRole('button', { name: 'Commencer' }));
    await waitFor(() => expect(within(region('En cours')).getByRole('button', { name: 'Terminé' })).toBeInTheDocument());
    const ids = calls('steps.record').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(new Set(ids).size).toBe(3);

    await user.click(within(region('En cours')).getByRole('button', { name: 'Terminé' }));
    await waitFor(() => expect(calls('steps.done')).toHaveLength(1));
    expect(calls('steps.done')[0]!.input).toMatchObject({ runId: PS_RUNS.tente6, stepId: PS_STEPS.tente6Decoupe, employeeId: ME.id });
    // the tente 6x3's next step is now Montage
    await waitFor(() => expect(region('Prochain travail')).toHaveTextContent('2. Montage'));
    expect(s.board().find((r) => r.runId === PS_RUNS.tente6)!.steps[0]!.done).toBe(true);

    // the run screen
    await user.click(within(region('Tous les travaux')).getByRole('button', { name: /Tente structure/ }));
    expect(router.state.location.search).toBe(`?w=${ME.id}&run=${PS_RUNS.tente6}`);
    expect(await screen.findByRole('heading', { name: 'Tente structure 6 m × 3 m' })).toBeInTheDocument();
    expect(within(stepRow('Découpe')).getByText('Terminée')).toBeInTheDocument();
    expect(within(stepRow('Découpe')).getByRole('button', { name: 'Reprendre' })).toBeInTheDocument();
    expect(within(stepRow('Montage')).getByText('À faire')).toBeInTheDocument();
    expect(within(stepRow('Montage')).getByRole('button', { name: 'Commencer' })).toBeInTheDocument();

    // Matière utilisée: search, pick, the number pad, Retourné au stock, Envoyer
    await user.click(screen.getByRole('button', { name: 'Matière utilisée' }));
    expect(router.state.location.search).toBe(`?w=${ME.id}&run=${PS_RUNS.tente6}&m=1`);
    const items = await screen.findByRole('list', { name: 'Matières' });
    expect(within(items).queryByText('Ancienne bâche bleue')).toBeNull();
    await user.type(screen.getByRole('searchbox', { name: 'Chercher une matière' }), 'vis');
    await user.click(within(screen.getByRole('list', { name: 'Matières' })).getByRole('button', { name: 'Vis autoperceuse 4,8 × 19' }));
    const send = screen.getByRole('button', { name: 'Envoyer' });
    expect(send).toBeDisabled();
    for (const k of ['1', '2', '3']) await user.click(screen.getByRole('button', { name: k }));
    await user.click(screen.getByRole('button', { name: 'Effacer' }));
    await user.click(screen.getByRole('button', { name: 'Virgule' }));
    await user.click(screen.getByRole('button', { name: '5' }));
    expect(screen.getByRole('status', { name: 'Quantité' })).toHaveTextContent('12,5pièce');
    await user.click(screen.getByRole('button', { name: 'Retourné au stock' }));
    expect(screen.getByRole('button', { name: 'Retourné au stock' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(send);
    expect(await screen.findByText('Envoyé au bureau pour validation.')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Étapes' })).toBeInTheDocument();
    expect(router.state.location.search).toBe(`?w=${ME.id}&run=${PS_RUNS.tente6}`);
    const proposed = calls('usages.propose')[0]!.input as Record<string, unknown>;
    expect(proposed).toMatchObject({ runId: PS_RUNS.tente6, itemId: PS_ITEMS[1]!.id, unitId: PS_UNITS[0]!.id, qty: 12.5, direction: 'returned', employeeId: ME.id });
    expect(s.proposals).toHaveLength(1);
    // the screen calls only shop-safe ops (the rest are the shell's own first-load reads)
    // 1130: terms.pending is the sign-in gate's one read (a shop op: the person on the shared device accepts too)
    const SHELL = ['me.permissions', 'me.company', 'plan.status', 'voice.status', 'activities.my_summary', 'notices.mine', 'terms.pending'];
    const SHOP_SAFE = ['employees.faces', 'shopfloor.board', 'steps.record', 'steps.done', 'items.list', 'units.list', 'usages.propose'];
    expect(ops().filter((n) => !SHELL.includes(n) && !SHOP_SAFE.includes(n))).toEqual([]);
  });

  it('W2-E (FAB-07.1): a run made for a store sends that store with the material line', async () => {
    const store = '00000000-0000-4000-8060-000000000003';
    const { user, calls } = renderAt(`${BASE}?w=${ME.id}&run=${PS_RUNS.tente6}&m=1`, { server: { store } });
    await user.click(within(await screen.findByRole('list', { name: 'Matières' })).getByRole('button', { name: 'Vis autoperceuse 4,8 × 19' }));
    await user.click(screen.getByRole('button', { name: '2' }));
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(calls('usages.propose')).toHaveLength(1));
    expect(calls('usages.propose')[0]!.input).toMatchObject({ runId: PS_RUNS.tente6, qty: 2, direction: 'used', locationId: store });
  });

  it('the run screen: who is on a step (faces), Commencer joins; Changer goes back to the faces', async () => {
    const { user, router } = renderAt(`${BASE}?w=${ME.id}&run=${PS_RUNS.tente3}`);
    expect(await screen.findByRole('heading', { name: 'Tente pliante 3 m × 3 m' })).toBeInTheDocument();
    const row = stepRow('Soudure');
    expect(within(row).getByText('En cours')).toBeInTheDocument();
    expect(within(row).getByText('Hamid')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Commencer' }));
    await waitFor(() => expect(within(stepRow('Soudure')).getByRole('button', { name: 'Pause' })).toBeInTheDocument());
    expect(within(stepRow('Soudure')).getByText('Youssef')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Changer' }));
    expect(await screen.findByRole('heading', { name: 'Qui êtes-vous ?' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });

  it('a step already started on another phone: said, nothing written', async () => {
    const { user, s, calls } = renderAt(`${BASE}?w=${ME.id}&run=${PS_RUNS.tente6}`);
    await screen.findByRole('heading', { name: 'Tente structure 6 m × 3 m' });
    s.tapElsewhere(PS_RUNS.tente6, PS_STEPS.tente6Decoupe, ME.id, 'start');
    await user.click(within(stepRow('Découpe')).getByRole('button', { name: 'Commencer' }));
    expect(await screen.findByText('Vous êtes déjà sur cette étape.')).toHaveAttribute('role', 'status');
    expect(calls('steps.record')).toHaveLength(0);
    expect(within(stepRow('Découpe')).getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  it('a run closed by the office meanwhile: "plus ouvert", nothing written', async () => {
    const { user, s, calls } = renderAt(`${BASE}?w=${ME.id}`);
    const next = await screen.findByRole('region', { name: 'Prochain travail' });
    await within(next).findByText('Tente structure 6 m × 3 m');
    s.closeRun(PS_RUNS.tente6);
    await user.click(within(next).getByRole('button', { name: 'Commencer' }));
    expect(await screen.findByText("Ce travail n'est plus ouvert.")).toBeInTheDocument();
    expect(calls('steps.record')).toHaveLength(0);
  });

  it('refusals in plain French; after a network failure the retry sends the same event id and phone clock', async () => {
    const { user, calls } = renderAt(`${BASE}?w=${ME.id}&run=${PS_RUNS.tente6}`, { first: [failure(stepsRecord, 503, 'internal'), failure(stepsRecord, 409, 'run_closed')] });
    await screen.findByRole('heading', { name: 'Tente structure 6 m × 3 m' });
    await user.click(within(stepRow('Découpe')).getByRole('button', { name: 'Commencer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pas de réseau. Appuyez à nouveau.');
    await user.click(within(stepRow('Découpe')).getByRole('button', { name: 'Commencer' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Ce travail a été clôturé par le bureau.'));
    await user.click(within(stepRow('Découpe')).getByRole('button', { name: 'Commencer' }));
    await waitFor(() => expect(within(stepRow('Découpe')).getByRole('button', { name: 'Pause' })).toBeInTheDocument());
    const [a, b, c] = calls('steps.record').map((x) => x.input as { clientEventId: string; deviceAt: string });
    expect(b!.clientEventId).toBe(a!.clientEventId);
    expect(b!.deviceAt).toBe(a!.deviceAt);
    // run_closed wrote nothing: the next tap is a new event
    expect(c!.clientEventId).not.toBe(b!.clientEventId);
  });
});

describe('lost answers (QA 2026-11-19)', () => {
  it('a start written but its answer lost, then Pause, then Commencer again -> a NEW start event', async () => {
    // the server writes the start, the answer never comes back
    const lost = (s: ReturnType<typeof posteServer>): FixtureEntry[] => {
      const real = s.entries.find((e) => e.op === stepsRecord)!;
      return [{ op: stepsRecord, answer: (input) => (real.answer(input), { status: 503, body: { code: 'internal' } }) }];
    };
    const { user, calls } = renderAt(`${BASE}?w=${ME.id}&run=${PS_RUNS.tente6}`, { first: lost });
    await screen.findByRole('heading', { name: 'Tente structure 6 m × 3 m' });
    await user.click(within(stepRow('Découpe')).getByRole('button', { name: 'Commencer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pas de réseau. Appuyez à nouveau.');
    // he taps Commencer again: the fresh board shows him on it (said, not written); then Pause, then Commencer
    await user.click(within(stepRow('Découpe')).getByRole('button', { name: 'Commencer' }));
    expect(await screen.findByText('Vous êtes déjà sur cette étape.')).toBeInTheDocument();
    await user.click(await within(stepRow('Découpe')).findByRole('button', { name: 'Pause' }));
    await user.click(await within(stepRow('Découpe')).findByRole('button', { name: 'Commencer' }));
    await waitFor(() => expect(within(stepRow('Découpe')).getByRole('button', { name: 'Pause' })).toBeInTheDocument());
    const [a, , c] = calls('steps.record').map((x) => x.input as { clientEventId: string; kind: string });
    expect(c!.kind).toBe('start');
    expect(c!.clientEventId).not.toBe(a!.clientEventId);
  });
});

describe('states', () => {
  it('no open run, no worker: said plainly', async () => {
    renderAt(`${BASE}?w=${ME.id}`, { server: { empty: true } });
    expect(await screen.findByText('Aucun travail ouvert.')).toBeInTheDocument();
  });

  it('no active employee', async () => {
    renderAt(BASE, { server: { noFaces: true } });
    expect(await screen.findByText('Aucun ouvrier.')).toBeInTheDocument();
    expect(screen.getByText('Le bureau ajoute les ouvriers dans Employés.')).toBeInTheDocument();
  });

  it('the board fails: an error with a retry that works', async () => {
    const { user } = renderAt(`${BASE}?w=${ME.id}`, { first: [failure(shopfloorBoard, 403, 'forbidden_role')] });
    const retry = await screen.findByRole('button', { name: /Réessayer/ });
    await user.click(retry);
    expect(await screen.findByRole('region', { name: 'Prochain travail' })).toBeInTheDocument();
  });

  it('a worker id that is not a face: back to "Qui êtes-vous ?"', async () => {
    renderAt(`${BASE}?w=00000000-0000-4000-8092-999999999999`);
    expect(await screen.findByRole('heading', { name: 'Qui êtes-vous ?' })).toBeInTheDocument();
  });
});

describe('a personal login', () => {
  // the server marks my own face (employees.faces isSelf)
  const mine = [fixture(employeesFaces, Object.values(PS_WORKERS).map((w) => ({ ...w, isSelf: w.id === ME.id })))];

  it('opens my own work at once: no question, no "Changer", and a link to a colleague does not make me him', async () => {
    renderAt(`${BASE}?w=${PS_WORKERS.hamid.id}`, { first: mine });
    await screen.findByRole('region', { name: 'Prochain travail' });
    expect(screen.queryByRole('heading', { name: 'Qui êtes-vous ?' })).toBeNull();
    expect(document.querySelector('.o-ps-me__name')).toHaveTextContent('Youssef Amrani');
    expect(screen.queryByRole('button', { name: 'Changer' })).toBeNull();
  });

  it('lets the chef record for somebody else', async () => {
    const { user } = renderAt(BASE, { first: mine, permissions: [...SHOP, 'production.manage'] });
    await user.click(await screen.findByRole('button', { name: 'Changer' }));
    await user.click(await screen.findByRole('button', { name: 'Hamid Tazi' }));
    await waitFor(() => expect(document.querySelector('.o-ps-me__name')).toHaveTextContent('Hamid Tazi'));
  });

  it('keeps the question on the shared phone, whoever is signed in there', async () => {
    renderAt(BASE, { first: mine, shared: true });
    expect(await screen.findByRole('heading', { name: 'Qui êtes-vous ?' })).toBeInTheDocument();
  });
});

describe('shared phone', () => {
  it('60 s without a touch -> back to "Qui êtes-vous ?"; a touch starts the 60 s again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    vi.setSystemTime(new Date(POSTE_NOW));
    const { router } = renderAt(`${BASE}?w=${ME.id}`);
    await screen.findByRole('region', { name: 'Prochain travail' });
    act(() => vi.advanceTimersByTime(IDLE_MS - 5_000));
    fireEvent.pointerDown(document.body);
    act(() => vi.advanceTimersByTime(IDLE_MS - 5_000));
    expect(router.state.location.search).toBe(`?w=${ME.id}`);
    act(() => vi.advanceTimersByTime(5_000));
    expect(await screen.findByRole('heading', { name: 'Qui êtes-vous ?' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });
});
