// 1130-1131 in the web (Ali's design): one screen of blocks after sign-in, the AI pop-up, Paramètres › Documents
// acceptés. Every text below is a PLACEHOLDER fixture, never Mosaid's real wording.
//   - owner ("Avant de démarrer"): 1. Conditions générales et confidentialité (one box -> cgu AND privacy, two
//     acceptances), 2. the AI block (optional; unticked: AI stays off, remembered for that version), 3. guidelines;
//     "Accéder à mon espace" once 1 and 3 are ticked; ticked AI box -> the owner's PIN (step-up) then ai_data
//   - staff ("Bienvenue sur l'espace de {company}"): privacy + guidelines, "Commencer" once both are ticked; no PIN
//   - "Lire" opens the full text; Arabic: right to left, "الدخول إلى فضاء شركتي", lang ar + the Arabic hash
//   - nothing published: no screen; an older server opens the app; another failure shows a retry, never the app
//   - the AI pop-up: owner "Activer" (PIN, then the feature runs) / "Plus tard"; non-owner "Demandez au gérant…";
//     AI on: no pop-up
//   - Paramètres: the owner sees everyone's acceptances and accepts the AI text there (PIN); staff only their own
import { termsOverview, termsPending, termsText, type TermsPendingAnswerValue, type TermsPendingDocValue } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport, type Answer, type FixtureEntry } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import { appRoutes } from '../../router';
import { ShellConfigProvider } from '../../shell/context';
import { companyServer } from '../../apps/fixtures';
import { useAiGate } from '../ai-gate';
import { parseBlocks } from '../markdown';
import { termsBlocks } from '../TermsGate';

const PIN = '482913';
const SHA = (c: string) => c.repeat(64);
const signedIn: Answer = { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } };
const ok = { status: 200, body: { created: true } };
const pinRequired = { status: 401, body: { code: 'pin_required' } };

function doc(kind: TermsPendingDocValue['kind'], sha: string, requiredFor: 'owner' | 'member' = 'member'): TermsPendingDocValue {
  const popup = kind === 'ai_data';
  return {
    kind,
    version: 1,
    requiredFor,
    draft: false,
    declinable: kind === 'ai_data',
    texts: {
      fr: {
        title: `FIXTURE titre ${kind}`, summary: `FIXTURE résumé ${kind}`, checkbox: `FIXTURE case ${kind}`, popup: popup ? 'FIXTURE fenêtre IA' : null,
        body: `## Objet\n\nFIXTURE texte complet ${kind}.`, sha256: SHA(sha),
      },
      ar: {
        title: `FIXTURE عنوان ${kind}`, summary: `FIXTURE ملخص ${kind}`, checkbox: `FIXTURE خانة ${kind}`, popup: popup ? 'FIXTURE نافذة' : null,
        body: `## الموضوع\n\nFIXTURE نص ${kind}.`, sha256: SHA(sha === 'a' ? 'b' : 'd'),
      },
    },
  };
}
const OWNER_DOCS = [doc('cgu', 'a', 'owner'), doc('privacy', 'c'), doc('guidelines', 'e'), doc('ai_data', 'f', 'owner')];
const STAFF_DOCS = [doc('privacy', 'c'), doc('guidelines', 'e')];
const answer = (o: Partial<TermsPendingAnswerValue>): TermsPendingAnswerValue => ({ company: 'Atelier Démo', isOwner: true, aiDataOn: false, docs: [], ...o });

/**
 * entries, or a pending answer served like the server does: what was accepted (200) leaves the list (ai_data turns
 * AI on), so the gate's reload after "Accéder" opens the app.
 */
function setup(
  pending: FixtureEntry[] | TermsPendingAnswerValue,
  accept: Answer | Answer[] | ((body: unknown) => Answer) = ok,
  child = <p>Application ouverte</p>,
) {
  const accepted = new Set<string>();
  const queue = Array.isArray(accept) ? [...accept] : null;
  const answerOf = (body: unknown): Answer => {
    const a: Answer = typeof accept === 'function' ? accept(body) : queue ? (queue.length > 1 ? queue.shift()! : queue[0]!) : (accept as Answer);
    if (a.status === 200) accepted.add((body as { kind: string }).kind);
    return a;
  };
  const entries = Array.isArray(pending)
    ? pending
    : [fixture(termsPending, () => ({ ...pending, aiDataOn: pending.aiDataOn || accepted.has('ai_data'), docs: pending.docs.filter((d) => !accepted.has(d.kind)) }))];
  const transport = fixtureTransport(entries, {
    'GET /v1/web/session': signedIn,
    'POST /v1/terms/accept': answerOf,
    'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
    'POST /v1/web/logout': { status: 200, body: { ok: true } },
  });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      {child}
    </SessionGate>,
  );
  const posted = () => transport.calls.filter((c) => c.name === 'POST /v1/terms/accept').map((c) => c.input);
  return { transport, user: userEvent.setup(), posted };
}

async function typePin(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
  await user.type(within(dialog).getByLabelText(/^Code PIN/), PIN);
  await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
}

const appOpen = () => screen.findByText('Application ouverte');
const box = (label: string) => screen.getByRole('checkbox', { name: label });

afterEach(async () => {
  await setLanguage('fr');
  localStorage.clear();
});

describe('blocks', () => {
  it('the owner: cgu + privacy share one block, then AI (optional), then guidelines; staff: one block each', () => {
    expect(termsBlocks(OWNER_DOCS, true).map((b) => [b.id, b.docs.map((d) => d.kind), b.optional])).toEqual([
      ['legal', ['cgu', 'privacy'], false],
      ['ai_data', ['ai_data'], true],
      ['guidelines', ['guidelines'], false],
    ]);
    expect(termsBlocks(STAFF_DOCS, false).map((b) => b.id)).toEqual(['privacy', 'guidelines']);
  });
});

describe('the owner screen', () => {
  it('"Avant de démarrer": three blocks; enter once 1 and 3 are ticked; AI unticked: two docs + guidelines, no PIN', async () => {
    const { user, posted } = setup(answer({ docs: OWNER_DOCS }));
    expect(await screen.findByRole('heading', { name: 'Avant de démarrer' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Conditions générales et confidentialité' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /FIXTURE titre ai_data/ }).textContent).toContain('(optionnel)');
    expect(screen.getByText('FIXTURE résumé cgu')).toBeTruthy();
    expect(screen.getByText('FIXTURE résumé privacy')).toBeTruthy();
    const enter = screen.getByRole('button', { name: 'Accéder à mon espace' }) as HTMLButtonElement;
    expect(enter.disabled).toBe(true);
    await user.click(box('FIXTURE case cgu'));
    expect(enter.disabled).toBe(true);
    await user.click(box('FIXTURE case guidelines'));
    expect(enter.disabled).toBe(false);
    expect(screen.queryByText('Application ouverte')).toBeNull();
    await user.click(enter);
    expect(await appOpen()).toBeTruthy();
    expect(posted()).toEqual([
      { kind: 'cgu', version: 1, lang: 'fr', sha256: SHA('a') },
      { kind: 'privacy', version: 1, lang: 'fr', sha256: SHA('c') },
      { kind: 'guidelines', version: 1, lang: 'fr', sha256: SHA('e') },
    ]);
    expect(screen.queryByRole('dialog')).toBeNull(); // no PIN for the mandatory documents
    expect(JSON.parse(localStorage.getItem('mosaid.v1.terms.aiData.noticeSeen')!)).toEqual(['ai_data:1']);
  });

  it('the AI box ticked: the owner\'s PIN (step-up), then ai_data is recorded last', async () => {
    let aiTried = 0;
    const { user, posted } = setup(answer({ docs: OWNER_DOCS }), (body) =>
      (body as { kind: string }).kind === 'ai_data' && !aiTried++ ? pinRequired : ok,
    );
    await screen.findByRole('heading', { name: 'Avant de démarrer' });
    await user.click(box('FIXTURE case cgu'));
    await user.click(box('FIXTURE case ai_data'));
    await user.click(box('FIXTURE case guidelines'));
    await user.click(screen.getByRole('button', { name: 'Accéder à mon espace' }));
    await typePin(user);
    expect(await appOpen()).toBeTruthy();
    expect(posted().map((b) => (b as { kind: string }).kind)).toEqual(['cgu', 'privacy', 'guidelines', 'ai_data', 'ai_data']);
    expect(localStorage.getItem('mosaid.v1.terms.aiData.noticeSeen')).toBeNull();
  });

  it('"Lire" opens the full text; "Fermer" goes back to the boxes', async () => {
    const { user } = setup(answer({ docs: OWNER_DOCS }));
    await screen.findByRole('heading', { name: 'Avant de démarrer' });
    await user.click(screen.getByRole('button', { name: 'Lire : FIXTURE titre guidelines' }));
    expect(await screen.findByRole('heading', { name: 'FIXTURE titre guidelines' })).toBeTruthy();
    expect(screen.getByText('FIXTURE texte complet guidelines.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Fermer' }));
    expect(await screen.findByRole('heading', { name: 'Avant de démarrer' })).toBeTruthy();
  });

  it('Arabic: right to left, "الدخول إلى فضاء شركتي", lang ar and the Arabic hash', async () => {
    await setLanguage('ar');
    const { user, posted } = setup(answer({ docs: [doc('cgu', 'a', 'owner')] }));
    const title = await screen.findByRole('heading', { name: 'قبل البدء' });
    expect(title.closest('section')!.getAttribute('dir')).toBe('rtl');
    expect(document.documentElement.dir).toBe('rtl');
    await user.click(box('FIXTURE خانة cgu'));
    await user.click(screen.getByRole('button', { name: 'الدخول إلى فضاء شركتي' }));
    expect(await appOpen()).toBeTruthy();
    expect(posted()).toEqual([{ kind: 'cgu', version: 1, lang: 'ar', sha256: SHA('b') }]);
  });

  it('an unticked AI box is remembered for that version: the next sign-in opens the app', async () => {
    localStorage.setItem('mosaid.v1.terms.aiData.noticeSeen', JSON.stringify(['ai_data:1']));
    setup(answer({ docs: [doc('ai_data', 'f', 'owner')] }));
    expect(await appOpen()).toBeTruthy();
  });
});

describe('the staff screen', () => {
  it('"Bienvenue sur l\'espace de {company}": privacy + guidelines, "Commencer" once both are ticked, no PIN', async () => {
    const { user, posted } = setup(answer({ isOwner: false, docs: STAFF_DOCS }));
    expect(await screen.findByRole('heading', { name: "Bienvenue sur l'espace de Atelier Démo" })).toBeTruthy();
    const start = screen.getByRole('button', { name: 'Commencer' }) as HTMLButtonElement;
    await user.click(box('FIXTURE case privacy'));
    expect(start.disabled).toBe(true);
    await user.click(box('FIXTURE case guidelines'));
    await user.click(start);
    expect(await appOpen()).toBeTruthy();
    expect(posted().map((b) => (b as { kind: string }).kind)).toEqual(['privacy', 'guidelines']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('"Se déconnecter" signs out, nothing accepted', async () => {
    const { user, posted, transport } = setup(answer({ isOwner: false, docs: STAFF_DOCS }));
    await user.click(await screen.findByRole('button', { name: 'Se déconnecter' }));
    await waitFor(() => expect(transport.calls.some((c) => c.name === 'POST /v1/web/logout')).toBe(true));
    expect(posted()).toEqual([]);
  });
});

describe('loading the gate', () => {
  it('nothing published (a fresh server): no screen, the app opens', async () => {
    setup(answer({ docs: [] }));
    expect(await appOpen()).toBeTruthy();
  });

  it('an older server without the op opens the app', async () => {
    setup([]);
    expect(await appOpen()).toBeTruthy();
  });

  it('the shared shop device (403 forbidden_role: nothing to accept) opens the app', async () => {
    setup([failure(termsPending, 403, 'forbidden_role')]);
    expect(await appOpen()).toBeTruthy();
  });

  it('a failure: retry, then the screen', async () => {
    const { user } = setup([failure(termsPending, 500, 'internal'), fixture(termsPending, answer({ isOwner: false, docs: STAFF_DOCS }))]);
    expect(await screen.findByRole('heading', { name: 'Les documents n\'ont pas pu être chargés' })).toBeTruthy();
    expect(screen.queryByText('Application ouverte')).toBeNull();
    // a server error is said as one, not as a lost connection
    expect(screen.getByText('Le serveur a rencontré un problème. Réessayez dans un instant.')).toBeTruthy();
    expect(screen.queryByText('Vérifiez la connexion puis réessayez.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('heading', { name: "Bienvenue sur l'espace de Atelier Démo" })).toBeTruthy();
  });

  it('a failed acceptance says it and keeps the screen', async () => {
    const { user } = setup(answer({ isOwner: false, docs: STAFF_DOCS }), { status: 500, body: { code: 'internal' } });
    await user.click(await screen.findByRole('checkbox', { name: 'FIXTURE case privacy' }));
    await user.click(box('FIXTURE case guidelines'));
    await user.click(screen.getByRole('button', { name: 'Commencer' }));
    expect(await screen.findByText("Votre accord n'a pas pu être enregistré. Réessayez.")).toBeTruthy();
    expect(screen.queryByText('Application ouverte')).toBeNull();
  });
});

describe('the AI pop-up', () => {
  let ran = 0;
  function AiButton() {
    const aiGate = useAiGate();
    return (
      <button type="button" onClick={() => aiGate(() => ran++)}>
        Fonction IA
      </button>
    );
  }
  const later = (kind: string) => localStorage.setItem('mosaid.v1.terms.aiData.noticeSeen', JSON.stringify([kind + ':1']));

  it('the owner: "Activer l\'assistant IA ?", the version\'s pop-up text; "Plus tard" runs nothing', async () => {
    ran = 0;
    later('ai_data');
    const { user, posted } = setup(answer({ docs: [doc('ai_data', 'f', 'owner')] }), ok, <AiButton />);
    await user.click(await screen.findByRole('button', { name: 'Fonction IA' }));
    const dialog = await screen.findByRole('dialog', { name: "Activer l'assistant IA ?" });
    expect(within(dialog).getByText('FIXTURE fenêtre IA')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Plus tard' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(ran).toBe(0);
    expect(posted()).toEqual([]);
  });

  it('the owner: "Activer" asks the PIN, accepts ai_data, then the feature runs; no pop-up afterwards', async () => {
    ran = 0;
    later('ai_data');
    const { user, posted } = setup(answer({ docs: [doc('ai_data', 'f', 'owner')] }), [pinRequired, ok], <AiButton />);
    await user.click(await screen.findByRole('button', { name: 'Fonction IA' }));
    await user.click(within(await screen.findByRole('dialog', { name: "Activer l'assistant IA ?" })).getByRole('button', { name: 'Activer' }));
    await typePin(user);
    await waitFor(() => expect(ran).toBe(1));
    expect(posted()).toEqual([{ kind: 'ai_data', version: 1, lang: 'fr', sha256: SHA('f') }, { kind: 'ai_data', version: 1, lang: 'fr', sha256: SHA('f') }]);
    await user.click(screen.getByRole('button', { name: 'Fonction IA' }));
    expect(ran).toBe(2);
    expect(screen.queryByRole('dialog', { name: "Activer l'assistant IA ?" })).toBeNull();
  });

  it('not the owner: "Demandez au gérant d\'activer l\'assistant IA."', async () => {
    ran = 0;
    const { user } = setup(answer({ isOwner: false, docs: [] }), ok, <AiButton />);
    await user.click(await screen.findByRole('button', { name: 'Fonction IA' }));
    const dialog = await screen.findByRole('dialog', { name: "Activer l'assistant IA ?" });
    expect(within(dialog).getByText("Demandez au gérant d'activer l'assistant IA.")).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Activer' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: "D'accord" }));
    expect(ran).toBe(0);
  });

  it('nothing published yet: the owner is told it is not available; AI on: no pop-up at all', async () => {
    ran = 0;
    const first = setup(answer({ docs: [] }), ok, <AiButton />);
    await first.user.click(await screen.findByRole('button', { name: 'Fonction IA' }));
    expect(await screen.findByText("L'assistant IA n'est pas encore disponible.")).toBeTruthy();
  });

  it('AI on: the feature runs at once', async () => {
    ran = 0;
    const { user } = setup(answer({ aiDataOn: true }), ok, <AiButton />);
    await user.click(await screen.findByRole('button', { name: 'Fonction IA' }));
    expect(ran).toBe(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('markdown', () => {
  it('headings, lists, quotes and paragraphs; never HTML', () => {
    expect(parseBlocks('## Titre\n\nUn texte\nsur deux lignes.\n\n- a\n- b\n\n> note\n\n<script>x</script>')).toEqual([
      { kind: 'h2', text: 'Titre' },
      { kind: 'p', text: 'Un texte sur deux lignes.' },
      { kind: 'ul', items: ['a', 'b'] },
      { kind: 'quote', text: 'note' },
      { kind: 'p', text: '<script>x</script>' },
    ]);
  });
});

describe('Paramètres › Documents acceptés', () => {
  const overview = (isOwner: boolean, aiDataOn: boolean) =>
    fixture(termsOverview, {
      aiDataOn,
      isOwner,
      documents: [
        { kind: 'cgu', version: 1, lang: 'fr', title: 'FIXTURE CGU', requiredFor: 'owner', draft: false, latest: true, publishedAt: '2026-12-01T10:00:00.000Z' },
        { kind: 'cgu', version: 1, lang: 'ar', title: 'FIXTURE CGU ar', requiredFor: 'owner', draft: false, latest: true, publishedAt: '2026-12-01T10:00:00.000Z' },
        { kind: 'ai_data', version: 1, lang: 'fr', title: 'FIXTURE IA', requiredFor: 'owner', draft: false, latest: true, publishedAt: '2026-12-01T10:00:00.000Z' },
        { kind: 'ai_data', version: 1, lang: 'ar', title: 'FIXTURE IA ar', requiredFor: 'owner', draft: false, latest: true, publishedAt: '2026-12-01T10:00:00.000Z' },
      ],
      acceptances: isOwner
        ? [
          { userId: '00000000-0000-4000-8000-000000000001', name: 'Karim Démo', kind: 'cgu', version: 1, lang: 'fr', acceptedAt: '2026-12-01T10:05:00.000Z' },
          { userId: '00000000-0000-4000-8000-000000000002', name: 'Fatima Démo', kind: 'privacy', version: 1, lang: 'ar', acceptedAt: '2026-12-01T11:00:00.000Z' },
        ]
        : [{ userId: '00000000-0000-4000-8000-000000000002', name: 'Fatima Démo', kind: 'privacy', version: 1, lang: 'ar', acceptedAt: '2026-12-01T11:00:00.000Z' }],
    });
  const aiText = fixture(termsText, {
    kind: 'ai_data', version: 1, lang: 'fr', requiredFor: 'owner', draft: false, title: 'FIXTURE Envoi de données', summary: 'FIXTURE résumé',
    checkbox: 'FIXTURE case', popup: 'FIXTURE fenêtre', body: 'FIXTURE texte IA.', sha256: SHA('e'), publishedAt: '2026-12-01T10:00:00.000Z',
  });

  function renderPage(isOwner: boolean, aiDataOn: boolean, accept: Answer | Answer[] = ok) {
    const transport = fixtureTransport(
      [fixture(termsPending, answer({ isOwner, aiDataOn })), overview(isOwner, aiDataOn), aiText,
        ...companyServer({ isOwner, permissions: isOwner ? ['users.manage', 'company.edit'] : [] })],
      { 'GET /v1/web/session': signedIn, 'POST /v1/terms/accept': accept, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
    );
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/parametres/documents-acceptes'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={{}}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    return { transport, user: userEvent.setup() };
  }

  it('the owner: AI off, everyone\'s acceptances, reads and accepts the AI data text (the PIN asked)', async () => {
    const { transport, user } = renderPage(true, false, [pinRequired, ok]);
    expect(await screen.findByText(/Voix et IA désactivées. Consultez les conditions de transfert de données hors du Maroc avant toute activation/, {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Personne' })).toBeTruthy();
    expect(screen.getByText('Fatima Démo')).toBeTruthy();
    expect(screen.getByText('Karim Démo')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Lire et accepter' }));
    expect(await screen.findByRole('heading', { name: 'FIXTURE Envoi de données' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: "J'accepte" }));
    await typePin(user);
    await waitFor(() =>
      expect(transport.calls.filter((c) => c.name === 'POST /v1/terms/accept').map((c) => c.input)).toEqual([
        { kind: 'ai_data', version: 1, lang: 'fr', sha256: SHA('e') },
        { kind: 'ai_data', version: 1, lang: 'fr', sha256: SHA('e') },
      ]),
    );
  });

  it('staff: their own rows only, no person column, no accept button for the owner\'s text', async () => {
    renderPage(false, false);
    expect(await screen.findByText(/Voix et IA désactivées. Le propriétaire peut consulter les conditions de traitement des données/, {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Vos accords' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Personne' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Lire et accepter' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Lire' })).toHaveLength(2);
  });
});
