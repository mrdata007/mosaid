// C1 (web half): Configuration › Acheteurs publics (public_buyers.set: an existing customer marked with its type,
// the type changed, the mark taken off; read-only without partners.edit) and a won tender's next steps ("Créer le
// projet" / "Créer le devis": the new form opened with the tender's data in the navigation state, nothing written;
// the customer only when the tender is tied to one, the project only when the tender has one).
import { mePermissions, projectsGet, publicBuyersSet } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { grants } from '../../permissions';
import { parseProjectPrefill, projectDraft, projectFromPrefill } from '../../projets/projects';
import { APPS } from '../../registry';
import { DEVIS_FORM, parseQuotePrefill, quoteFromPrefill } from '../../ventes/devis.form';
import { customersServer, demoCustomers } from '../../ventes/clients.fixtures';
import { markBuyerInput, unmarkBuyerInput } from '../buyers';
import { CONTRACT_CODES, contractsServer, WON_TENDER_ID } from '../contract-fixtures';
import { marchesServer, ROLE_CODES } from '../fixtures';
import type { Tender } from '../logic';
import { NEW_PROJECT_PATH, NEW_QUOTE_PATH, projectNameOf, projectState, quoteState, refOf } from '../next';
import { tenderActions } from '../tenders';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const PROJECT = '00000000-0000-4000-8000-00000000c001';
/** The fixtures' public buyers (marches/fixtures.ts buyerId: block 8685). */
const buyerId = (n: number) => `00000000-0000-4000-8685-${String(n).padStart(12, '0')}`;
const NEXT_CODES = [...CONTRACT_CODES.owner, 'projects.manage'];
/** The customer behind the tender's buyer, under its OWN name (not the tender's free-text "Commune Démo"). */
const BUYER_NAME = 'Commune Démo (fiche client)';

function renderAt(path: string, opts: { codes?: readonly string[]; first?: FixtureEntry[]; won?: boolean; projectId?: string } = {}) {
  const codes = opts.codes ?? NEXT_CODES;
  const mp = marchesServer({ codes });
  const cs = opts.won ? contractsServer(mp, { withWonTender: true, codes }) : null;
  // the won tender (its lines are imported while it is open, then it is won)
  if (opts.won) Object.assign(mp.tenders.find((t) => t.id === WON_TENDER_ID)!, { stage: 'gagne', projectId: opts.projectId ?? null });
  const customers = [...demoCustomers(), { ...demoCustomers()[0]!, id: buyerId(1), name: BUYER_NAME }];
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...mp.entries, ...(cs?.entries ?? []), ...customersServer(customers).entries, ...chatterServer().entries],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, mp, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const tender = (o: Partial<Tender> = {}) => ({ reference: 'AO 03/2026', object: 'Travaux de terrassement', buyerName: 'Commune Démo', buyerCustomerId: buyerId(1), projectId: null, ...o }) as unknown as Tender;

describe('C1a public buyers (pure)', () => {
  it('mark with a type (or none), take the mark off with the type null', () => {
    expect(markBuyerInput(buyerId(1), 'collectivite')).toEqual({ customerId: buyerId(1), isPublicBuyer: true, buyerType: 'collectivite' });
    expect(markBuyerInput(buyerId(1), '')).toEqual({ customerId: buyerId(1), isPublicBuyer: true, buyerType: null });
    expect(markBuyerInput(buyerId(1), 'nimporte')).toEqual({ customerId: buyerId(1), isPublicBuyer: true, buyerType: null });
    expect(unmarkBuyerInput(buyerId(2))).toEqual({ customerId: buyerId(2), isPublicBuyer: false, buyerType: null });
    for (const i of [markBuyerInput(buyerId(1), 'etat'), unmarkBuyerInput(buyerId(1))]) expect(publicBuyersSet.input.safeParse(i).success).toBe(true);
  });
});

describe('C1a Configuration › Acheteurs publics', { timeout: 60_000 }, () => {
  it('lists the buyers; adds an existing customer with its type; takes a mark off', async () => {
    const customer = demoCustomers()[0]!;
    const { user, calls } = renderAt('/a/marches/configuration', { first: [fixture(publicBuyersSet, { ok: true })] });
    const block = await screen.findByRole('region', { name: "Maîtres d'ouvrage publics" }, { timeout: 20_000 });
    const table = await within(block).findByRole('table', { name: "Maîtres d'ouvrage publics" });
    expect(within(table).getByText('Commune Démo')).toBeInTheDocument();
    expect(within(table).getByText('Collectivité')).toBeInTheDocument();
    await user.click(within(block).getByRole('button', { name: "Ajouter un maître d'ouvrage public" }));
    const d = await screen.findByRole('dialog', { name: "Ajouter un maître d'ouvrage public" });
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    expect(within(d).getByText('Choisissez un client.')).toBeInTheDocument();
    await user.type(within(d).getByLabelText('Client'), customer.name.slice(0, 4));
    await user.click(await within(d).findByRole('button', { name: customer.name }));
    await user.selectOptions(within(d).getByLabelText("Type de maître d'ouvrage"), 'etat');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('public_buyers.set')).toHaveLength(1));
    expect(calls('public_buyers.set')[0]!.input).toEqual({ customerId: customer.id, isPublicBuyer: true, buyerType: 'etat' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: "Ajouter un maître d'ouvrage public" })).toBeNull());
    await user.click(within(table).getByRole('button', { name: 'Retirer : Office Démo' }));
    const r = await screen.findByRole('dialog', { name: "Retirer le maître d'ouvrage public" });
    await user.click(within(r).getByRole('button', { name: 'Retirer' }));
    await waitFor(() => expect(calls('public_buyers.set')).toHaveLength(2));
    expect(calls('public_buyers.set')[1]!.input).toEqual({ customerId: buyerId(2), isPublicBuyer: false, buyerType: null });
    expect(document.body.textContent ?? '').not.toMatch(/marches:/);
  });

  it('read only without partners.edit (no add, no remove)', async () => {
    renderAt('/a/marches/configuration', { codes: ROLE_CODES.owner.filter((c) => c !== 'partners.edit') });
    const block = await screen.findByRole('region', { name: "Maîtres d'ouvrage publics" }, { timeout: 20_000 });
    await within(block).findByText('Commune Démo');
    expect(within(block).queryByRole('button', { name: "Ajouter un maître d'ouvrage public" })).toBeNull();
    expect(within(block).queryByRole('button', { name: /^Retirer/ })).toBeNull();
  });
});

describe('C1b next steps of a won tender (pure)', () => {
  it('the project name is reference — object, 120 characters at most; the customer only when tied', () => {
    expect(projectNameOf(tender())).toBe('AO 03/2026 — Travaux de terrassement');
    const long = projectNameOf(tender({ object: 'x'.repeat(300) }));
    expect(long).toHaveLength(120);
    expect(long.endsWith('…')).toBe(true);
    // a record goes in only with its id AND its own name read
    expect(refOf(buyerId(1), BUYER_NAME)).toEqual({ id: buyerId(1), name: BUYER_NAME });
    expect(refOf(buyerId(1), null)).toBeNull();
    expect(refOf(null, BUYER_NAME)).toBeNull();
  });

  it('the states read back by the new forms; anything else starts an empty form', () => {
    const p = parseProjectPrefill(projectState(tender(), BUYER_NAME));
    expect(p).toEqual({ name: 'AO 03/2026 — Travaux de terrassement', description: 'Travaux de terrassement', customer: { id: buyerId(1), name: BUYER_NAME } });
    expect(projectFromPrefill(projectDraft(null), p!)).toMatchObject({ name: 'AO 03/2026 — Travaux de terrassement', description: 'Travaux de terrassement', customer: { value: buyerId(1), label: BUYER_NAME }, manager: null });
    expect(parseProjectPrefill(projectState(tender({ buyerCustomerId: null }), null))?.customer).toBeNull();
    // the customer's name not read: no customer (never the tender's buyer text)
    expect(parseProjectPrefill(projectState(tender(), null))?.customer).toBeNull();
    for (const bad of [null, {}, { prefill: 1 }, { prefill: '{' }, { prefill: JSON.stringify({ name: '', description: '', customer: null }) }, { prefill: JSON.stringify({ name: 'A', description: '', customer: { id: 'x', name: 'B' } }) }])
      expect(parseProjectPrefill(bad)).toBeNull();

    const q = parseQuotePrefill(quoteState(tender({ projectId: PROJECT }), BUYER_NAME, 'Chantier terrassement'));
    expect(q).toEqual({ customer: { id: buyerId(1), name: BUYER_NAME }, project: { id: PROJECT, name: 'Chantier terrassement' } });
    expect(quoteFromPrefill(DEVIS_FORM.toDraft(null), q!)).toMatchObject({ customer: { value: buyerId(1) }, project: { value: PROJECT, label: 'Chantier terrassement' }, lines: [] });
    // the project's own name not read: no project (never the tender's reference standing for it)
    expect(parseQuotePrefill(quoteState(tender({ projectId: PROJECT }), BUYER_NAME, null))?.project).toBeNull();
    expect(parseQuotePrefill(quoteState(tender({ buyerCustomerId: null }), null, null))).toBeNull();
    expect(parseQuotePrefill({ prefill: JSON.stringify({ customer: { id: 'nope', name: 'X' }, project: null }) })).toBeNull();
  });

  it('the new quote is sent with the project; nothing else changes', async () => {
    const sent: unknown[] = [];
    const client = { callOp: async (_op: unknown, input: unknown) => (sent.push(input), { id: PROJECT }), route: async () => null } as never;
    const d = { ...quoteFromPrefill(DEVIS_FORM.toDraft(null), parseQuotePrefill(quoteState(tender({ projectId: PROJECT }), BUYER_NAME, 'P'))!), validUntil: null };
    d.lines = [{ ...DEVIS_FORM.lines!.newLine(), description: 'Lot 1', price: '100' }];
    await DEVIS_FORM.save(client, d, null);
    expect(sent[0]).toMatchObject({ customerId: buyerId(1), projectId: PROJECT });
  });

  it('the buttons: only on a won tender, the project only when it has none, each by its own right', () => {
    const ids = (t: Tender, codes: readonly string[]) => tenderActions(t).filter((a) => grants(new Set(codes), a.needs ?? [])).map((a) => a.id);
    const won = { ...tender(), stage: 'gagne', canManage: true, canSubmit: true } as Tender;
    expect(ids(won, NEXT_CODES)).toEqual(expect.arrayContaining(['createProject', 'createQuote']));
    expect(ids({ ...won, projectId: PROJECT }, NEXT_CODES)).not.toContain('createProject');
    expect(ids({ ...won, projectId: PROJECT }, NEXT_CODES)).toContain('createQuote');
    expect(ids(won, ['tenders.view', 'tenders.manage'])).not.toEqual(expect.arrayContaining(['createProject']));
    expect(ids(won, ['tenders.view', 'tenders.manage'])).not.toContain('createQuote');
    expect(ids({ ...won, stage: 'depose' } as Tender, NEXT_CODES)).not.toContain('createQuote');
  });
});

describe('C1b next steps of a won tender (screen)', { timeout: 60_000 }, () => {
  it('"Créer le projet": says what is filled, opens the new project form with the state; nothing written', async () => {
    const { user, router, calls, mp } = renderAt(`/a/marches/appels-offres/${WON_TENDER_ID}`, { won: true });
    const won = mp.tenders.find((t) => t.id === WON_TENDER_ID)!;
    await user.click(await screen.findByRole('button', { name: 'Créer le projet' }, { timeout: 15_000 }));
    const d = await screen.findByRole('dialog', { name: 'Créer le projet' });
    expect(await within(d).findByText(`Client : ${BUYER_NAME}`)).toBeInTheDocument();
    await user.click(within(d).getByRole('button', { name: 'Ouvrir le formulaire' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(NEW_PROJECT_PATH));
    expect(router.state.location.state).toEqual(projectState(won as unknown as Tender, BUYER_NAME));
    expect(calls('projects.create')).toHaveLength(0);
  });

  it('"Créer le devis": the new quote form with the customer (no project yet)', async () => {
    const { user, router, calls } = renderAt(`/a/marches/appels-offres/${WON_TENDER_ID}`, { won: true });
    await user.click(await screen.findByRole('button', { name: 'Créer le devis' }, { timeout: 15_000 }));
    const d = await screen.findByRole('dialog', { name: 'Créer le devis' });
    expect(within(d).getByText(/^Sans projet/)).toBeInTheDocument();
    await within(d).findByText(`Client : ${BUYER_NAME}`);
    await user.click(within(d).getByRole('button', { name: 'Ouvrir le formulaire' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(NEW_QUOTE_PATH));
    expect(parseQuotePrefill(router.state.location.state)).toEqual({ customer: { id: buyerId(1), name: BUYER_NAME }, project: null });
    expect(calls('quotes.create')).toHaveLength(0);
  });

  it('"Créer le devis": a project whose projects.get fails is left out; the tender reference never stands for it', async () => {
    const { user, router } = renderAt(`/a/marches/appels-offres/${WON_TENDER_ID}`, { won: true, projectId: PROJECT, first: [failure(projectsGet, 404, 'not_found')] });
    await user.click(await screen.findByRole('button', { name: 'Créer le devis' }, { timeout: 15_000 }));
    const d = await screen.findByRole('dialog', { name: 'Créer le devis' });
    expect(await within(d).findByText(/^Projet non repris/)).toBeInTheDocument();
    await within(d).findByText(`Client : ${BUYER_NAME}`);
    expect(within(d).queryByText(/AO 03\/2026/)).toBeNull();
    await user.click(within(d).getByRole('button', { name: 'Ouvrir le formulaire' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(NEW_QUOTE_PATH));
    expect(parseQuotePrefill(router.state.location.state)).toEqual({ customer: { id: buyerId(1), name: BUYER_NAME }, project: null });
  });
});
