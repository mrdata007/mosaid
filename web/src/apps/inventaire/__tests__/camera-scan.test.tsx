// Camera barcode scan on the stock screens (Ali 2026-12-03), with a fake camera and a fake reader (no real camera in
// jsdom): count sheet +1 / + packaging factor / same code held = once / typed quantity, unknown code and "Associer à
// un article" (catalog.edit only), camera refused, the camera stopped on close, a receipt line, the stock search.
// Fictitious data only.
import { mePermissions } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { INVENTAIRE } from '../app';
import { invItemId, inventaireServer } from '../fixtures';
import { l3Server } from '../l3.fixtures';
import { SCAN_CARTON_CODE, SCAN_PIECE_CODE, SCAN_UNKNOWN_CODE, scanCodeServer } from '../scan.fixtures';

// the reader: each frame gives the next code of the queue (null = nothing in the picture)
const reader = vi.hoisted(() => ({ codes: [] as (string | null)[] }));
vi.mock('../../../views/scan/decoder', () => ({
  SCAN_FORMATS: [],
  nativeDecoder: async () => null,
  createDecoder: async () => ({ kind: 'native', decode: async () => reader.codes.shift() ?? null }),
}));

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const KEEPER = ['stock.view_movements', 'stock.post', 'stock.correct', 'stock_value.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'partners.view'];
const apps = [...APPS.filter((a) => a.id !== INVENTAIRE.id), INVENTAIRE];
const PIECE_CODE = SCAN_PIECE_CODE;
const CARTON_CODE = SCAN_CARTON_CODE;
const UNKNOWN = SCAN_UNKNOWN_CODE;

function renderAt(path: string, opts: { permissions?: string[] } = {}) {
  const codes = scanCodeServer();
  const transport = fixtureTransport([...codes.entries, fixture(mePermissions, opts.permissions ?? KEEPER), ...companyServer(), ...l3Server().entries, ...inventaireServer().entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, codes, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

// ---- the fake camera ---------------------------------------------------------------------------------------
let track: { stop: ReturnType<typeof vi.fn>; getCapabilities: () => { torch: boolean }; applyConstraints: ReturnType<typeof vi.fn> };
let getUserMedia: ReturnType<typeof vi.fn>;
const vibrate = vi.fn(() => true);

beforeEach(() => {
  reader.codes.length = 0;
  track = { stop: vi.fn(), getCapabilities: () => ({ torch: true }), applyConstraints: vi.fn(async () => undefined) };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  getUserMedia = vi.fn(async () => stream);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { configurable: true, get: () => 4 });
  Object.defineProperty(HTMLMediaElement.prototype, 'play', { configurable: true, value: vi.fn(async () => undefined) });
  vibrate.mockClear();
});
afterEach(cleanup);

const SCAN_BUTTON = 'Scanner un code-barres avec la caméra';
/** The first screen of a file loads its lazy chunks: more time on a busy machine. */
const SLOW = { timeout: 20_000 };

/** A new count sheet on the main depot (items 1, 2, 3, one line each), then the scanner opened and live. */
async function countSheet(permissions?: string[]) {
  const r = renderAt('/a/inventaire/ajustements', permissions ? { permissions } : {});
  await r.user.click(await screen.findByRole('link', { name: 'Nouveau' }, SLOW));
  await r.user.selectOptions(await screen.findByRole('combobox', { name: 'Emplacement' }), 'Dépôt principal');
  await r.user.click(screen.getByRole('button', { name: 'Enregistrer' }));
  await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris$/ });
  await r.user.click(screen.getByRole('button', { name: SCAN_BUTTON }));
  const sheet = await screen.findByRole('dialog', { name: 'Scanner pour compter' });
  await within(sheet).findByText('Visez le code-barres avec la caméra.');
  return { ...r, sheet };
}
const saves = (r: { calls: (n: string) => { input: unknown }[] }) => r.calls('stock_counts.save_lines').map((c) => (c.input as { lines: unknown[] }).lines[0]);

describe('camera scan on a count sheet', () => {
  it('+1 per scan, + 12 for a carton code, the same code held in view counted once; beeps and buzzes', async () => {
    const r = await countSheet();
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ video: expect.objectContaining({ facingMode: { ideal: 'environment' } }), audio: false }));
    // the code stays in view 3 frames: one scan
    reader.codes.push(PIECE_CODE, PIECE_CODE, PIECE_CODE);
    await waitFor(() => expect(saves(r)).toHaveLength(1));
    expect(saves(r)[0]).toMatchObject({ countedQtyBase: 1 });
    expect(await within(r.sheet).findByText('Carreau 60x60 gris · compté : 1 Unité')).toBeInTheDocument();
    expect(vibrate).toHaveBeenCalledWith(60);
    // a carton of 12 on top
    reader.codes.push(CARTON_CODE);
    await waitFor(() => expect(saves(r)).toHaveLength(2));
    expect(saves(r)[1]).toMatchObject({ countedQtyBase: 13 });
    expect(await within(r.sheet).findByText('Carreau 60x60 gris · compté : 13 Unité')).toBeInTheDocument();
    await new Promise((ok) => setTimeout(ok, 400));
    expect(saves(r)).toHaveLength(2);
    // closed: the count shows on its line, and the camera is stopped
    await r.user.click(within(r.sheet).getByRole('button', { name: 'Terminé' }));
    expect(track.stop).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('textbox', { name: /^Compté Carreau 60x60 gris$/ })).toHaveValue('13'));
  });

  it('"Saisir la quantité": the scan asks how many, then adds it', async () => {
    const r = await countSheet();
    await r.user.click(within(r.sheet).getByRole('checkbox', { name: 'Saisir la quantité après chaque scan' }));
    reader.codes.push(CARTON_CODE);
    const qty = await within(r.sheet).findByRole('textbox', { name: /Combien \? \(en Carton\)/ });
    await r.user.clear(qty);
    await r.user.type(qty, '2');
    await r.user.click(within(r.sheet).getByRole('button', { name: 'Ajouter' }));
    await waitFor(() => expect(saves(r)).toHaveLength(1));
    expect(saves(r)[0]).toMatchObject({ countedQtyBase: 24 });
  });

  it('unknown code: said plainly, and without catalog.edit nothing more is offered', async () => {
    const r = await countSheet();
    reader.codes.push(UNKNOWN);
    expect(await within(r.sheet).findByText(`Code inconnu : ${UNKNOWN}`)).toBeInTheDocument();
    expect(vibrate).toHaveBeenCalledWith([90, 60, 90]);
    expect(within(r.sheet).queryByRole('button', { name: 'Associer à un article' })).toBeNull();
    expect(saves(r)).toHaveLength(0);
  });

  it('unknown code with catalog.edit: "Associer à un article" saves the code on the item, then the scan counts', async () => {
    const r = await countSheet([...KEEPER, 'catalog.edit']);
    reader.codes.push(UNKNOWN);
    await r.user.click(await within(r.sheet).findByRole('button', { name: 'Associer à un article' }));
    await r.user.type(within(r.sheet).getByRole('searchbox', { name: /Associer le code/ }), 'Robinet');
    await r.user.click(await within(r.sheet).findByRole('button', { name: /Robinet mitigeur/ }));
    await waitFor(() => expect(r.calls('items.save')).toHaveLength(1));
    expect(r.calls('items.save')[0]!.input).toEqual({ id: invItemId(3), barcodes: [{ code: UNKNOWN, unitId: null }] });
    await waitFor(() => expect(saves(r)).toHaveLength(1));
    expect(saves(r)[0]).toMatchObject({ countedQtyBase: 1 });
    expect(await within(r.sheet).findByText('Robinet mitigeur · compté : 1 Unité')).toBeInTheDocument();
  });

  it('a code another item has: code_taken said plainly, nothing counted', async () => {
    const r = await countSheet([...KEEPER, 'catalog.edit']);
    reader.codes.push(UNKNOWN);
    await r.user.click(await within(r.sheet).findByRole('button', { name: 'Associer à un article' }));
    // meanwhile someone put the code on another item: the server refuses (code_taken)
    r.codes.codes.set(UNKNOWN, { itemId: invItemId(1), unitId: null });
    await r.user.type(within(r.sheet).getByRole('searchbox', { name: /Associer le code/ }), 'Robinet');
    await r.user.click(await within(r.sheet).findByRole('button', { name: /Robinet mitigeur/ }));
    expect(await within(r.sheet).findByText('Ce code est déjà sur un autre article.')).toBeInTheDocument();
    expect(saves(r)).toHaveLength(0);
  });

  it('camera refused: said in plain words; closing goes back to the sheet and its search', async () => {
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    const r = renderAt('/a/inventaire/ajustements');
    await r.user.click(await screen.findByRole('link', { name: 'Nouveau' }, SLOW));
    await r.user.selectOptions(await screen.findByRole('combobox', { name: 'Emplacement' }), 'Dépôt principal');
    await r.user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris$/ });
    await r.user.click(screen.getByRole('button', { name: SCAN_BUTTON }));
    const sheet = await screen.findByRole('dialog', { name: 'Scanner pour compter' });
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('La caméra est refusée');
    await r.user.click(within(sheet).getByRole('button', { name: 'Fermer le scanner' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Chercher un article ou un code-barres' })).toBeInTheDocument();
  });

  it('the camera stops when the sheet closes and while the tab is hidden', async () => {
    const r = await countSheet();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(track.stop).toHaveBeenCalledTimes(1));
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    visibility.mockRestore();
    await r.user.click(within(r.sheet).getByRole('button', { name: 'Fermer le scanner' }));
    await waitFor(() => expect(track.stop).toHaveBeenCalledTimes(2));
  });

  it('no camera API (a desktop without one): no button, typing still works', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
    const r = renderAt('/a/inventaire/ajustements');
    await r.user.click(await screen.findByRole('link', { name: 'Nouveau' }, SLOW));
    await r.user.selectOptions(await screen.findByRole('combobox', { name: 'Emplacement' }), 'Dépôt principal');
    await r.user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris$/ });
    expect(screen.queryByRole('button', { name: SCAN_BUTTON })).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Chercher un article ou un code-barres' })).toBeInTheDocument();
  });
});

describe('the button only where a camera is', () => {
  it('a desktop whose browser lists no video input: no button; one with a webcam: the button', async () => {
    const enumerateDevices = vi.fn(async () => [{ kind: 'audioinput' }]);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, enumerateDevices } });
    renderAt('/a/inventaire/stock');
    await screen.findByText(/Carreau 60x60 gris/, {}, SLOW);
    await waitFor(() => expect(enumerateDevices).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: SCAN_BUTTON })).toBeNull();
    cleanup();
    enumerateDevices.mockResolvedValue([{ kind: 'audioinput' }, { kind: 'videoinput' }]);
    renderAt('/a/inventaire/stock');
    expect(await screen.findByRole('button', { name: SCAN_BUTTON }, SLOW)).toBeInTheDocument();
  });
});

describe('camera scan on a receipt and on the stock list', () => {
  it('a new receipt: the empty line takes the item, a carton adds 12 on it', async () => {
    const r = renderAt('/a/inventaire/receptions/new');
    await r.user.click(await screen.findByRole('button', { name: SCAN_BUTTON }, SLOW));
    const sheet = await screen.findByRole('dialog', { name: 'Scanner la réception' });
    await within(sheet).findByText('Visez le code-barres avec la caméra.');
    reader.codes.push(PIECE_CODE);
    expect(await within(sheet).findByText('Carreau 60x60 gris · nouveau total : 1 Unité')).toBeInTheDocument();
    reader.codes.push(CARTON_CODE);
    expect(await within(sheet).findByText('Carreau 60x60 gris · nouveau total : 13 Unité')).toBeInTheDocument();
    await r.user.click(within(sheet).getByRole('button', { name: 'Terminé' }));
    expect(screen.getByRole('textbox', { name: 'Quantité 1' })).toHaveValue('13');
    expect(screen.queryByRole('textbox', { name: 'Quantité 2' })).toBeNull();
  });

  it('the stock list: a scan fills the search and opens the item', async () => {
    const r = renderAt('/a/inventaire/stock');
    await r.user.click(await screen.findByRole('button', { name: SCAN_BUTTON }, SLOW));
    const sheet = await screen.findByRole('dialog', { name: 'Scanner un article' });
    await within(sheet).findByText('Visez le code-barres avec la caméra.');
    reader.codes.push(PIECE_CODE);
    await waitFor(() => expect(r.router.state.location.pathname).toBe(`/a/inventaire/stock/${invItemId(1)}`));
    expect(r.router.state.location.state).toMatchObject({ from: `/a/inventaire/stock?f=&q=all%3A${PIECE_CODE}` });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Scanner un article' })).toBeNull());
    expect(track.stop).toHaveBeenCalled();
  });
});
