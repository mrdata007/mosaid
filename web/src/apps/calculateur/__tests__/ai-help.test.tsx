// Calculateur › Mosaid IA (phase 4a): the three helps, the proposal review line by line, the price list review (old price ->
// printed price, the price typed by the person), the words of every refusal in French and Arabic, and the brand rule
// (« Mosaid IA » stays in Latin letters in the Arabic text, never transliterated; never « Said »).
import { tendersList, tenderLinesToCalc, calcAiAcceptPrices, calcAiDecide, calcAiDrafts, calcAiState, calcAiOldPrices, calcAiReject, calcCreate, calcGet, calcHome, calcSave, driveDocumentsGet, type CalcAiDraft } from '@erp/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../i18n/ar/calc.json';
import fr from '../../../i18n/fr/calc.json';
import '../../../i18n';
import '../../../i18n/ns/calc';
import { CalcAiHelp, CREATED_REVISION, dhToCentimes } from '../ai-help';

const callOp = vi.fn();
const post = vi.fn();
const reads = new Map<string, unknown>();
vi.mock('../../../api/query', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../api/query')>();
  return {
    ...real,
    useApiClient: () => ({ callOp }),
    useOp: (op: { name: string }, input: unknown, opts?: { enabled?: boolean }) => {
      const data = opts?.enabled === false ? undefined : reads.get(`${op.name}:${JSON.stringify(input)}`) ?? reads.get(op.name);
      return { data, isPending: data === undefined && opts?.enabled !== false, isError: false, error: null, refetch: vi.fn() };
    },
  };
});
vi.mock('../../../auth/session', () => ({ useSession: () => ({ transport: { post } }) }));

const draft = (payload: CalcAiDraft['payload'], o: Partial<CalcAiDraft> = {}): CalcAiDraft => ({
  id: '11111111-1111-4111-8111-111111111111', kind: payload.task === 'prices' ? 'calc_prices' : 'calc_lines', status: 'proposed', payload,
  createdAtLocal: '2026-12-05 10:00', createdByName: 'Test', decidedAtLocal: null, resultId: null, rejectReason: null, documentName: null, ...o,
});
const suggest = draft({ task: 'suggest', templateKey: 'charpente_metallique', title: 'Hangar 20 x 40', flags: [], lines: [{ key: 'longueur', label: 'Longueur', unit: 'm', qty: '40' }, { key: 'largeur', label: 'Largeur', unit: 'm', qty: '20' }] });
const prices = draft({
  task: 'prices', documentId: '22222222-2222-4222-8222-222222222222', supplier: 'Quincaillerie Test', listDate: '2026-12-05', flags: [],
  rows: [{ ref: 'CIM-35', designation: 'Ciment CPJ 35', unit: 'sac', unitCostCentimes: 6850, vatRateBp: 2000, page: 1, box: [60, 100, 940, 140] }, { ref: null, designation: 'Fer 8 mm', unit: 'barre', unitCostCentimes: 123450, vatRateBp: null, page: 2, box: null }],
});

function show() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <CalcAiHelp />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  callOp.mockReset();
  post.mockReset();
  reads.clear();
  reads.set(calcAiState.name, { suggest: true, bordereau: true, prices: true });
  reads.set(calcAiDrafts.name, []);
  reads.set(calcHome.name, { templates: [{ key: 'charpente_metallique', name: { fr: 'Charpente métallique', ar: 'هيكل معدني' } }], recent: [] });
});
afterEach(() => cleanup());

describe('the three helps', () => {
  it('only the helps that are ON and allowed are offered (calc_ai.state); nothing on and nothing waiting: no box, one quiet line', () => {
    reads.set(calcAiState.name, { suggest: true, bordereau: true, prices: false });
    show();
    // front door: « Décrire le travail » is the box itself (always open), the two others are entries under it
    expect(screen.getByRole('textbox', { name: 'Décrivez le travail' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lire un bordereau' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lire une liste de prix' })).toBeNull();
    expect(screen.getByText('Modèle et mesures, pas les prix.')).toBeTruthy();
    cleanup();
    reads.set(calcAiState.name, { suggest: false, bordereau: false, prices: false });
    show();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Mosaid IA non activée.')).toBeTruthy();
    cleanup();
    // everything off but a proposal is waiting: it can still be decided
    reads.set(calcAiDrafts.name, [suggest]);
    show();
    expect(screen.queryByRole('textbox', { name: 'Décrivez le travail' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Refuser' })).toBeTruthy();
  });

  it('suggest: the description goes to the route with one event id, kept on a retry; a refusal is said in words', async () => {
    post.mockResolvedValue({ status: 409, body: { code: 'ai_disabled' } });
    show();
    const run = screen.getByRole('button', { name: 'Préparer le calcul' }) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    await userEvent.type(screen.getByRole('textbox'), 'Hangar de 20 m sur 40 m');
    await userEvent.click(run);
    expect((await screen.findByRole('alert')).textContent).toMatch(/pas activée pour votre société/);
    await userEvent.click(run);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    const [path, body1] = post.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe('/v1/ai/calc-run');
    expect(body1).toMatchObject({ task: 'suggest', description: 'Hangar de 20 m sur 40 m' });
    expect(Object.keys(body1).sort()).toEqual(['clientEventId', 'description', 'task']);
    expect((post.mock.calls[1] as [string, Record<string, unknown>])[1].clientEventId).toBe(body1.clientEventId);
  });

  it('an unusable answer (echec) is said with its reason', async () => {
    post.mockResolvedValue({ status: 200, body: { runId: '33333333-3333-4333-8333-333333333333', status: 'echec', draftId: null, errorCode: 'bad_answer', replay: false } });
    show();
    await userEvent.type(screen.getByRole('textbox'), 'Un mur');
    await userEvent.click(screen.getByRole('button', { name: 'Préparer le calcul' }));
    expect((await screen.findByRole('alert')).textContent).toBe("Mosaid IA n'a rien pu proposer : la réponse était inutilisable");
    // S2: a finished (failed) run is not replayed: the next click is a new run with a new event id
    await userEvent.click(screen.getByRole('button', { name: 'Préparer le calcul' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect((post.mock.calls[1] as [string, { clientEventId: string }])[1].clientEventId).not.toBe((post.mock.calls[0] as [string, { clientEventId: string }])[1].clientEventId);
  });
});

describe('a proposal, line by line', () => {
  it('suggest: every line is a checkbox; only the kept ones are applied, through calc.create / calc.save, then the proposal is closed', async () => {
    reads.set(calcAiDrafts.name, [suggest]);
    callOp.mockImplementation(async (op: { name: string }) =>
      op === calcCreate ? { id: 'e1' } : op === calcGet ? { id: 'e1', revision: CREATED_REVISION, sections: [] } : op === calcSave ? { revision: 4 } : { ok: true },
    );
    show();
    expect(screen.getByText('Modèle proposé : Charpente métallique')).toBeTruthy();
    expect(screen.getByText('Hangar 20 x 40')).toBeTruthy();
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    await userEvent.click(boxes[1]!); // the person drops « Largeur »
    expect(screen.getByText('1 sur 2 lignes gardées')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Appliquer les lignes cochées' }));
    await waitFor(() => expect(callOp).toHaveBeenCalledWith(calcAiDecide, { id: suggest.id, resultId: 'e1', accepted: 1 }));
    // the draft id is the creation's event (applied twice = the same calculation), the patch has the kept answer only and no money
    expect(callOp).toHaveBeenCalledWith(calcCreate, expect.objectContaining({ clientEventId: suggest.id, templateKey: 'charpente_metallique' }));
    const save = callOp.mock.calls.find((c) => c[0] === calcSave)![1] as { patch: { variables: { key: string; value: string }[] } };
    expect(save.patch.variables).toEqual([{ key: 'longueur', value: '40' }]);
    expect(JSON.stringify(save.patch)).not.toMatch(/cost|price|rate|margin/i);
  });

  it('M5: a second click after a lost answer (the calculation is no longer as created) sends no second save and still closes the proposal', async () => {
    reads.set(calcAiDrafts.name, [suggest]);
    callOp.mockImplementation(async (op: { name: string }) =>
      op === calcCreate ? { id: 'e1' } : op === calcGet ? { id: 'e1', revision: CREATED_REVISION + 1, sections: [] } : { ok: true },
    );
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Appliquer les lignes cochées' }));
    await waitFor(() => expect(callOp).toHaveBeenCalledWith(calcAiDecide, { id: suggest.id, resultId: 'e1', accepted: 2 }));
    expect(callOp.mock.calls.some((c) => c[0] === calcSave)).toBe(false);
  });

  it('M6: a template-only suggestion shows « Utiliser ce modèle » and no 0 of 0 count; it creates the calculation, saves nothing, closes with 0', async () => {
    const empty = draft({ task: 'suggest', templateKey: 'charpente_metallique', title: 'Hangar', flags: [], lines: [] });
    reads.set(calcAiDrafts.name, [empty]);
    callOp.mockImplementation(async (op: { name: string }) => (op === calcCreate ? { id: 'e1' } : op === calcGet ? { id: 'e1', revision: CREATED_REVISION, sections: [] } : { ok: true }));
    show();
    expect(screen.getByText("Aucune quantité trouvée : le modèle s'ouvre vide.")).toBeTruthy();
    expect(screen.queryByText(/0 sur 0/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Utiliser ce modèle' }));
    await waitFor(() => expect(callOp).toHaveBeenCalledWith(calcAiDecide, { id: empty.id, resultId: 'e1', accepted: 0 }));
    expect(callOp.mock.calls.some((c) => c[0] === calcSave)).toBe(false);
  });

  it('bordereau: the proposal is about the sections of the linked calculation; kept lines go through calc.save by section id, then it closes', async () => {
    const S1 = '55555555-5555-4555-8555-555555555551';
    const S2 = '55555555-5555-4555-8555-555555555552';
    const EST = '66666666-6666-4666-8666-666666666666';
    const b = draft({ task: 'bordereau', tenderId: '44444444-4444-4444-8444-444444444444', estimateId: EST, from: 0, groups: [{ title: 'Fondations' }], flags: [],
      lines: [{ section: S1, group: 0, label: 'Béton', qty: '5', qtyGuessed: true, was: 'Lot · Béton de fondation' }, { section: S2, group: 0, label: null, qty: null, qtyGuessed: false, was: 'Lot · Semelles' }] });
    reads.set(calcAiDrafts.name, [b]);
    const sec = (id: string, title: string, position: number, qty: string) => ({ id, groupId: null, position, title, mode: 'per_unit', priceNo: '1', unit: 'm3', qty });
    const est = { id: EST, revision: 4, groups: [], sections: [sec(S1, 'Lot · Béton de fondation', 1, '0.000'), sec(S2, 'Lot · Semelles', 2, '8.000')] };
    reads.set(`${calcGet.name}:${JSON.stringify({ id: EST })}`, est);
    callOp.mockImplementation(async (op: { name: string }) => (op === calcGet ? est : { revision: 5, ok: true }));
    show();
    expect(screen.getAllByText('à vérifier')).toHaveLength(1);
    expect(screen.getByText('Lot · Béton de fondation')).toBeTruthy();
    expect(screen.getByText('(titre inchangé)')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Appliquer les lignes cochées' }));
    await waitFor(() => expect(callOp).toHaveBeenCalledWith(calcAiDecide, { id: b.id, resultId: EST, accepted: 2 }));
    expect(callOp.mock.calls.some((c) => c[0] === calcCreate)).toBe(false); // no new calculation: the linked one is used
    const save = callOp.mock.calls.find((c) => c[0] === calcSave)![1] as { id: string; revision: number; patch: { groups: { upsert: unknown[] }; sections: { upsert: { id: string; title: string; qty: string | null; groupId: string | null }[]; remove: string[] } } };
    expect([save.id, save.revision]).toEqual([EST, 4]);
    expect(save.patch.sections.remove).toEqual([]);
    expect(save.patch.sections.upsert.map((x) => [x.id, x.title, x.qty])).toEqual([[S1, 'Béton', '5'], [S2, 'Lot · Semelles', '8.000']]);
    expect(save.patch.groups.upsert).toHaveLength(1);
  });

  it('bordereau: « Lire un bordereau » first makes (or finds) the calculation linked to the tender, then runs the help', async () => {
    reads.set(tendersList.name, { rows: [{ id: '77777777-7777-4777-8777-777777777777', reference: 'AO 1', object: 'Ecole' }] });
    post.mockResolvedValue({ status: 200, body: { runId: '33333333-3333-4333-8333-333333333333', status: 'propose', draftId: '11111111-1111-4111-8111-111111111111', errorCode: null, replay: false } });
    callOp.mockResolvedValue({ id: 'e1' });
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Lire un bordereau' }));
    await userEvent.selectOptions(screen.getByRole('combobox'), '77777777-7777-4777-8777-777777777777');
    await userEvent.click(screen.getByRole('button', { name: 'Lire le bordereau' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(callOp).toHaveBeenCalledWith(tenderLinesToCalc, { tenderId: '77777777-7777-4777-8777-777777777777' });
    expect(callOp.mock.invocationCallOrder[0]!).toBeLessThan(post.mock.invocationCallOrder[0]!);
  });

  it('B3: a person who may not make the base (forbidden_role from tender_lines.to_calc) still goes on to the run; not_found has its own sentence', async () => {
    reads.set(tendersList.name, { rows: [{ id: '77777777-7777-4777-8777-777777777777', reference: 'AO 1', object: 'Ecole' }] });
    const { ApiFailure } = await import('../../../api/errors');
    callOp.mockRejectedValue(new ApiFailure(403, 'forbidden_role'));
    post.mockResolvedValue({ status: 404, body: { code: 'not_found' } });
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Lire un bordereau' }));
    await userEvent.selectOptions(screen.getByRole('combobox'), '77777777-7777-4777-8777-777777777777');
    await userEvent.click(screen.getByRole('button', { name: 'Lire le bordereau' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Le gérant doit d'abord ouvrir le calcul/);
    expect(post).toHaveBeenCalledTimes(1); // the run was reached
  });

  it('B5: a title the person changed since the proposal is never overwritten; one still equal to the one the proposal saw (was) takes the label', async () => {
    const S1 = '55555555-5555-4555-8555-555555555551';
    const S2 = '55555555-5555-4555-8555-555555555552';
    const EST = '66666666-6666-4666-8666-666666666666';
    const b = draft({ task: 'bordereau', tenderId: '44444444-4444-4444-8444-444444444444', estimateId: EST, from: 0, groups: [], flags: [],
      lines: [{ section: S1, group: null, label: 'Nouveau 1', qty: null, qtyGuessed: false, was: 'Titre 1' }, { section: S2, group: null, label: 'Nouveau 2', qty: null, qtyGuessed: false, was: 'Titre 2' }] });
    reads.set(calcAiDrafts.name, [b]);
    const sec = (id: string, title: string, position: number) => ({ id, groupId: null, position, title, mode: 'per_unit', priceNo: null, unit: null, qty: '1.000' });
    const est = { id: EST, revision: 9, groups: [], sections: [sec(S1, 'Titre 1', 1), sec(S2, 'Mon propre titre', 2)] };
    reads.set(`${calcGet.name}:${JSON.stringify({ id: EST })}`, est);
    callOp.mockImplementation(async (op: { name: string }) => (op === calcGet ? est : { revision: 10, ok: true }));
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Appliquer les lignes cochées' }));
    await waitFor(() => expect(callOp).toHaveBeenCalledWith(calcAiDecide, expect.anything()));
    const save = callOp.mock.calls.find((c) => c[0] === calcSave)![1] as { patch: { sections: { upsert: { id: string; title: string }[] } } };
    expect(save.patch.sections.upsert.map((x) => [x.id, x.title])).toEqual([[S1, 'Nouveau 1'], [S2, 'Mon propre titre']]);
  });

  it('S4: a guessed quantity is marked « à vérifier »', () => {
    reads.set(calcGet.name, { id: 'x', revision: 1, groups: [], sections: [] });
    const b = draft({ task: 'bordereau', tenderId: '44444444-4444-4444-8444-444444444444', estimateId: '66666666-6666-4666-8666-666666666666', from: 0, groups: [], flags: [], lines: [{ section: '55555555-5555-4555-8555-555555555551', group: null, label: 'Poste', qty: '5', qtyGuessed: true, was: 'Poste' }, { section: '55555555-5555-4555-8555-555555555552', group: null, label: 'Autre', qty: null, qtyGuessed: false, was: 'Autre' }] });
    reads.set(calcAiDrafts.name, [b]);
    show();
    expect(screen.getAllByText('à vérifier')).toHaveLength(1);
  });

  it('refusing closes the proposal without applying anything', async () => {
    reads.set(calcAiDrafts.name, [suggest]);
    callOp.mockResolvedValue({ ok: true });
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(callOp).toHaveBeenCalledWith(calcAiReject, { id: suggest.id, reason: null }));
    expect(callOp.mock.calls.map((c) => (c[0] as { name: string }).name)).toEqual([calcAiReject.name]);
  });

  it('no proposal: no empty « Propositions » block (front door spec 0.1: shown only when one is waiting)', () => {
    show();
    expect(screen.queryByRole('heading', { name: 'Propositions de Mosaid IA' })).toBeNull();
    expect(screen.queryByText('Aucune proposition en attente.')).toBeNull();
    cleanup();
    reads.set(calcAiDrafts.name, [suggest]);
    show();
    expect(screen.getByRole('heading', { name: 'Propositions de Mosaid IA' })).toBeTruthy();
  });
});

describe('a supplier price list', () => {
  it('shows old price -> printed price per row; the person corrects a price; only kept rows are sent, in centimes', async () => {
    reads.set(calcAiDrafts.name, [prices]);
    reads.set(driveDocumentsGet.name, { id: prices.payload.task === 'prices' ? prices.payload.documentId : '', fileId: 'f1', mime: 'image/png' });
    reads.set(calcAiOldPrices.name, [{ costCentimes: 6500, listDate: '2026-06-01' }, null]);
    callOp.mockResolvedValue({ listId: 'l1', created: 1, updated: 0, same: 0 });
    show();
    expect(screen.getByText('Liste de prix : Quincaillerie Test')).toBeTruthy();
    expect(screen.getByText(/Ancien prix : .*65.*\(2026-06-01\)/)).toBeTruthy();
    expect(screen.getByText('nouveau')).toBeTruthy();
    expect(screen.getByText('page 2')).toBeTruthy(); // no box: the page number
    expect(screen.getByRole('img', { name: 'Extrait du document' })).toBeTruthy(); // photo with a box: the crop
    const price = screen.getAllByLabelText('Prix imprimé (HT)') as HTMLInputElement[];
    expect(price.map((i) => i.value)).toEqual(['68.50', '1234.50']);
    // M4: the VAT rate the model read is shown on each row (never saved unseen)
    expect(screen.getByText('TVA 20 %')).toBeTruthy();
    expect(screen.getByText('TVA non lue')).toBeTruthy();
    await userEvent.click(screen.getAllByRole('checkbox')[1]!); // drop « Fer 8 mm »
    await userEvent.clear(price[0]!);
    await userEvent.type(price[0]!, '69,00');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les lignes cochées' }));
    await waitFor(() => expect(callOp).toHaveBeenCalledWith(calcAiAcceptPrices, expect.anything()));
    expect(callOp.mock.calls.find((c) => c[0] === calcAiAcceptPrices)![1]).toEqual({
      id: prices.id, supplier: 'Quincaillerie Test', listDate: '2026-12-05', basis: 'ht',
      rows: [{ idx: 0, ref: 'CIM-35', designation: 'Ciment CPJ 35', unit: 'sac', unitCostCentimes: 6900, vatRateBp: 2000 }],
    });
    expect((await screen.findByRole('status')).textContent).toMatch(/1 nouvelles/);
  });

  it('C: prices printed TTC: the choice is sent; a kept row with no VAT read blocks the save with a worded error', async () => {
    reads.set(calcAiDrafts.name, [prices]);
    reads.set(driveDocumentsGet.name, { fileId: 'f1', mime: 'application/pdf' });
    callOp.mockResolvedValue({ listId: 'l1', created: 1, updated: 0, same: 0 });
    show();
    await userEvent.click(screen.getByRole('radio', { name: 'Prix imprimés TTC' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/TVA non lue/);
    expect((screen.getByRole('button', { name: 'Enregistrer les lignes cochées' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getAllByRole('checkbox')[1]!); // drop the row with no VAT
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les lignes cochées' }));
    await waitFor(() => expect(callOp).toHaveBeenCalledWith(calcAiAcceptPrices, expect.objectContaining({ basis: 'ttc' })));
  });

  it('a mistyped date of the list saves nothing, with the cursor in the box; corrected, that date is sent', async () => {
    reads.set(calcAiDrafts.name, [prices]);
    reads.set(driveDocumentsGet.name, { fileId: 'f1', mime: 'application/pdf' });
    callOp.mockResolvedValue({ listId: 'l1', created: 2, updated: 0, same: 0 });
    show();
    const day = screen.getByLabelText('Date de la liste');
    await userEvent.clear(day);
    await userEvent.type(day, '31/11/2026');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les lignes cochées' }));
    expect(day).toHaveFocus();
    expect(callOp).not.toHaveBeenCalledWith(calcAiAcceptPrices, expect.anything());
    await userEvent.clear(day);
    await userEvent.type(day, '30/11/2026');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les lignes cochées' }));
    await waitFor(() => expect(callOp).toHaveBeenCalledWith(calcAiAcceptPrices, expect.objectContaining({ listDate: '2026-11-30' })));
  });

  it('a price that is not a number blocks the save (nothing is guessed)', async () => {
    reads.set(calcAiDrafts.name, [prices]);
    reads.set(driveDocumentsGet.name, { fileId: 'f1', mime: 'application/pdf' });
    show();
    const price = screen.getAllByLabelText('Prix imprimé (HT)') as HTMLInputElement[];
    await userEvent.clear(price[0]!);
    await userEvent.type(price[0]!, 'abc');
    expect((screen.getByRole('button', { name: 'Enregistrer les lignes cochées' }) as HTMLButtonElement).disabled).toBe(true);
    expect(dhToCentimes('68,5')).toBe(6850);
    expect(dhToCentimes('1 234.50')).toBe(123450);
    expect(dhToCentimes('abc')).toBeNull();
    expect(dhToCentimes('-5')).toBeNull();
  });
});

describe('words: French and Arabic', () => {
  const flat = (o: unknown, p = ''): [string, string][] =>
    Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => (typeof v === 'object' && v !== null ? flat(v, `${p}${k}.`) : [[`${p}${k}`, String(v)] as [string, string]]));

  it('every French key has an Arabic one; Mosaid IA stays in Latin letters, never transliterated, never « Said »', () => {
    const f = flat(fr.ai);
    const a = new Map(flat(ar.ai));
    expect(f.map(([k]) => k).filter((k) => !a.has(k))).toEqual([]);
    for (const [k, v] of a) {
      expect([k, /[؀-ۿ]/.test(v) || !/[A-Za-zÀ-ÿ]{4,}/.test(v.replace(/Mosaid IA|PDF|\{\{\w+\}\}/g, ''))]).toEqual([k, true]);
      expect([k, /(^|[^A-Za-z])said([^A-Za-z]|$)|سعيد|سيد/i.test(v)]).toEqual([k, false]);
      // a transliteration of the brand in Arabic letters (موساييد / ميزايد / موصايد ...)
      expect([k, /موس[اأ]ي?[دذ]|ميز[اأ]يد|موصايد|مصايد/.test(v)]).toEqual([k, false]);
    }
    expect(ar.ai.title).toBe('Mosaid IA');
    for (const [k, v] of f) expect([k, /\bSaid\b/.test(v)]).toEqual([k, false]);
  });

  it('every refusal the screen can show has a sentence in both languages', () => {
    for (const code of ['ai_disabled', 'ai_budget_exceeded', 'ai_unavailable', 'pack_off', 'plan_upgrade_required', 'ai_data_not_accepted', 'vat_missing', 'forbidden_role', 'not_found', 'invalid_input', 'stale', 'calc_frozen', 'generic'])
      for (const l of [fr, ar]) expect([code, ((l.ai.errors as Record<string, string>)[code]?.length ?? 0) > 0]).toEqual([code, true]);
  });
});
