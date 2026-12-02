// 1130 in the web: the documents to accept after sign-in, and Paramètres › Documents acceptés.
//   - the gate: one full page per document before the app, "Document 1 sur 2", the text, "J'accepte" at the end;
//     the acceptance carries the language shown and that text's sha256; no PIN dialog
//   - AI data: "Pas maintenant" opens the app (remembered for this version); other documents: "Je refuse" -> a plain
//     message, then sign out
//   - Arabic: the text in Arabic, the page right to left, "أوافق"
//   - staff: the server sends no owner-only document, so none is shown; an empty list opens the app at once
//   - an older server (404 unknown_op) opens the app; any other failure shows a retry, never the app
//   - Paramètres: the owner sees everyone's acceptances and can accept the AI data text there; staff only their own
import { termsOverview, termsPending, termsText, type TermsPendingDocValue } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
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
import { parseBlocks } from '../markdown';

const SHA = (c: string) => c.repeat(64);
const signedIn: Answer = { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } };

function doc(kind: TermsPendingDocValue['kind'], sha: string, requiredFor: 'owner' | 'member' = 'member'): TermsPendingDocValue {
  return {
    kind,
    version: 1,
    requiredFor,
    draft: true,
    declinable: kind === 'ai_data',
    texts: {
      fr: { title: `PROJET — Titre ${kind}`, body: `> **Projet — à faire relire par un avocat.**\n\n## Objet\n\nTexte français de ${kind}.\n\n- un point\n- un autre`, sha256: SHA(sha) },
      ar: { title: `مشروع — عنوان ${kind}`, body: `## الموضوع\n\nنص عربي ${kind}.`, sha256: SHA(sha === 'a' ? 'b' : 'd') },
    },
  };
}

function setup(entries: FixtureEntry[], accept: (body: unknown) => Answer = () => ({ status: 200, body: { created: true } })) {
  const transport = fixtureTransport(entries, {
    'GET /v1/web/session': signedIn,
    'POST /v1/terms/accept': accept,
    'POST /v1/web/logout': { status: 200, body: { ok: true } },
  });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <p>Application ouverte</p>
    </SessionGate>,
  );
  return { transport, user: userEvent.setup(), posted: () => transport.calls.filter((c) => c.name === 'POST /v1/terms/accept').map((c) => c.input) };
}

const appOpen = () => screen.findByText('Application ouverte');

afterEach(async () => {
  await setLanguage('fr');
  localStorage.clear();
});

describe('the sign-in gate', () => {
  it('one page per document before the app; "J\'accepte" sends the text shown; AI data can wait', async () => {
    const { user, posted } = setup([fixture(termsPending, [doc('cgu', 'a', 'owner'), doc('ai_data', 'c', 'owner')])]);
    expect(await screen.findByRole('heading', { name: 'PROJET — Titre cgu' })).toBeTruthy();
    expect(screen.getByText('Document 1 sur 2')).toBeTruthy();
    expect(screen.getByText('Texte provisoire')).toBeTruthy();
    expect(screen.getByText('Texte français de cgu.')).toBeTruthy();
    expect(screen.queryByText('Application ouverte')).toBeNull();
    // a mandatory text has no "Pas maintenant"
    expect(screen.queryByRole('button', { name: 'Pas maintenant' })).toBeNull();
    await user.click(screen.getByRole('button', { name: "J'accepte" }));
    expect(await screen.findByRole('heading', { name: 'PROJET — Titre ai_data' })).toBeTruthy();
    expect(posted()).toEqual([{ kind: 'cgu', version: 1, lang: 'fr', sha256: SHA('a') }]);
    expect(screen.getByText('Document 2 sur 2')).toBeTruthy();
    expect(screen.getByText(/la voix et l'IA restent coupées pour toute l'entreprise/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Pas maintenant' }));
    expect(await appOpen()).toBeTruthy();
    expect(posted()).toHaveLength(1);
    expect(screen.queryByRole('dialog')).toBeNull(); // no PIN asked
    expect(JSON.parse(localStorage.getItem('mosaid.terms.later')!)).toEqual(['ai_data:1']);
  });

  it('"Pas maintenant" is remembered for that version: the next sign-in opens the app', async () => {
    localStorage.setItem('mosaid.terms.later', JSON.stringify(['ai_data:1']));
    setup([fixture(termsPending, [doc('ai_data', 'c', 'owner')])]);
    expect(await appOpen()).toBeTruthy();
  });

  it('"Je refuse": a plain message, then sign out (nothing accepted)', async () => {
    const { user, posted, transport } = setup([fixture(termsPending, [doc('privacy', 'a')])]);
    await user.click(await screen.findByRole('button', { name: 'Je refuse' }));
    expect(await screen.findByRole('heading', { name: 'Vous avez refusé ce document' })).toBeTruthy();
    expect(screen.getByText(/Mosaid ne peut pas s'ouvrir sans votre accord/)).toBeTruthy();
    // back to the text, then refuse again and sign out
    await user.click(screen.getByRole('button', { name: 'Revenir au texte' }));
    await user.click(await screen.findByRole('button', { name: 'Je refuse' }));
    await user.click(await screen.findByRole('button', { name: 'Se déconnecter' }));
    await waitFor(() => expect(transport.calls.some((c) => c.name === 'POST /v1/web/logout')).toBe(true));
    expect(posted()).toEqual([]);
    expect(screen.queryByText('Application ouverte')).toBeNull();
  });

  it('Arabic: the Arabic text, right to left, "أوافق" sends lang ar and the Arabic hash', async () => {
    await setLanguage('ar');
    const { user, posted } = setup([fixture(termsPending, [doc('guidelines', 'a')])]);
    const title = await screen.findByRole('heading', { name: 'مشروع — عنوان guidelines' });
    expect(title.closest('article')!.getAttribute('dir')).toBe('rtl');
    expect(title.closest('article')!.getAttribute('lang')).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByText('الوثيقة 1 من 1')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'أوافق' }));
    expect(await appOpen()).toBeTruthy();
    expect(posted()).toEqual([{ kind: 'guidelines', version: 1, lang: 'ar', sha256: SHA('b') }]);
  });

  it('staff: the server sends only "every person" texts; nothing pending opens the app at once', async () => {
    setup([fixture(termsPending, [])]);
    expect(await appOpen()).toBeTruthy();
  });

  it('an older server without the op opens the app; another failure shows a retry, never the app', async () => {
    setup([]);
    expect(await appOpen()).toBeTruthy();
  });

  it('a failure: retry, then the gate', async () => {
    const { user } = setup([failure(termsPending, 500, 'internal'), fixture(termsPending, [doc('privacy', 'a')])]);
    expect(await screen.findByRole('heading', { name: 'Les documents n\'ont pas pu être chargés' })).toBeTruthy();
    expect(screen.queryByText('Application ouverte')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('heading', { name: 'PROJET — Titre privacy' })).toBeTruthy();
  });

  it('a failed acceptance says it and keeps the page', async () => {
    const { user } = setup([fixture(termsPending, [doc('privacy', 'a')])], () => ({ status: 500, body: { code: 'internal' } }));
    await user.click(await screen.findByRole('button', { name: "J'accepte" }));
    expect(await screen.findByText("Votre accord n'a pas pu être enregistré. Réessayez.")).toBeTruthy();
    expect(screen.queryByText('Application ouverte')).toBeNull();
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
        { kind: 'cgu', version: 1, lang: 'fr', title: 'PROJET — CGU', requiredFor: 'owner', draft: true, latest: true, publishedAt: '2026-12-01T10:00:00.000Z' },
        { kind: 'cgu', version: 1, lang: 'ar', title: 'مشروع — CGU', requiredFor: 'owner', draft: true, latest: true, publishedAt: '2026-12-01T10:00:00.000Z' },
        { kind: 'ai_data', version: 1, lang: 'fr', title: 'PROJET — IA', requiredFor: 'owner', draft: true, latest: true, publishedAt: '2026-12-01T10:00:00.000Z' },
        { kind: 'ai_data', version: 1, lang: 'ar', title: 'مشروع — IA', requiredFor: 'owner', draft: true, latest: true, publishedAt: '2026-12-01T10:00:00.000Z' },
      ],
      acceptances: isOwner
        ? [
          { userId: '00000000-0000-4000-8000-000000000001', name: 'Karim Démo', kind: 'cgu', version: 1, lang: 'fr', acceptedAt: '2026-12-01T10:05:00.000Z' },
          { userId: '00000000-0000-4000-8000-000000000002', name: 'Fatima Démo', kind: 'privacy', version: 1, lang: 'ar', acceptedAt: '2026-12-01T11:00:00.000Z' },
        ]
        : [{ userId: '00000000-0000-4000-8000-000000000002', name: 'Fatima Démo', kind: 'privacy', version: 1, lang: 'ar', acceptedAt: '2026-12-01T11:00:00.000Z' }],
    });
  const aiText = fixture(termsText, {
    kind: 'ai_data', version: 1, lang: 'fr', requiredFor: 'owner', draft: true, title: 'PROJET — Envoi de données', body: 'Texte IA.', sha256: SHA('e'),
    publishedAt: '2026-12-01T10:00:00.000Z',
  });

  function renderPage(isOwner: boolean, aiDataOn: boolean) {
    const transport = fixtureTransport(
      [fixture(termsPending, []), overview(isOwner, aiDataOn), aiText, ...companyServer({ isOwner, permissions: isOwner ? ['users.manage', 'company.edit'] : [] })],
      { 'GET /v1/web/session': signedIn, 'POST /v1/terms/accept': { status: 200, body: { created: true } } },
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

  it('the owner: AI off, everyone\'s acceptances, reads and accepts the AI data text (no PIN)', async () => {
    const { transport, user } = renderPage(true, false);
    expect(await screen.findByText(/coupées pour toute l'entreprise tant que vous n'acceptez pas/, {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Personne' })).toBeTruthy();
    expect(screen.getByText('Fatima Démo')).toBeTruthy();
    expect(screen.getByText('Karim Démo')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Lire et accepter' }));
    expect(await screen.findByRole('heading', { name: 'PROJET — Envoi de données' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: "J'accepte" }));
    await waitFor(() =>
      expect(transport.calls.filter((c) => c.name === 'POST /v1/terms/accept').map((c) => c.input)).toEqual([
        { kind: 'ai_data', version: 1, lang: 'fr', sha256: SHA('e') },
      ]),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('staff: their own rows only, no person column, no accept button for the owner\'s text', async () => {
    renderPage(false, false);
    expect(await screen.findByText(/Le propriétaire n'a pas accepté l'envoi de données hors du Maroc/, {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Vos accords' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Personne' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Lire et accepter' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Lire' })).toHaveLength(2);
  });
});
