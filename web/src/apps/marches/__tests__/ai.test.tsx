// Marchés AI screens (0140 / 0141): the review sends only the ticked parts with the edited values (DH -> centimes,
// Casablanca text untouched); the flags banner; read only / no AI button without canManage; the budget turns the
// buttons off (canRead / canAdvise) or draws the 80 % chip; the read dialog offers only the PDFs of
// "1 Dossier d'appel d'offres" (and below); the advice card never calls tenders.decide_go; Coûts IA for the owner
// only; the new refusals in plain French. No model is called: the AI routes are fixtures.
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type RouteFixtures } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS, visibleMenu } from '../../registry';
import { MARCHES } from '../app';
import { fileTree } from '../ai';
import { aiCanRun, aiModelLabel, buildSelection, initialReview, parseHeaderInput, usdText } from '../ai-logic';
import { aiDocId, aiFolderId, aiServer, proposalId, READING, type AiOptions } from '../ai-fixtures';
import { marchesServer, ROLE_CODES, tenderId } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

type Role = keyof typeof ROLE_CODES;

function renderAt(path: string, opts: { role?: Role; extraCodes?: string[]; ai?: AiOptions; routes?: RouteFixtures; owner?: boolean } = {}) {
  const codes = [...ROLE_CODES[opts.role ?? 'owner'], ...(opts.extraCodes ?? [])];
  const mp = marchesServer({ codes });
  const ai = aiServer({ codes, ...opts.ai });
  const transport = fixtureTransport([fixture(mePermissions, codes), ...ai.entries, ...companyServer({ isOwner: opts.owner ?? true }), ...mp.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    ...opts.routes,
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, ai, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const noRawKeys = () => expect(document.body.textContent ?? '').not.toMatch(/marches:|ai\.(review|flags|costs)\./);
const REVIEW = `/a/marches/ia?p=${proposalId(1)}`;
const TENDER2 = `/a/marches/appels-offres/${tenderId(2)}`;

async function openAiTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('tab', { name: 'IA' }));
}

describe('AI logic (pure)', () => {
  it('header text -> value: DH to centimes, Casablanca text kept, days, empty refused', () => {
    expect(parseHeaderInput('estimate_centimes', '480 000,50')).toBe(48_000_050);
    expect(parseHeaderInput('estimate_centimes', 'beaucoup')).toBe('invalid');
    expect(parseHeaderInput('submission_deadline', '25/11/2026 11:00')).toBe('2026-11-25T11:00');
    expect(parseHeaderInput('submission_deadline', '31/02/2026 11:00')).toBe('invalid');
    expect(parseHeaderInput('offer_validity_days', '90')).toBe(90);
    expect(parseHeaderInput('offer_validity_days', '0')).toBe('invalid');
    expect(parseHeaderInput('place', '  ')).toBe('invalid');
    expect(parseHeaderInput('place', ' Rabat ')).toBe('Rabat');
  });

  it('selection = the ticked parts only; a bad ticked value blocks it', () => {
    const s = initialReview(READING);
    expect(s.header.estimate_centimes).toEqual({ on: true, text: '480000,00' });
    expect(s.header.submission_deadline).toEqual({ on: true, text: '25/11/2026 11:00' });
    s.header.place = { on: false, text: 'Rabat' };
    s.lots[1] = false;
    s.lines[0] = false;
    const { selection, bad } = buildSelection(READING, s);
    expect(bad).toEqual([]);
    expect(Object.keys(selection.header)).not.toContain('place');
    expect(selection.lots.map((l) => l.lot_no)).toEqual([1]);
    expect(selection.lines.map((l) => l.designation)).toEqual(['Fouilles en rigole', 'Lavabo']);
    s.header.estimate_centimes = { on: true, text: 'abc' };
    expect(buildSelection(READING, s).bad).toEqual(['estimate_centimes']);
  });

  it('USD from micro-USD with 2 decimals; AI buttons only to a manager on an open tender; only the file sub-folder tree', () => {
    expect(usdText(3_456_789).replace(/\s/g, ' ')).toBe('3,46');
    expect(aiCanRun({ canManage: true, stage: 'etude' })).toBe(true);
    expect(aiCanRun({ canManage: true, stage: 'depose' })).toBe(false);
    expect(aiCanRun({ canManage: false, stage: 'etude' })).toBe(false);
    const top = 'T';
    const all = [
      { id: 'a', parentId: top, name: "1 Dossier d'appel d'offres", archived: false },
      { id: 'b', parentId: top, name: '2 Soumission', archived: false },
      { id: 'c', parentId: 'a', name: 'Annexes', archived: false },
      { id: 'd', parentId: 'b', name: 'Prix', archived: false },
    ];
    expect(fileTree(all, top)).toEqual(['a', 'c']);
    expect(aiModelLabel('Qwen/Qwen4-35B-A3B')).toBe('Qwen');
    expect(aiModelLabel('zai-org/GLM-5.3-Flash')).toBe('GLM');
    expect(aiModelLabel('eu.anthropic.claude-sonnet-4-5-20250929-v1:0')).toBe('Claude');
    expect(aiModelLabel('global.amazon.ergo-1.0')).toBe('Ergo');
    expect(aiModelLabel('gemini-4-hydrogen')).toBe('Gemini');
    expect(aiModelLabel('gpt-5-mini')).toBe('GPT');
    expect(fileTree(all.filter((f) => f.id !== 'a'), top)).toEqual([]);
  });
});

describe('Proposition IA (review)', () => {
  it('flags banner: the red "consignes" line and the dropped fields', async () => {
    renderAt(REVIEW);
    const red = await screen.findByText("Le fichier semble contenir des consignes adressées à l'IA. Vérifiez chaque ligne avant d'appliquer.");
    expect(red).toHaveAttribute('data-flag', 'consigne_suspecte');
    expect(screen.getByText(/Modèle : Claude/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('claude-sonnet-5-5');
    expect(screen.getByText(/Certains champs n'ont pas pu être lus : Caution provisoire/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Caution provisoire/ })).toHaveAttribute('href', '#proposal-documents');
    expect(screen.queryByText(/caution_centimes/)).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Garder Lieu' })).not.toBeChecked();
    expect(screen.getByText('lu sur le document : 480 000,00 DH TTC')).toBeInTheDocument();
    // outside text drawn as text, never as HTML
    expect(screen.getByText('Pénalités sans plafond <b>écrites</b>')).toBeInTheDocument();
    expect(document.querySelector('.o-mp-ai__risks b')).toBeNull();
    // the AI never prices: no price column on the lines
    const lines = screen.getByRole('table', { name: /Bordereau des prix/ });
    expect(within(lines).queryByText(/Prix unitaire/)).toBeNull();
    expect(screen.getByRole('link', { name: 'RC.pdf' }).getAttribute('href')).toContain(`doc=${aiDocId(1)}`);
    noRawKeys();
  });

  it('sends only the ticked parts, with the edited values', async () => {
    const { user, calls, router } = renderAt(REVIEW);
    const estimate = await screen.findByLabelText('Estimation (DH)');
    expect(estimate).toBeDisabled();
    for (const name of ['Référence', 'Estimation (DH)', 'Date limite de dépôt', "Validité de l'offre (jours)"]) {
      await user.click(screen.getByRole('checkbox', { name: 'Garder ' + name }));
    }
    await user.clear(estimate);
    await user.type(estimate, '500 000');
    const deadline = screen.getByLabelText('Date limite de dépôt');
    await user.clear(deadline);
    await user.type(deadline, '26/11/2026 10:00');
    await user.click(within(screen.getByRole('table', { name: 'Lots' })).getByRole('checkbox', { name: 'Garder la ligne 1' }));
    await user.click(within(screen.getByRole('table', { name: 'Pièces demandées' })).getByRole('checkbox', { name: 'Garder la ligne 1' }));
    const lines = within(screen.getByRole('table', { name: /Bordereau des prix/ }));
    await user.click(lines.getByRole('checkbox', { name: 'Garder la ligne 2' }));
    await user.click(lines.getByRole('checkbox', { name: 'Garder la ligne 3' }));
    await user.click(screen.getByRole('button', { name: 'Appliquer la sélection' }));
    await waitFor(() => expect(calls('ai_proposals.accept_reading')).toHaveLength(1));
    const sent = calls('ai_proposals.accept_reading')[0]!.input as { proposalId: string; clientEventId: string; selection: unknown };
    expect(sent.proposalId).toBe(proposalId(1));
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent.selection).toEqual({
      header: { reference: 'AO 18/2026', estimate_centimes: 50_000_000, submission_deadline: '2026-11-26T10:00', offer_validity_days: 90 },
      lots: [READING.lots[0]],
      papers: [READING.papers[0]],
      lines: [READING.lines[1], READING.lines[2]],
    });
    await waitFor(() => expect(router.state.location.pathname).toBe(TENDER2));
  });

  it('a wrong value is said and nothing is sent; duplicate_document = the bordereau already has lines', async () => {
    const { user, calls } = renderAt(REVIEW, { ai: { acceptFails: { status: 409, code: 'duplicate_document' } } });
    const estimate = await screen.findByLabelText('Estimation (DH)');
    await user.click(screen.getByRole('checkbox', { name: 'Garder Estimation (DH)' }));
    await user.click(within(screen.getByRole('table', { name: /Bordereau des prix/ })).getByRole('checkbox', { name: 'Garder la ligne 1' }));
    await user.clear(estimate);
    await user.type(estimate, 'beaucoup');
    await user.click(screen.getByRole('button', { name: 'Appliquer la sélection' }));
    expect(await screen.findByText('Valeur refusée : corrigez-la ou décochez-la.')).toBeInTheDocument();
    expect(calls('ai_proposals.accept_reading')).toHaveLength(0);
    await user.click(screen.getByRole('checkbox', { name: 'Garder Estimation (DH)' }));
    await user.click(screen.getByRole('button', { name: 'Appliquer la sélection' }));
    expect(await screen.findByText('Le bordereau a déjà des lignes : videz-le ou décochez les lignes.')).toBeInTheDocument();
  });

  it('Rejeter with a reason', async () => {
    const { user, calls } = renderAt(REVIEW);
    await user.click(await screen.findByRole('button', { name: 'Rejeter' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rejeter la proposition' });
    await user.type(within(dialog).getByLabelText('Motif (facultatif)'), 'Mauvais dossier');
    await user.click(within(dialog).getByRole('button', { name: 'Rejeter' }));
    await waitFor(() => expect(calls('ai_proposals.reject')).toHaveLength(1));
    expect(calls('ai_proposals.reject')[0]!.input).toEqual({ proposalId: proposalId(1), reason: 'Mauvais dossier' });
  });

  it('read only without canManage (Checker) and once decided', async () => {
    renderAt(REVIEW, { role: 'checker' });
    expect(await screen.findByText('Proposition en lecture seule.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Appliquer la sélection' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rejeter' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Garder Lieu' })).toBeDisabled();
  });

  it('an applied proposal is read only for the manager too', async () => {
    renderAt(REVIEW, { ai: { status: 'accepte' } });
    expect(await screen.findByText('Proposition en lecture seule.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Appliquer la sélection' })).toBeNull();
  });
});

describe('IA tab of the tender', () => {
  it('no AI button without canManage; the proposals are listed', async () => {
    const { user } = renderAt(TENDER2, { role: 'checker' });
    await openAiTab(user);
    expect(await screen.findByRole('table', { name: "Propositions de l'IA" })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Lire le dossier (IA)' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Avis IA : répondre ou non ?' })).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Ouvrir' })).toHaveLength(2);
    noRawKeys();
  });

  it('budget blocked: both buttons off with "Budget IA du mois atteint"', async () => {
    const { user } = renderAt(TENDER2, { ai: { budget: { blocked: true, warn: true, canRead: false, canAdvise: false } } });
    await openAiTab(user);
    expect(await screen.findByText('Budget IA du mois atteint')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Lire le dossier (IA)' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Avis IA : répondre ou non ?' })).toBeDisabled();
  });

  it('budget at 80 %: orange chip, buttons on; canAdvise false turns only the advice off', async () => {
    const { user } = renderAt(TENDER2, { ai: { budget: { warn: true, canAdvise: false } } });
    await openAiTab(user);
    const chip = await screen.findByText('Budget IA à 80 %');
    expect(chip).toHaveAttribute('data-tone', 'orange');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Avis IA : répondre ou non ?' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Lire le dossier (IA)' })).toBeEnabled();
  });

  it('read: only the PDFs of "1 Dossier d\'appel d\'offres" (and below); 1 to 5 picked; then the review opens', async () => {
    const { user, calls, router } = renderAt(TENDER2, { routes: { 'POST /v1/ai/tender-read': { status: 200, body: { proposalId: proposalId(1), status: 'propose', replay: false } } } });
    await openAiTab(user);
    await user.click(await screen.findByRole('button', { name: 'Lire le dossier (IA)' }));
    const dialog = await screen.findByRole('dialog', { name: 'Lire le dossier (IA)' });
    expect(await within(dialog).findByRole('checkbox', { name: 'RC.pdf' })).toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox', { name: 'BPU.pdf' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('checkbox', { name: 'Offre de prix.pdf' })).toBeNull();
    expect(within(dialog).queryByRole('checkbox', { name: 'Plan.png' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Lancer la lecture' })).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: 'BPU.pdf' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'RC.pdf' }));
    await user.click(within(dialog).getByRole('button', { name: 'Lancer la lecture' }));
    await waitFor(() => expect(calls('POST /v1/ai/tender-read')).toHaveLength(1));
    const body = calls('POST /v1/ai/tender-read')[0]!.input as { tenderId: string; documentIds: string[]; clientEventId: string };
    expect(body.tenderId).toBe(tenderId(2));
    expect(body.documentIds).toEqual([aiDocId(1), aiDocId(4)].sort());
    expect(calls('drive_documents.list').map((c) => (c.input as { folderId: string }).folderId).sort()).toEqual([aiFolderId(1), aiFolderId(3)].sort());
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/marches/ia'));
    expect(router.state.location.search).toBe(`?p=${proposalId(1)}`);
  });

  it('advice: the card says "c\'est vous qui décidez" and never calls tenders.decide_go', async () => {
    const { user, calls } = renderAt(TENDER2, { routes: { 'POST /v1/ai/tender-go': { status: 200, body: { proposalId: proposalId(2), status: 'propose', replay: false } } } });
    await openAiTab(user);
    await user.click(await screen.findByRole('button', { name: 'Avis IA : répondre ou non ?' }));
    await waitFor(() => expect(calls('POST /v1/ai/tender-go')).toHaveLength(1));
    const card = await screen.findByRole('region', { name: "Avis de l'IA" });
    expect(card).toHaveTextContent('À voir');
    expect(card).toHaveTextContent('Délai court, qualification à confirmer.');
    expect(card).toHaveTextContent('Délai de 7 jours');
    expect(card).toHaveTextContent("L'IA conseille, c'est vous qui décidez.");
    expect(calls('tenders.decide_go')).toHaveLength(0);
    // the form's own Go button is still the only way to decide
    expect(screen.getAllByRole('button', { name: "Répondre à l'appel d'offres" }).length).toBeGreaterThan(0);
    expect(calls('tenders.decide_go')).toHaveLength(0);
  });

  it('ai_unavailable (503) and ai_busy said in French; the same event id goes again on retry after a lost answer', async () => {
    const { user, calls } = renderAt(TENDER2, {
      routes: {
        'POST /v1/ai/tender-go': [
          { status: 502, body: {} },
          { status: 503, body: { code: 'ai_unavailable' } },
          { status: 409, body: { code: 'ai_busy' } },
        ],
      },
    });
    await openAiTab(user);
    const go = await screen.findByRole('button', { name: 'Avis IA : répondre ou non ?' });
    await user.click(go);
    expect(await screen.findByText(/Pas de réponse du serveur/)).toBeInTheDocument();
    await waitFor(() => expect(go).toBeEnabled());
    await user.click(go);
    expect(await screen.findByText("L'IA n'est pas disponible sur ce serveur pour le moment. Réessayez plus tard.")).toBeInTheDocument();
    await waitFor(() => expect(go).toBeEnabled());
    await user.click(go);
    expect(await screen.findByText(/Une tâche IA est déjà en cours/)).toBeInTheDocument();
    const ids = calls('POST /v1/ai/tender-go').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(ids[1]).toBe(ids[0]); // lost answer: same event
    expect(ids[2]).not.toBe(ids[1]); // ai_unavailable wrote nothing: a new event
  });
});

describe('Configuration › Coûts IA', () => {
  it('menu only with ai_log.view (the owner); the page shows nothing to a non-owner', async () => {
    expect(JSON.stringify(visibleMenu(MARCHES, new Set(ROLE_CODES.owner)))).not.toContain('"couts-ia"');
    expect(JSON.stringify(visibleMenu(MARCHES, new Set([...ROLE_CODES.owner, 'ai_log.view'])))).toContain('"couts-ia"');
    const { calls } = renderAt('/a/marches/couts-ia', { extraCodes: ['ai_log.view'], owner: false });
    expect(await screen.findByText('Page réservée au propriétaire de la société.')).toBeInTheDocument();
    expect(calls('ai.usage_summary')).toHaveLength(0);
  });

  it('owner: limit and spend in USD, per month / task / model, the last calls', async () => {
    renderAt('/a/marches/couts-ia', { extraCodes: ['ai_log.view'] });
    expect(await screen.findByText('20,00 USD')).toBeInTheDocument();
    expect(screen.getByText(/sont en dollars américains \(USD\), car le fournisseur d'IA facture en dollars/)).toBeInTheDocument();
    const flat = (s: string | null) => (s ?? '').replace(/\s/g, ' ');
    expect(flat(document.body.textContent)).toContain('3,46 USD');
    const months = screen.getByRole('table', { name: 'Par mois, tâche et modèle' });
    // UI sweep C: French grouping with a space, never the browser's dot (120.000)
    expect(flat(months.textContent)).toContain('120 000');
    expect(flat(months.textContent)).not.toContain('120.000');
    expect(months).toHaveTextContent('Lecture du dossier');
    const recent = screen.getByRole('table', { name: 'Derniers appels' });
    expect(recent).toHaveTextContent('18/11/2026 10:05');
    expect(flat(recent.textContent)).toContain('1,15 USD');
    expect(months).toHaveTextContent('Claude');
    expect(recent).toHaveTextContent('Claude');
    expect(document.body.textContent).not.toContain('claude-sonnet-5-5');
    noRawKeys();
  });
});
