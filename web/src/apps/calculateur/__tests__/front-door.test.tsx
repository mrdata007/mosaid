// Calculateur home, the Mosaid IA front door (2026-12-14, spec 2026-12-14-calculateur-simple-ia section 0): the box
// « Décrivez le travail » first where calc_ai.state offers it, else « Nouveau devis à la main » as the big primary action; the
// states where Mosaid IA cannot help (switch off / role, state unreadable, still loading, month's limit, no model, conditions not
// accepted, a failed run, no connection), each with one line and the manual path primary; the arrivals that open the models;
// French and Arabic.
import { calcAiDrafts, calcAiState, calcHome } from '@erp/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import ar from '../../../i18n/ar/calc.json';
import fr from '../../../i18n/fr/calc.json';
import { setLanguage } from '../../../i18n';
import '../../../i18n/ns/calc';
import { Home } from '../page';

const post = vi.fn();
const reads = new Map<string, unknown>();
const errors = new Map<string, unknown>();
vi.mock('../../../api/query', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../api/query')>();
  return {
    ...real,
    useApiClient: () => ({ callOp: vi.fn() }),
    useOp: (op: { name: string }, _input: unknown, opts?: { enabled?: boolean }) => {
      const error = errors.get(op.name) ?? null;
      const data = opts?.enabled === false || error ? undefined : reads.get(op.name);
      return { data, isPending: data === undefined && error === null && opts?.enabled !== false, isError: error !== null, error, refetch: vi.fn() };
    },
  };
});
vi.mock('../../../auth/session', () => ({ useSession: () => ({ transport: { post } }) }));
// the AI window (ai_data wall): by default the feature runs; a test may hold the click as the window would
const gate = { hold: false, held: 0 };
vi.mock('../../../terms/ai-gate', () => ({
  useAiGate: () => (run: () => void) => {
    if (gate.hold) gate.held += 1;
    else run();
  },
}));

const HOME = {
  orderedBy: 'none',
  recent: [],
  templates: [{ id: 'f0000000-0000-4000-8000-000000000001', key: 'libre', version: 1, name: { fr: 'Calcul libre', ar: 'حساب حر' }, description: null, picture: 'libre', industries: ['commun'], shipped: true, rank: 'free' }],
};

let client: QueryClient;
function tree(state?: object) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[{ pathname: '/a/calculateur/calculs', state: state ?? null }]}>
        <Home />
      </MemoryRouter>
    </QueryClientProvider>
  );
}
const show = (state?: object) => render(tree(state));
const manual = (name = 'Nouveau devis à la main') => screen.getByRole('button', { name }) as HTMLButtonElement;
const primary = (el: HTMLElement) => el.classList.contains('o-btn--primary');
const box = () => screen.queryByRole('textbox', { name: 'Décrivez le travail' }) as HTMLTextAreaElement | null;
const go = () => screen.getByRole('button', { name: 'Préparer le calcul' }) as HTMLButtonElement;
function setOnline(on: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => on });
  act(() => {
    window.dispatchEvent(new Event(on ? 'online' : 'offline'));
  });
}
async function runAnswering(status: number, body: unknown) {
  post.mockResolvedValue({ status, body });
  await userEvent.type(box()!, 'Mur de clôture 40 m');
  await userEvent.click(go());
  await waitFor(() => expect(post).toHaveBeenCalled());
}

beforeEach(async () => {
  await setLanguage('fr');
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  post.mockReset();
  reads.clear();
  errors.clear();
  gate.hold = false;
  gate.held = 0;
  reads.set(calcHome.name, HOME);
  reads.set(calcAiDrafts.name, []);
  reads.set(calcAiState.name, { suggest: true, bordereau: false, prices: false });
});
afterEach(() => {
  cleanup();
  setOnline(true);
});

describe('front door: layout', () => {
  it('Mosaid IA on: the box comes first and is the primary action; the manual button is secondary, after it', () => {
    show();
    const text = box()!;
    expect(text).toBeTruthy();
    expect(text.placeholder).toBe('Mur de clôture 40 m, 2 m de haut, parpaing, enduit des deux côtés');
    expect(primary(go())).toBe(true);
    expect(primary(manual())).toBe(false);
    // order on the page: the box, then the manual button, then the recent calculations
    expect(text.compareDocumentPosition(manual()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(manual().compareDocumentPosition(screen.getByRole('heading', { name: 'Calculs récents' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // it gives a model and its measures, never a price
    expect(screen.getByText('Mosaid IA choisit le modèle et remplit les mesures. Les prix viennent de vos tarifs.')).toBeTruthy();
  });

  it('Mosaid IA off (switch off by default, or the role): no box, the manual button is the big primary action, one quiet line', () => {
    reads.set(calcAiState.name, { suggest: false, bordereau: false, prices: false });
    show();
    expect(box()).toBeNull();
    expect(primary(manual('Créer un devis'))).toBe(true);
    expect(manual('Créer un devis').classList.contains('o-calc-big')).toBe(true);
    expect(screen.getByText("Mosaid IA n'est pas activée pour ce module.")).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the manual button opens the same model choice as before (nothing created before a model is picked)', async () => {
    show();
    expect(manual().getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(manual());
    expect(manual().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Choisissez un modèle' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Calcul libre/ })).toBeTruthy();
  });

  it('the secondary entries follow calc_ai.state, one by one (nobody gains a help)', () => {
    reads.set(calcAiState.name, { suggest: true, bordereau: false, prices: true });
    show();
    expect(screen.queryByRole('button', { name: 'Lire un bordereau' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Lire une liste de prix' })).toBeTruthy();
    cleanup();
    reads.set(calcAiState.name, { suggest: true, bordereau: true, prices: false });
    show();
    expect(screen.getByRole('button', { name: 'Lire un bordereau' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lire une liste de prix' })).toBeNull();
  });

  it('arriving from Ventes or a CRM card still opens the models at once', () => {
    show({ calcNew: { customerId: null, customerName: 'Riad SARL', title: null, origin: 'ventes' } });
    expect(screen.getByRole('heading', { name: 'Choisissez un modèle' })).toBeTruthy();
    expect(manual().getAttribute('aria-expanded')).toBe('true');
  });
});

describe('front door: accessibility and sizes', () => {
  it('the field has a real <label for> (the heading words); the off heading is screen-reader only (o-sr-only)', () => {
    show();
    const label = document.querySelector('label[for="calc-door-text"]');
    expect(label?.textContent).toBe('Décrivez le travail');
    expect(box()!.id).toBe('calc-door-text');
    cleanup();
    reads.set(calcAiState.name, { suggest: false, bordereau: false, prices: false });
    show();
    expect(screen.getByRole('heading', { name: 'Commencer un calcul' }).classList.contains('o-sr-only')).toBe(true);
  });

  it('every door target is at least 44 px: one touch token, never under the app tap size, used by every sized rule', () => {
    const css = readFileSync(join(process.cwd(), 'src/apps/calculateur/ai-help.css'), 'utf8').replace(/\r\n/g, '\n');
    const door = css.slice(css.indexOf('/* The front door'));
    expect(door).toMatch(/--o-calc-touch: 44px;/);
    expect(door).toMatch(/--o-door-touch: max\(var\(--o-calc-touch\), var\(--mo-tap-min\)\);/);
    const sized = door.match(/min-block-size:[^;]+;/g) ?? [];
    expect(sized.length).toBeGreaterThan(0);
    for (const rule of sized) expect([rule, rule.includes('var(--o-door-touch)')]).toEqual([rule, true]);
    // the manual button when primary is .o-calc-big (calc.css: 56 px)
    expect(readFileSync(join(process.cwd(), 'src/apps/calculateur/calc.css'), 'utf8')).toMatch(/\.o-calc-big \{ min-block-size: 56px;/);
  });
});

describe('front door: when Mosaid IA cannot help', () => {
  it('calc_ai.state unreadable: no box, no error banner, the manual path is primary', () => {
    errors.set(calcAiState.name, new ApiFailure(500, 'internal'));
    show();
    expect(box()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(primary(manual('Créer un devis'))).toBe(true);
  });

  it('calc_ai.state still loading: a skeleton the size of the box, the manual button already usable', async () => {
    reads.delete(calcAiState.name);
    show();
    expect(box()).toBeNull();
    expect(document.querySelector('.o-calc-door__box [aria-busy="true"]')).toBeTruthy();
    expect(manual().disabled).toBe(false);
    await userEvent.click(manual());
    expect(screen.getByRole('heading', { name: 'Choisissez un modèle' })).toBeTruthy();
  });

  it('the month limit (ai_budget_exceeded): one polite line, manual primary, remembered for the session; the box stays usable (the next click is the real check)', async () => {
    show();
    await runAnswering(409, { code: 'ai_budget_exceeded' });
    expect((await screen.findByRole('status')).textContent).toBe('La limite IA du mois est atteinte.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box()!.disabled).toBe(false);
    expect(box()!.value).toBe('Mur de clôture 40 m');
    expect(go().disabled).toBe(false);
    expect(primary(go())).toBe(false);
    expect(primary(manual())).toBe(true);
    // next visit in the same session (same cache): starts in that state, without a click, box still usable
    cleanup();
    show();
    expect(screen.getByRole('status').textContent).toBe('La limite IA du mois est atteinte.');
    expect(box()!.disabled).toBe(false);
    expect(primary(manual())).toBe(true);
    // the limit was raised since: the next click succeeds and clears the memory
    post.mockResolvedValue({ status: 200, body: { runId: '33333333-3333-4333-8333-333333333333', status: 'propose', draftId: '44444444-4444-4444-8444-444444444444', errorCode: null, replay: false } });
    await userEvent.type(box()!, 'Mur');
    await userEvent.click(go());
    await waitFor(() => expect(screen.queryByText('La limite IA du mois est atteinte.')).toBeNull());
    expect(primary(manual())).toBe(false);
    expect(primary(go())).toBe(true);
    // a new session (the cache is cleared on sign-out / company change) starts clean too
    await runAnswering(409, { code: 'ai_budget_exceeded' });
    await screen.findByText('La limite IA du mois est atteinte.');
    cleanup();
    client.clear();
    show();
    expect(screen.queryByText('La limite IA du mois est atteinte.')).toBeNull();
    expect(primary(manual())).toBe(false);
  });

  it('no model on the server (ai_unavailable): one line, manual primary for the session; a later successful run clears it', async () => {
    show();
    await runAnswering(503, { code: 'ai_unavailable' });
    expect((await screen.findByRole('status')).textContent).toBe("Mosaid IA n'est pas disponible pour le moment.");
    expect(primary(manual())).toBe(true);
    expect(box()!.disabled).toBe(false);
    cleanup();
    show();
    expect(screen.getByRole('status').textContent).toBe("Mosaid IA n'est pas disponible pour le moment.");
    post.mockResolvedValue({ status: 200, body: { runId: '33333333-3333-4333-8333-333333333333', status: 'propose', draftId: '44444444-4444-4444-8444-444444444444', errorCode: null, replay: false } });
    await userEvent.type(box()!, 'Mur');
    await userEvent.click(go());
    await waitFor(() => expect(screen.queryByText("Mosaid IA n'est pas disponible pour le moment.")).toBeNull());
    expect(primary(manual())).toBe(false);
    expect(box()!.value).toBe('');
  });

  it('ai_data not accepted: the click goes through the AI window (useAiGate) first; if the server still refuses, one line and manual primary', async () => {
    gate.hold = true;
    show();
    await userEvent.type(box()!, 'Mur');
    await userEvent.click(go());
    expect(gate.held).toBe(1);
    expect(post).not.toHaveBeenCalled();
    gate.hold = false;
    post.mockResolvedValue({ status: 403, body: { code: 'ai_data_not_accepted' } });
    await userEvent.click(go());
    expect((await screen.findByRole('status')).textContent).toBe("Le gérant doit d'abord accepter les conditions de Mosaid IA.");
    expect(screen.queryByRole('alert')).toBeNull();
    expect(primary(manual())).toBe(true);
    expect(box()!.disabled).toBe(false);
  });

  it('a failed run (echec): its reason under the box, the manual button turns primary, the box stays to try again', async () => {
    show();
    await runAnswering(200, { runId: '33333333-3333-4333-8333-333333333333', status: 'echec', draftId: null, errorCode: 'model_timeout', replay: false });
    expect((await screen.findByRole('alert')).textContent).toBe("Mosaid IA n'a rien pu proposer : cela a pris trop de temps");
    expect(primary(manual())).toBe(true);
    expect(primary(go())).toBe(false);
    expect(go().disabled).toBe(false);
  });

  it('a refused call (ai_disabled, network): said in words, manual primary, never a spinner left', async () => {
    show();
    await runAnswering(409, { code: 'ai_disabled' });
    expect((await screen.findByRole('alert')).textContent).toMatch(/pas activée pour votre société/);
    expect(primary(manual())).toBe(true);
    expect(screen.queryByText(/Mosaid IA lit…/)).toBeNull();
  });

  it('offline: the box is greyed with its text kept, one line, manual primary; back online it comes back', async () => {
    show();
    await userEvent.type(box()!, 'Mur de clôture');
    setOnline(false);
    expect(box()!.disabled).toBe(true);
    expect(box()!.value).toBe('Mur de clôture');
    expect(screen.getByText('Pas de connexion : votre texte est gardé.')).toBeTruthy();
    expect(primary(manual())).toBe(true);
    setOnline(true);
    expect(box()!.disabled).toBe(false);
    expect(primary(manual())).toBe(false);
  });
});

describe('front door: the empty list says only what is on the page', () => {
  const AI_FR = 'Décrivez le travail à Mosaid IA, ou cliquez sur « Nouveau devis à la main » et choisissez un modèle.';
  const MANUAL_FR = 'Cliquez sur « Créer un devis » et choisissez un modèle.';
  const AI_AR = 'صف العمل لـ Mosaid IA، أو اضغط على «عرض سعر جديد يدويا» واختر نموذجا.';
  const MANUAL_AR = 'اضغط على «إنشاء عرض سعر» واختر نموذجا.';

  it('French: the box shown -> the Mosaid IA sentence; off, role, state error or still loading -> the manual one only', () => {
    show();
    expect(screen.getByText(AI_FR)).toBeTruthy();
    expect(screen.queryByText(MANUAL_FR)).toBeNull();
    for (const set of [
      () => reads.set(calcAiState.name, { suggest: false, bordereau: false, prices: true }),
      () => errors.set(calcAiState.name, new ApiFailure(403, 'forbidden_role')),
      () => reads.delete(calcAiState.name),
    ]) {
      cleanup();
      reads.set(calcAiState.name, { suggest: true, bordereau: false, prices: false });
      errors.clear();
      set();
      show();
      expect(screen.getByText(MANUAL_FR)).toBeTruthy();
      expect(screen.queryByText(/Mosaid IA, ou cliquez/)).toBeNull();
    }
  });

  it('Arabic: the same two sentences', async () => {
    await setLanguage('ar');
    show();
    expect(screen.getByText(AI_AR)).toBeTruthy();
    cleanup();
    reads.set(calcAiState.name, { suggest: false, bordereau: false, prices: false });
    show();
    expect(screen.getByText(MANUAL_AR)).toBeTruthy();
    expect(screen.queryByText(AI_AR)).toBeNull();
    expect(MANUAL_AR).not.toMatch(/[٠-٩۰-۹]|[A-Za-z]{4,}/);
  });
});

describe('front door: French and Arabic', () => {
  const flat = (o: unknown, p = ''): [string, string][] =>
    Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => (typeof v === 'object' && v !== null ? flat(v, `${p}${k}.`) : [[`${p}${k}`, String(v)] as [string, string]]));

  it('every new key exists in both languages; the Arabic is Arabic, Mosaid IA stays in Latin letters, never « Said »', () => {
    const keys = [...flat(fr.door, 'door.'), ['home.manual', fr.home.manual] as [string, string], ['home.emptyHelpManual', fr.home.emptyHelpManual] as [string, string], ['ai.suggest.placeholder', fr.ai.suggest.placeholder] as [string, string]];
    const arAll = new Map([...flat(ar.door, 'door.'), ['home.manual', ar.home.manual], ['home.emptyHelpManual', ar.home.emptyHelpManual], ['ai.suggest.placeholder', ar.ai.suggest.placeholder]]);
    for (const [k, v] of keys) {
      const a = arAll.get(k) ?? '';
      expect([k, a.length > 0]).toEqual([k, true]);
      expect([k, /[؀-ۿ]/.test(a)]).toEqual([k, true]);
      expect([k, /[A-Za-zÀ-ÿ]{4,}/.test(a.replace(/Mosaid IA/g, ''))]).toEqual([k, false]);
      expect([k, /\bSaid\b|سعيد/.test(v + a)]).toEqual([k, false]);
      // Western digits only
      expect([k, /[٠-٩۰-۹]/.test(a)]).toEqual([k, false]);
    }
  });

  it('Arabic render: the box, its example and the manual button in Arabic, no French word, Western digits', async () => {
    await setLanguage('ar');
    show();
    const text = screen.getByRole('textbox', { name: 'صف العمل' }) as HTMLTextAreaElement;
    expect(text.placeholder).toMatch(/40/);
    expect(screen.getByRole('button', { name: 'حضّر الحساب' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'عرض سعر جديد يدويا' })).toBeTruthy();
    const all = `${document.body.textContent ?? ''} ${text.placeholder}`;
    expect(all.replace(/Mosaid IA/g, '')).not.toMatch(/[A-Za-zÀ-ÿ]{4,}/);
    expect(all).not.toMatch(/[٠-٩۰-۹]/);
  });

  it('Arabic, Mosaid IA off: the manual button primary with its Arabic line', async () => {
    await setLanguage('ar');
    reads.set(calcAiState.name, { suggest: false, bordereau: false, prices: false });
    show();
    expect(primary(screen.getByRole('button', { name: 'إنشاء عرض سعر' }))).toBe(true);
    expect(screen.getByText('Mosaid IA غير مفعّلة لهذه الوحدة.')).toBeTruthy();
  });
});
