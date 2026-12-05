// Calculateur › Mosaid IA (phase 4a): the three helps, the proposal review line by line, the price list review (old price ->
// printed price, the price typed by the person), the words of every refusal in French and Arabic, and the brand rule
// (« Mosaid IA » stays in Latin letters in the Arabic text, never transliterated; never « Said »).
import { calcAiAcceptPrices, calcAiDecide, calcAiDrafts, calcAiOldPrices, calcAiReject, calcCreate, calcGet, calcHome, calcSave, driveDocumentsGet, type CalcAiDraft } from '@erp/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../i18n/ar/calc.json';
import fr from '../../../i18n/fr/calc.json';
import '../../../i18n';
import '../../../i18n/ns/calc';
import { CalcAiHelp, dhToCentimes } from '../ai-help';

const callOp = vi.fn();
const post = vi.fn();
const reads = new Map<string, unknown>();
let perms = new Set<string>(['calc.use', 'calc.templates']);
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
vi.mock('../../../shell/context', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../shell/context')>()), usePermissions: () => perms }));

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
  perms = new Set(['calc.use', 'calc.templates']);
  reads.set(calcAiDrafts.name, []);
  reads.set(calcHome.name, { templates: [{ key: 'charpente_metallique', name: { fr: 'Charpente métallique', ar: 'هيكل معدني' } }], recent: [] });
});
afterEach(() => cleanup());

describe('the three helps', () => {
  it('a calc.use person sees two helps; the price list reading needs calc.templates', () => {
    perms = new Set(['calc.use']);
    show();
    expect(screen.getByRole('button', { name: 'Décrire le travail' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lire un bordereau' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lire une liste de prix' })).toBeNull();
    cleanup();
    perms = new Set(['calc.use', 'calc.templates']);
    show();
    expect(screen.getByRole('button', { name: 'Lire une liste de prix' })).toBeTruthy();
    expect(screen.getByText(/ne donne jamais un prix/)).toBeTruthy();
  });

  it('suggest: the description goes to the route with one event id, kept on a retry; a refusal is said in words', async () => {
    post.mockResolvedValue({ status: 409, body: { code: 'ai_disabled' } });
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Décrire le travail' }));
    const run = screen.getByRole('button', { name: 'Proposer un modèle' }) as HTMLButtonElement;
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
    await userEvent.click(screen.getByRole('button', { name: 'Décrire le travail' }));
    await userEvent.type(screen.getByRole('textbox'), 'Un mur');
    await userEvent.click(screen.getByRole('button', { name: 'Proposer un modèle' }));
    expect((await screen.findByRole('alert')).textContent).toBe("Mosaid IA n'a rien pu proposer : la réponse était inutilisable");
  });
});

describe('a proposal, line by line', () => {
  it('suggest: every line is a checkbox; only the kept ones are applied, through calc.create / calc.save, then the proposal is closed', async () => {
    reads.set(calcAiDrafts.name, [suggest]);
    callOp.mockImplementation(async (op: { name: string }) =>
      op === calcCreate ? { id: 'e1' } : op === calcGet ? { id: 'e1', revision: 3, sections: [] } : op === calcSave ? { revision: 4 } : { ok: true },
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

  it('refusing closes the proposal without applying anything', async () => {
    reads.set(calcAiDrafts.name, [suggest]);
    callOp.mockResolvedValue({ ok: true });
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(callOp).toHaveBeenCalledWith(calcAiReject, { id: suggest.id, reason: null }));
    expect(callOp.mock.calls.map((c) => (c[0] as { name: string }).name)).toEqual([calcAiReject.name]);
  });

  it('no proposal: says so', () => {
    show();
    expect(screen.getByText('Aucune proposition en attente.')).toBeTruthy();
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
    await userEvent.click(screen.getAllByRole('checkbox')[1]!); // drop « Fer 8 mm »
    await userEvent.clear(price[0]!);
    await userEvent.type(price[0]!, '69,00');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les lignes cochées' }));
    await waitFor(() => expect(callOp).toHaveBeenCalledWith(calcAiAcceptPrices, expect.anything()));
    expect(callOp.mock.calls.find((c) => c[0] === calcAiAcceptPrices)![1]).toEqual({
      id: prices.id, supplier: 'Quincaillerie Test', listDate: '2026-12-05',
      rows: [{ idx: 0, ref: 'CIM-35', designation: 'Ciment CPJ 35', unit: 'sac', unitCostCentimes: 6900, vatRateBp: 2000 }],
    });
    expect((await screen.findByRole('status')).textContent).toMatch(/1 nouvelles/);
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
    for (const code of ['ai_disabled', 'ai_budget_exceeded', 'ai_unavailable', 'pack_off', 'plan_upgrade_required', 'ai_data_not_accepted', 'forbidden_role', 'not_found', 'invalid_input', 'stale', 'calc_frozen', 'generic'])
      for (const l of [fr, ar]) expect([code, ((l.ai.errors as Record<string, string>)[code]?.length ?? 0) > 0]).toEqual([code, true]);
  });
});
