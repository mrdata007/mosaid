// Camera barcode scan on the stock screens (Ali 2026-12-03), with a fake camera and a fake reader (no real camera in
// jsdom): count sheet +1 / + packaging factor / same code held = once / typed quantity, unknown code and "Associer à
// un article" (catalog.edit only), camera refused, the camera stopped on close, a receipt line, the stock search.
// Fictitious data only.
import { mePermissions } from '@erp/contract';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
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
import { INV_DELIVERIES, invItemId, inventaireServer } from '../fixtures';
import { transferScan } from '../transferts';
import { bidiParts } from '../../../views/scan/bidi';
import { l3Server } from '../l3.fixtures';
import { SCAN_CARTON_CODE, SCAN_CEMENT_CODE, SCAN_PIECE_CODE, SCAN_UNKNOWN_CODE, scanCodeServer } from '../scan.fixtures';

// the reader: each frame gives the next code of the queue (null = nothing in the picture)
const reader = vi.hoisted(() => ({ codes: [] as (string | null)[], fail: false }));
vi.mock('../../../views/scan/decoder', () => ({
  SCAN_FORMATS: [],
  nativeDecoder: async () => null,
  createDecoder: async () => {
    if (reader.fail) throw new Error('chunk not loaded');
    return { kind: 'native', decode: async () => reader.codes.shift() ?? null };
  },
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
  reader.fail = false;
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
  const location = await screen.findByRole('combobox', { name: 'Emplacement' });
  await r.user.selectOptions(location, await within(location).findByRole('option', { name: 'Dépôt principal' }));
  await r.user.click(screen.getByRole('button', { name: 'Commencer le comptage' }));
  await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris$/ });
  await r.user.click(screen.getByRole('button', { name: SCAN_BUTTON }));
  const sheet = await screen.findByRole('dialog', { name: 'Scanner pour compter' });
  await within(sheet).findByText('Visez le code-barres avec la caméra.');
  return { ...r, sheet };
}
/** The sheet's result line (its values are drawn in <bdi> pieces: the whole line's text is compared). */
async function said(sheet: HTMLElement, text: string) {
  await waitFor(() => expect(sheet.querySelector('.o-scan__result')?.textContent).toBe(text));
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
    await said(r.sheet, 'Carreau 60x60 gris · compté : 1 Unité');
    expect(vibrate).toHaveBeenCalledWith(60);
    // a carton of 12 on top
    reader.codes.push(CARTON_CODE);
    await waitFor(() => expect(saves(r)).toHaveLength(2));
    expect(saves(r)[1]).toMatchObject({ countedQtyBase: 13 });
    await said(r.sheet, 'Carreau 60x60 gris · compté : 13 Unités');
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
    await said(r.sheet, `Code inconnu : ${UNKNOWN}`);
    expect(vibrate).toHaveBeenCalledWith([90, 60, 90]);
    expect(within(r.sheet).queryByRole('button', { name: 'Associer à un produit' })).toBeNull();
    expect(saves(r)).toHaveLength(0);
  });

  it('unknown code with catalog.edit: "Associer à un produit" saves the code on the item, then the scan counts', async () => {
    const r = await countSheet([...KEEPER, 'catalog.edit']);
    reader.codes.push(UNKNOWN);
    await r.user.click(await within(r.sheet).findByRole('button', { name: 'Associer à un produit' }));
    await r.user.type(within(r.sheet).getByRole('searchbox', { name: /Associer le code/ }), 'Robinet');
    await r.user.click(await within(r.sheet).findByRole('button', { name: /Robinet mitigeur/ }));
    await waitFor(() => expect(r.calls('items.save')).toHaveLength(1));
    expect(r.calls('items.save')[0]!.input).toEqual({ id: invItemId(3), barcodes: [{ code: UNKNOWN, unitId: null }] });
    await waitFor(() => expect(saves(r)).toHaveLength(1));
    expect(saves(r)[0]).toMatchObject({ countedQtyBase: 1 });
    await said(r.sheet, 'Robinet mitigeur · compté : 1 Unité');
    // review S1-1: the linked code still in front of the camera is the same scan, not a second count
    reader.codes.push(UNKNOWN, UNKNOWN, UNKNOWN);
    await waitFor(() => expect(reader.codes).toHaveLength(0));
    await new Promise((ok) => setTimeout(ok, 300));
    expect(saves(r)).toHaveLength(1);
  });

  it('review S1-1: a code held in view through "Saisir la quantité" is counted once', async () => {
    const r = await countSheet();
    await r.user.click(within(r.sheet).getByRole('checkbox', { name: 'Saisir la quantité après chaque scan' }));
    reader.codes.push(PIECE_CODE);
    const qty = await within(r.sheet).findByRole('textbox', { name: /Combien \? \(en Unité\)/ });
    // the code stays in view while the person types
    reader.codes.push(PIECE_CODE, PIECE_CODE);
    await waitFor(() => expect(reader.codes).toHaveLength(0));
    await r.user.clear(qty);
    await r.user.type(qty, '3');
    reader.codes.push(PIECE_CODE);
    await r.user.click(within(r.sheet).getByRole('button', { name: 'Ajouter' }));
    reader.codes.push(PIECE_CODE, PIECE_CODE);
    await waitFor(() => expect(saves(r)).toHaveLength(1));
    await waitFor(() => expect(reader.codes).toHaveLength(0));
    await new Promise((ok) => setTimeout(ok, 300));
    expect(saves(r)).toHaveLength(1);
    expect(saves(r)[0]).toMatchObject({ countedQtyBase: 3 });
    expect(within(r.sheet).queryByRole('textbox', { name: /Combien/ })).toBeNull();
  });

  it('review S2-1: the code reader does not load: said plainly, and the camera is turned off at once', async () => {
    reader.fail = true;
    const r = renderAt('/a/inventaire/ajustements');
    await r.user.click(await screen.findByRole('link', { name: 'Nouveau' }, SLOW));
    await r.user.selectOptions(await screen.findByRole('combobox', { name: 'Emplacement' }), 'Dépôt principal');
    await r.user.click(screen.getByRole('button', { name: 'Commencer le comptage' }));
    await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris$/ });
    await r.user.click(screen.getByRole('button', { name: SCAN_BUTTON }));
    const sheet = await screen.findByRole('dialog', { name: 'Scanner pour compter' });
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Le lecteur de codes n’a pas pu se charger'.replace('’', "'"));
    expect(track.stop).toHaveBeenCalled();
  });

  it('a code another item has: code_taken said plainly, nothing counted', async () => {
    const r = await countSheet([...KEEPER, 'catalog.edit']);
    reader.codes.push(UNKNOWN);
    await r.user.click(await within(r.sheet).findByRole('button', { name: 'Associer à un produit' }));
    // meanwhile someone put the code on another item: the server refuses (code_taken)
    r.codes.codes.set(UNKNOWN, { itemId: invItemId(1), unitId: null });
    await r.user.type(within(r.sheet).getByRole('searchbox', { name: /Associer le code/ }), 'Robinet');
    await r.user.click(await within(r.sheet).findByRole('button', { name: /Robinet mitigeur/ }));
    expect(await within(r.sheet).findByText('Ce code est déjà sur un autre produit.')).toBeInTheDocument();
    expect(saves(r)).toHaveLength(0);
  });

  it('camera refused: said in plain words; closing goes back to the sheet and its search', async () => {
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    const r = renderAt('/a/inventaire/ajustements');
    await r.user.click(await screen.findByRole('link', { name: 'Nouveau' }, SLOW));
    await r.user.selectOptions(await screen.findByRole('combobox', { name: 'Emplacement' }), 'Dépôt principal');
    await r.user.click(screen.getByRole('button', { name: 'Commencer le comptage' }));
    await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris$/ });
    await r.user.click(screen.getByRole('button', { name: SCAN_BUTTON }));
    const sheet = await screen.findByRole('dialog', { name: 'Scanner pour compter' });
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('La caméra est refusée');
    await r.user.click(within(sheet).getByRole('button', { name: 'Fermer le scanner' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Chercher un produit ou un code-barres' })).toBeInTheDocument();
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
    await r.user.click(screen.getByRole('button', { name: 'Commencer le comptage' }));
    await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris$/ });
    expect(screen.queryByRole('button', { name: SCAN_BUTTON })).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Chercher un produit ou un code-barres' })).toBeInTheDocument();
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

describe('while the device list is read', () => {
  it('keeps the button\'s place, marked busy, then draws the button there', async () => {
    let answer: (list: { kind: string }[]) => void = () => {};
    const enumerateDevices = vi.fn(() => new Promise<{ kind: string }[]>((resolve) => { answer = resolve; }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, enumerateDevices } });
    renderAt('/a/inventaire/interne/new');
    await waitFor(() => expect(document.querySelector('.o-scan__open--wait[aria-busy="true"]')).not.toBeNull(), SLOW);
    expect(screen.queryByRole('button', { name: SCAN_BUTTON })).toBeNull();
    await waitFor(() => expect(enumerateDevices).toHaveBeenCalled());
    act(() => answer([{ kind: 'videoinput' }]));
    expect(await screen.findByRole('button', { name: SCAN_BUTTON }, SLOW)).toBeInTheDocument();
    expect(document.querySelector('.o-scan__open--wait')).toBeNull();
  });
});

describe('camera scan on a transfer and on a delivery being picked', () => {
  it('a new transfer: the empty line takes the item, a carton adds 12 pieces', async () => {
    const r = renderAt('/a/inventaire/interne/new');
    await r.user.click(await screen.findByRole('button', { name: SCAN_BUTTON }, SLOW));
    const sheet = await screen.findByRole('dialog', { name: 'Scanner le transfert' });
    await within(sheet).findByText('Visez le code-barres avec la caméra.');
    reader.codes.push(CARTON_CODE);
    await said(sheet, 'Carreau 60x60 gris · nouveau total : 12 Unités');
    reader.codes.push(PIECE_CODE);
    await said(sheet, 'Carreau 60x60 gris · nouveau total : 13 Unités');
    await r.user.click(within(sheet).getByRole('button', { name: 'Terminé' }));
    expect(screen.getByRole('textbox', { name: 'Quantité 1' })).toHaveValue('13');
    expect(screen.queryByRole('textbox', { name: 'Quantité 2' })).toBeNull();
  });

  it('review S2-3: a transfer line whose lot was chosen: the scan drops it and says to choose it again', () => {
    const line = { key: 't1', item: { value: invItemId(1), label: 'Carreau 60x60 gris' }, qty: '2', batch: 'lot-1', batchNumber: 'L-001', unitCode: 'Unité', fromLocationId: null };
    const hit = { code: PIECE_CODE, itemId: invItemId(1), itemCode: 'IT-0101', itemName: 'Carreau 60x60 gris', unitId: 'u1', unitCode: 'Unité', factor: 1, baseUnitId: 'u1', baseUnitCode: 'Unité', factors: { u1: 1 } };
    const out = transferScan([line], hit, 1);
    expect(out.lines[0]).toMatchObject({ qty: '3', batch: null });
    expect(bidiParts(out.text).map((p) => p.text).join('')).toBe('Carreau 60x60 gris · nouveau total : 3 Unités · rechoisissez le lot sur la ligne');
    const plain = transferScan([{ ...line, batch: null }], hit, 1);
    expect(bidiParts(plain.text).map((p) => p.text).join('')).toBe('Carreau 60x60 gris · nouveau total : 3 Unités');
  });

  it('a draft delivery: each scan ticks its line on this phone, "trop" over the line, an item not on the note is said', async () => {
    const r = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`, { permissions: [...KEEPER, 'sales.view', 'sales.manage', 'sales.post'] });
    await r.user.click(await screen.findByRole('button', { name: SCAN_BUTTON }, SLOW));
    const sheet = await screen.findByRole('dialog', { name: 'Scanner la préparation' });
    await within(sheet).findByText('Visez le code-barres avec la caméra.');
    // the Carreau line holds 40 pieces: 3 cartons = 36, a 4th = 48, over
    for (const n of [12, 24, 36]) {
      reader.codes.push(CARTON_CODE);
      await said(sheet, `Carreau 60x60 gris · préparé : ${n} / 40 Unité`);
      await new Promise((ok) => setTimeout(ok, 1600));
    }
    reader.codes.push(CARTON_CODE);
    await said(sheet, 'Carreau 60x60 gris · trop : 48 / 40 Unité');
    reader.codes.push(SCAN_CEMENT_CODE);
    await said(sheet, "Ciment CPJ 45 n'est pas sur ce bon de livraison.");
    await r.user.click(within(sheet).getByRole('button', { name: 'Terminé' }));
    expect(screen.getByText('Lignes complètes : 0 / 2')).toBeInTheDocument();
    // nothing is written for a note's lines
    expect(r.calls('deliveries.set_location')).toHaveLength(0);
  }, 60_000);
});

describe('camera scan on a receipt and on the stock list', () => {
  it('a new receipt: the empty line takes the item, a carton adds 12 on it', async () => {
    const r = renderAt('/a/inventaire/receptions/new');
    await r.user.click(await screen.findByRole('button', { name: SCAN_BUTTON }, SLOW));
    const sheet = await screen.findByRole('dialog', { name: 'Scanner la réception' });
    await within(sheet).findByText('Visez le code-barres avec la caméra.');
    reader.codes.push(PIECE_CODE);
    await said(sheet, 'Carreau 60x60 gris · nouveau total : 1 Unité');
    reader.codes.push(CARTON_CODE);
    await said(sheet, 'Carreau 60x60 gris · nouveau total : 13 Unités');
    await r.user.click(within(sheet).getByRole('button', { name: 'Terminé' }));
    expect(screen.getByRole('textbox', { name: 'Quantité 1' })).toHaveValue('13');
    expect(screen.queryByRole('textbox', { name: 'Quantité 2' })).toBeNull();
  });

  it('the stock list: a scan fills the search and opens the item', async () => {
    const r = renderAt('/a/inventaire/stock');
    await r.user.click(await screen.findByRole('button', { name: SCAN_BUTTON }, SLOW));
    const sheet = await screen.findByRole('dialog', { name: 'Scanner un produit' });
    await within(sheet).findByText('Visez le code-barres avec la caméra.');
    reader.codes.push(PIECE_CODE);
    await waitFor(() => expect(r.router.state.location.pathname).toBe(`/a/inventaire/stock/${invItemId(1)}`));
    expect(r.router.state.location.state).toMatchObject({ from: `/a/inventaire/stock?f=&q=all%3A${PIECE_CODE}` });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Scanner un produit' })).toBeNull());
    expect(track.stop).toHaveBeenCalled();
  });
});
