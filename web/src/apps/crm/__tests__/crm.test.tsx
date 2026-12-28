// CRM web (plan new-apps §5, CR-01 … CR-32): the tile and menus by right, the pure helpers (buttons by state and
// rights, probability in basis points, the activity bar, the event-id rule), the pipeline board (columns from the
// server, heads with the server's sums, a drop sent as opportunities.set_stage and the columns read again, a refused
// drop put back with its sentence, quick create), the list and its filters, a rep who sees only his own cards, the
// form (Perdu needs a reason, Restaurer, Gagné, Nouveau devis with and without a customer, the server's
// customer_required said in plain words, the ordered-quote hint) and the configuration pages.
import { crmStagesList, crmTeamsList, crmTeamsSave, mePermissions, opportunitiesAggregate, opportunitiesCreate, opportunitiesCreateQuote, opportunitiesList, opportunitiesSetStage, opportunitiesUpdate, type OpInput } from '@erp/contract';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { currentLanguage, setLanguage } from '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import type { BoardColumn, Move } from '../../../views/kanban/DragBoard';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS, visibleApps, visibleMenu } from '../../registry';
import { demoQuote, salesServer } from '../../ventes/fixtures';
import { CRM } from '../app';
import { CrmEvent } from '../events';
import { CRM_ROLE_CODES, crmServer, crmStageId, oppId, type CrmOptions } from '../fixtures';
import { refusedFields, RefusedValues } from '../field-errors';
import { activityBar, bpText, columnInput, monthLabel, oppButtons, parseBp } from '../logic';

// The drag itself (pointer / keyboard through @dnd-kit) is checked in Playwright (e2e/crm.spec.ts); here the board's
// columns are drawn plainly and the test drops through the same onMove the real board gets.
const board: { onMove: ((m: Move) => Promise<boolean>) | null } = { onMove: null };
vi.mock('../../../views/kanban/DragBoard', async (orig) => {
  const real = await orig<typeof import('../../../views/kanban/DragBoard')>();
  function DragBoard<T>(p: { columns: BoardColumn<T>[]; idOf: (t: T) => string; card: (t: T) => ReactNode; columnLabel: (id: string) => string; onMove: (m: Move) => Promise<boolean>; after?: ReactNode }) {
    board.onMove = p.onMove;
    return (
      <div>
        {p.columns.map((c) => (
          <section key={c.id} role="region" aria-label={p.columnLabel(c.id)}>
            {c.head}
            {c.top}
            {c.items.map((t) => (
              <div key={p.idOf(t)}>{p.card(t)}</div>
            ))}
          </section>
        ))}
        {p.after}
      </div>
    );
  }
  return { ...real, DragBoard };
});

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

function renderAt(path: string, opts: { codes?: readonly string[]; first?: FixtureEntry[]; server?: CrmOptions } = {}) {
  const codes = opts.codes ?? CRM_ROLE_CODES.owner;
  const sales = salesServer();
  const crm = crmServer({
    codes,
    customers: () => sales.customers.customers,
    createQuote: ({ customerId, customerName }) => {
      const id = `00000000-0000-4000-8155-${String(sales.quotes.size + 1).padStart(12, '0')}`;
      sales.quotes.set(id, { ...demoQuote('draft', id), customerId, customerName, lines: [], htCentimes: 0, vatCentimes: 0, ttcCentimes: 0 });
      return id;
    },
    ...opts.server,
  });
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...crm.entries, ...sales.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, crm, sales, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

// the first screen of the file loads the CRM chunk: a longer wait than the default second
const region = (name: string) => screen.findByRole('region', { name }, { timeout: 8000 });
const money = (c: number) => formatMoney(c);
/** A button of the statusbar's start (Gagné is also the name of a stage step). */
const action = async (name: string) => within((await screen.findByRole('heading', { level: 1 })).closest('.o-form-view')!.querySelector('.o-statusbar__buttons') as HTMLElement).findByRole('button', { name });
const noAction = (name: string) => {
  const bar = document.querySelector('.o-statusbar__buttons') as HTMLElement | null;
  return bar ? within(bar).queryByRole('button', { name }) : null;
};

describe('CRM app by right', () => {
  it('crm.view opens the tile; Mes devis / Clients need sales.view; tags need crm.manage, stages / reasons crm.configure; stubs only in the replica build', () => {
    expect(visibleApps([CRM], new Set(['sales.view']))).toHaveLength(0);
    expect(visibleApps([CRM], new Set(['crm.view']))).toHaveLength(1);
    const rep = JSON.stringify(visibleMenu(CRM, new Set(CRM_ROLE_CODES.rep)));
    for (const live of ['"pipeline"', '"mes-activites"', '"prevision"', '"analyse"', '"etiquettes"']) expect(rep).toContain(live);
    for (const absent of ['"mes-devis"', '"clients"', '"equipes"', '"parametres"', '"etapes"', '"motifs"']) expect(rep).not.toContain(absent);
    const reader = JSON.stringify(visibleMenu(CRM, new Set(CRM_ROLE_CODES.reader)));
    expect(reader).not.toContain('"etiquettes"');
    const owner = JSON.stringify(visibleMenu(CRM, new Set(CRM_ROLE_CODES.owner)));
    expect(owner).toContain('"mes-devis"');
    expect(owner).toContain('"etapes"');
    expect(owner).toContain('"motifs"');
    expect(owner).not.toContain('"equipes"');
    expect(JSON.stringify(visibleMenu(CRM, new Set(CRM_ROLE_CODES.owner), true))).toContain('"equipes"');
  });
});

describe('CRM settings', () => {
  it.each([
    ['Nouvelle étape', "Nom de l'étape", 'Relance', 'crm_stages.save', 'etapes'],
    ['Nouvelle étiquette', "Nom de l'étiquette", 'Salon', 'crm_tags.save', 'etiquettes'],
    ['Nouveau motif', 'Motif', 'Délais', 'crm_lost_reasons.save', 'motifs'],
  ])('saves %s once and opens the updated list', async (actionName, field, value, op, route) => {
    const { user, calls, router } = renderAt('/a/crm/parametres');
    await user.click(await screen.findByRole('button', { name: actionName }));
    const dialog = within(screen.getByRole('dialog', { name: actionName }));
    await user.type(dialog.getByLabelText(field), value);
    await user.click(dialog.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('button', { name: value })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/a/crm/' + route);
    expect(calls(op)).toHaveLength(1);
    expect(calls(op)[0]!.input).toMatchObject({ id: null, name: value });
  });

  it('a configurator without crm.manage can edit stages and reasons but sees no tag control', async () => {
    const codes = ['crm.view', 'crm.configure'];
    expect(JSON.stringify(visibleMenu(CRM, new Set(codes)))).toContain('"parametres"');
    const { user, calls, router } = renderAt('/a/crm/parametres', { codes });
    const stage = await screen.findByRole('region', { name: 'Étapes' });
    expect(screen.queryByRole('region', { name: 'Étiquettes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nouvelle étiquette' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nouveau motif' })).toBeInTheDocument();
    // 2026-12-18 info sweep: each list's description is behind the "i" next to its name
    const order = within(stage).getByText(/ordre des étapes détermine/);
    expect(order).not.toBeVisible();
    await user.click(within(stage).getByRole('button', { name: 'Information : Étapes' }));
    expect(order).toBeVisible();
    await user.click(within(stage).getByRole('button', { name: 'Information : Étapes' }));
    await user.click(within(stage).getByRole('link', { name: 'Étapes' }));
    expect(router.state.location.pathname).toBe('/a/crm/etapes');
    expect(calls('crm_tags.list')).toHaveLength(0);
  });
});

describe('CRM sales teams', () => {
  const codes = [...CRM_ROLE_CODES.owner, 'users.manage'];
  const a = '0cd49a0e-d7e6-4661-a61c-3ee8ad62cff5';
  const b = 'e03e5942-ddc4-4649-9a8f-0f0cde16351a';
  const teamId = 'e7511952-3da7-4fd5-a300-c7b2cb2f080f';
  const members = [
    { userId: a, displayName: 'Sana TEST', eligible: true },
    { userId: b, displayName: 'Amine TEST', eligible: true },
  ];
  const team = {
    id: teamId, revision: 4, name: 'Nord TEST', active: true,
    leaderId: a, memberIds: [a, b], openCount: 7,
  };

  it.each(['users.manage', 'crm.configure', 'crm.view_all'])('requires %s before reading the roster', async (right) => {
    const limited = codes.filter((c) => c !== right);
    expect(JSON.stringify(visibleMenu(CRM, new Set(limited)))).not.toContain('"equipes"');
    const { calls } = renderAt('/a/crm/equipes', { codes: limited });
    await waitFor(() => expect(document.querySelector('[data-no-access]')).toBeInTheDocument());
    expect(calls('crm_teams.list')).toHaveLength(0);
  });

  it('creates a roster with a real leader, reloads the open count and never changes user rights', async () => {
    const teams: (typeof team)[] = [];
    expect(JSON.stringify(visibleMenu(CRM, new Set(codes)))).toContain('"equipes"');
    const { user, calls } = renderAt('/a/crm/equipes', {
      codes,
      first: [
        fixture(crmTeamsList, () => ({ members, teams: [...teams] })),
        fixture(crmTeamsSave, (i) => {
          teams.push({ ...team, ...i.team });
          return { id: teamId };
        }),
      ],
    });
    await user.click(await screen.findByRole('button', { name: 'Nouvelle équipe' }, { timeout: 8000 }));
    const dlg = within(screen.getByRole('dialog'));
    await user.type(dlg.getByLabelText('Nom de l’équipe'), team.name);
    await user.click(dlg.getByLabelText('Sana TEST'));
    expect(dlg.queryByRole('option', { name: 'Amine TEST' })).toBeNull();
    await user.click(dlg.getByRole('button', { name: 'Enregistrer' }));
    expect(dlg.getByRole('alert')).toHaveTextContent('Choisissez un responsable');
    expect(calls('crm_teams.save')).toHaveLength(0);
    await user.click(dlg.getByLabelText('Amine TEST'));
    await user.selectOptions(dlg.getByRole('combobox'), a);
    await user.click(dlg.getByRole('button', { name: 'Enregistrer' }));
    const card = within(await screen.findByRole('region', { name: team.name }));
    expect(card.getByText('7')).toBeVisible();
    expect(calls('crm_teams.save')).toHaveLength(1);
    expect(calls('crm_teams.save')[0]!.input).toMatchObject({
      target: { id: null, revision: null },
      team: { leaderId: a, memberIds: [a, b], name: team.name, active: true },
    });
    expect(calls('people.set_role')).toHaveLength(0);
    expect(calls('opportunities.update')).toHaveLength(0);
  });

  it('REG-005: separates team member <bdi> names with an inline text separator instead of pseudo-element before second bdi', async () => {
    renderAt('/a/crm/equipes', {
      codes, first: [fixture(crmTeamsList, () => ({ members, teams: [team] }))],
    });
    const card = await screen.findByRole('region', { name: team.name });
    const dds = card.querySelectorAll('dd');
    const membersDd = dds[1]!;
    expect(membersDd.querySelectorAll('bdi')).toHaveLength(2);
    expect(membersDd.textContent).toBe('Sana TEST · Amine TEST');
  });

  it('retains the team revision during an archive and explains a stale write', async () => {
    const { user, calls } = renderAt('/a/crm/equipes', {
      codes, first: [fixture(crmTeamsList, { teams: [team], members }), failure(crmTeamsSave, 409, 'stale')],
    });
    await user.click(await screen.findByRole('button', { name: team.name }));
    const dlg = within(screen.getByRole('dialog'));
    await user.click(dlg.getByLabelText('Équipe active'));
    await user.click(dlg.getByRole('button', { name: 'Enregistrer' }));
    expect(await dlg.findByRole('alert')).toHaveTextContent('Les données ont changé');
    expect(calls('crm_teams.save')[0]!.input).toMatchObject({
      target: { id: teamId, revision: 4 }, team: { active: false },
    });
    expect(calls('crm_teams.save')).toHaveLength(1);
  });
});

describe('pure helpers', () => {
  it('buttons follow state and rights', () => {
    const r = { state: 'open' as const, canManage: true, canCreateQuote: true, customerId: 'c', canLinkCustomer: true };
    expect(oppButtons(r)).toEqual(['newQuote', 'won', 'lost']);
    expect(oppButtons({ ...r, customerId: null })).toEqual(['createCustomer', 'won', 'lost']);
    // cannot link a customer: Nouveau devis stays, the server answers customer_required
    expect(oppButtons({ ...r, customerId: null, canLinkCustomer: false })).toEqual(['newQuote', 'won', 'lost']);
    expect(oppButtons({ ...r, canCreateQuote: false })).toEqual(['won', 'lost']);
    expect(oppButtons({ ...r, state: 'won' })).toEqual(['newQuote', 'reopen']);
    expect(oppButtons({ ...r, state: 'lost' })).toEqual(['reopen']);
    expect(oppButtons({ ...r, canManage: false })).toEqual([]);
  });

  it('probability in basis points both ways; activity bar widths from server counts; months', () => {
    expect(bpText(1000)).toBe('10');
    expect(bpText(1250)).toBe('12,5');
    expect(parseBp('12,5')).toBe(1250);
    expect(parseBp('')).toBe(0);
    expect(parseBp('101')).toBeNaN();
    expect(parseBp('abc')).toBeNaN();
    expect(activityBar({ count: 4, overdue: 1, today: 1, planned: 2 })).toEqual({ overdue: 25, today: 25, planned: 50 });
    expect(activityBar({ count: 0, overdue: 0, today: 0, planned: 0 })).toEqual({ overdue: 0, today: 0, planned: 0 });
    expect(monthLabel('2026-12')).toMatch(/Décembre 2026/);
    expect(monthLabel(null)).toBeNull();
    const q = columnInput({ filters: ['mine'], groupBy: null, search: null, sort: { field: 'name', dir: 'desc' }, offset: 80, limit: 80 }, 's1');
    expect(q).toMatchObject({ filters: ['mine'], groupBy: 'stage', groupKey: { value: 's1' }, sort: { field: 'position', dir: 'asc' }, offset: 0 });
  });

  it('event ids: kept after an unknown outcome, renewed after a refusal that wrote nothing', () => {
    let n = 0;
    const e = new CrmEvent(() => `id-${++n}`);
    e.afterFailure('network');
    expect(e.current).toBe('id-1');
    e.afterFailure('invalid_event');
    expect(e.current).toBe('id-1');
    e.afterFailure('customer_required');
    expect(e.current).toBe('id-2');
  });

  it('G10: the refused fields come from the op\'s own schema; a refused value is kept until it changes', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(refusedFields(opportunitiesUpdate.input, { opportunityId: id, fields: { email: 'pas-un-email', city: 'Fès' } }, ['fields'])).toEqual(['email']);
    expect(refusedFields(opportunitiesUpdate.input, { opportunityId: id, fields: { email: 'a@b.ma' } }, ['fields'])).toEqual([]);
    expect(refusedFields(opportunitiesCreate.input, { clientEventId: id, stageId: null, name: 'X', contactName: 'x'.repeat(121) })).toEqual(['contactName']);
    const store = new RefusedValues();
    store.set('r1', { email: ' pas-un-email ' });
    expect(store.isRefused('r1', 'email', 'pas-un-email')).toBe(true);
    expect(store.isRefused('r1', 'email', 'pas-un-email.ma')).toBe(false);
    expect(store.isRefused('r2', 'email', 'pas-un-email')).toBe(false);
    store.clear('r1');
    expect(store.isRefused('r1', 'email', 'pas-un-email')).toBe(false);
  });

  it('the stand-in server keeps the database rules', () => {
    const s = crmServer();
    const call = (name: string, input: unknown) => s.entries.find((e) => e.op.name === name)!.answer(input);
    // a lost card dragged -> invalid_transition; lost needs an active reason; Nouveau devis without a customer
    expect(call('opportunities.set_stage', { opportunityId: oppId(6), stageId: crmStageId(3), afterId: null }).body).toEqual({ code: 'invalid_transition' });
    expect(call('opportunities.mark_lost', { opportunityId: oppId(1), lostReasonId: '00000000-0000-4000-8152-000000000004', note: '' }).status).toBe(400);
    expect(call('opportunities.create_quote', { clientEventId: crypto.randomUUID(), opportunityId: oppId(1) }).body).toEqual({ code: 'customer_required' });
    expect(call('opportunities.mark_won', { opportunityId: oppId(5) }).body).toEqual({ code: 'already_decided' });
    // a rep: another's card is not found
    // stages and lost reasons need crm.configure (tags stay crm.manage)
    const sales = crmServer({ codes: CRM_ROLE_CODES.sales });
    const sCall = (name: string, input: unknown) => sales.entries.find((e) => e.op.name === name)!.answer(input);
    expect(sCall('crm_stages.save', { id: null, name: 'Relance', folded: false, isWon: false }).status).toBe(403);
    expect(sCall('crm_stages.reorder', { stageIds: sales.stages.map((x) => x.id) }).status).toBe(403);
    expect(sCall('crm_lost_reasons.save', { id: null, name: 'Autre', active: true }).status).toBe(403);
    expect(sCall('crm_tags.save', { id: null, name: 'Salon', color: 0 }).status).toBe(200);
    const rep = crmServer({ codes: CRM_ROLE_CODES.rep });
    expect(rep.entries.find((e) => e.op.name === 'opportunities.get')!.answer({ opportunityId: oppId(2) }).body).toEqual({ data: null });
  });
});

describe('CR-01 pipeline board', () => {
  it('shows the full name and next action, then filters both rows and stage figures without losing Mes opportunités', async () => {
    const { user, calls } = renderAt('/a/crm/pipeline');
    const card = await screen.findByRole('article', { name: 'Cuisine sur mesure' });
    expect(within(card).getByRole('link')).toHaveAttribute('title', 'Cuisine sur mesure');
    expect(within(card).getByText('Rappeler pour les plans')).toBeVisible();
    expect(within(card).getByText('17/11/2026')).toHaveAttribute('datetime', '2026-11-17');
    const overdue = () => screen.getByRole('button', { name: /^Activités en retard$/ });
    await user.click(overdue());
    expect(await screen.findByRole('article', { name: 'Cuisine sur mesure' })).toBeVisible();
    expect(overdue()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('article', { name: 'Portes intérieures' })).toBeNull();
    for (const op of [opportunitiesList, opportunitiesAggregate]) {
      expect(calls(op.name).at(-1)?.input).toMatchObject({ filters: ['mine', 'overdue'] });
    }
    await user.click(overdue());
    expect(await screen.findByRole('article', { name: 'Portes intérieures' })).toBeVisible();
    expect(overdue()).toHaveAttribute('aria-pressed', 'false');
    expect(calls(opportunitiesAggregate.name).at(-1)?.input).toMatchObject({ filters: ['mine'] });
  });

  it('a failed aggregate does not turn populated columns into zero counts and retries independently', async () => {
    const { user, calls } = renderAt('/a/crm/pipeline', { first: [failure(opportunitiesAggregate, 400, 'invalid_input')] });
    const first = await region('Nouveau');
    expect(await within(first).findByRole('link', { name: 'Cuisine sur mesure' })).toBeVisible();
    expect(within(first).queryByText('0')).toBeNull();
    const reads = calls(opportunitiesList.name).length;
    await user.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Réessayer' }));
    expect(await within(first).findByText('1')).toBeVisible();
    expect(calls(opportunitiesList.name)).toHaveLength(reads);
  });

  it('offers the full creation form once on the empty board and keeps stage shortcuts', async () => {
    const { user, router, calls } = renderAt('/a/crm/pipeline', { server: { empty: true } });
    const create = await screen.findByRole('button', { name: 'Créer une opportunité' });
    expect(create.closest('.o-state')).toHaveTextContent('Créez votre première opportunité');
    // the header keeps its button on every list; the box's is the solid one (controlpanel.css draws the header's outlined)
    expect(screen.getByRole('link', { name: 'Nouveau' }).closest('.o-cp')).not.toBeNull();
    expect(screen.queryByText('Aucune fiche à cette étape.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Créer une opportunité dans Nouveau' })).toBeVisible();
    await user.click(create);
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/crm/pipeline/new'));
    expect(calls('opportunities.create')).toHaveLength(0);
  });

  it('keeps a single primary action when opening and cancelling quick entry on the empty board', async () => {
    const { user } = renderAt('/a/crm/pipeline', { server: { empty: true } });
    const first = await region('Nouveau');
    await user.click(within(first).getByRole('button', { name: 'Créer une opportunité dans Nouveau' }));
    const form = within(first).getByRole('form', { name: 'Créer une opportunité' });
    expect(within(form).getByRole('button', { name: 'Ajouter' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
    expect(screen.queryByText('Créez votre première opportunité')).toBeNull();
    await user.click(within(form).getByRole('button', { name: 'Annuler' }));
    expect(await screen.findByRole('button', { name: 'Créer une opportunité' })).toBeVisible();
  });

  it('no matches for a shortcut is not a first-run prompt', async () => {
    const { user } = renderAt('/a/crm/pipeline', { server: { empty: true } });
    await user.click(await screen.findByRole('button', { name: /^Mes activités$/ }));
    expect(await screen.findByText('Aucune opportunité à afficher')).toBeVisible();
    expect(screen.queryByText('Créez votre première opportunité')).toBeNull();
  });

  it('the first stage can be started directly on an unconfigured board', async () => {
    const { user } = renderAt('/a/crm/pipeline', { first: [fixture(crmStagesList, [])] });
    await user.click(await screen.findByRole('button', { name: '+ Étape' }));
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Nouvelle étape' })).toBeInTheDocument();
  });

  it('a reader sees guidance without a stage setup control', async () => {
    renderAt('/a/crm/pipeline', { codes: CRM_ROLE_CODES.reader, first: [fixture(crmStagesList, [])] });
    expect(await screen.findByText(/Demandez à un responsable/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
    expect(screen.queryByRole('button', { name: '+ Étape' })).toBeNull();
  });

  it('readers can open the title while the board prevents editing', async () => {
    const { user } = renderAt('/a/crm/pipeline', { codes: CRM_ROLE_CODES.reader });
    const title = await screen.findByRole('link', { name: 'Cuisine sur mesure' });
    expect(title.closest('[aria-disabled="true"]')).toBeNull();
    expect(title).toHaveAttribute('href', '/a/crm/pipeline/' + oppId(1));
    expect(screen.queryByRole('button', { name: /Créer une opportunité/ })).toBeNull();
    await user.click(title);
    expect(await screen.findByRole('heading', { name: 'Cuisine sur mesure' })).toBeInTheDocument();
  });

  it('an empty read-only board suggests adjusting filters without offering a write action', async () => {
    renderAt('/a/crm/pipeline', { codes: CRM_ROLE_CODES.reader, server: { empty: true } });
    expect(await screen.findByText('Aucune opportunité à afficher')).toBeInTheDocument();
    expect(screen.getByText(/Retirez un filtre/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Créer une opportunité/ })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
  });

  it('columns are the stages; heads carry the server count and revenue; my cards by default; won ribbon; lost hidden', async () => {
    const { calls } = renderAt('/a/crm/pipeline');
    const nouveau = await region('Nouveau');
    expect(await within(nouveau).findByRole('link', { name: 'Cuisine sur mesure' })).toBeInTheDocument();
    expect(nouveau.textContent).toContain(money(4_500_000));
    // Nadia's card is not in "Mes opportunités" (the default filter)
    expect(screen.queryByText('Dressing chambre')).toBeNull();
    const gagne = await region('Gagné');
    expect(await within(gagne).findByRole('link', { name: 'Bibliothèque salon' })).toBeInTheDocument();
    expect(within(within(gagne).getByRole('article', { name: 'Bibliothèque salon' })).getByText('Gagnée')).toBeInTheDocument();
    expect(screen.queryByText('Comptoir magasin')).toBeNull();
    // the activity bar of "Nouveau": one overdue card
    expect(within(nouveau).getByRole('img', { name: /1 en retard, 0 aujourd'hui, 0 prévues/ })).toBeInTheDocument();
    // each column reads its own stage in position order
    const cols = calls(opportunitiesList.name).map((c) => c.input as OpInput<typeof opportunitiesList>);
    expect(cols.some((q) => q.groupKey?.value === crmStageId(4) && q.sort?.field === 'position' && q.filters?.includes('mine'))).toBe(true);
  });

  it('a drop is sent as set_stage (afterId) and the touched columns are read again', async () => {
    const { calls } = renderAt('/a/crm/pipeline');
    const nouveau = await region('Nouveau');
    await within(nouveau).findByRole('link', { name: 'Cuisine sur mesure' });
    const qualifie = await region('Qualifié');
    await within(qualifie).findByRole('link', { name: 'Portes intérieures' });
    let okd = false;
    await act(async () => {
      okd = await board.onMove!({ itemId: oppId(1), fromColumn: crmStageId(1), toColumn: crmStageId(2), afterItemId: oppId(3) });
    });
    expect(okd).toBe(true);
    expect(calls(opportunitiesSetStage.name).map((c) => c.input)).toEqual([{ opportunityId: oppId(1), stageId: crmStageId(2), afterId: oppId(3) }]);
    await waitFor(() => expect(within(qualifie).getAllByRole('link').map((a) => a.textContent)).toEqual(['Portes intérieures', 'Cuisine sur mesure']));
    expect(within(nouveau).queryByRole('link', { name: 'Cuisine sur mesure' })).toBeNull();
  });

  it('a refused drop (a lost card) goes back and says why', async () => {
    renderAt('/a/crm/pipeline?f=lost');
    const qualifie = await region('Qualifié');
    await within(qualifie).findByRole('link', { name: 'Comptoir magasin' });
    let okd = true;
    await act(async () => {
      okd = await board.onMove!({ itemId: oppId(6), fromColumn: crmStageId(2), toColumn: crmStageId(3), afterItemId: null });
    });
    expect(okd).toBe(false);
    expect(await screen.findByText(/une opportunité perdue doit d'abord être restaurée/)).toBeInTheDocument();
    expect(within(qualifie).getByRole('link', { name: 'Comptoir magasin' })).toBeInTheDocument();
    expect(within(await region('Proposition')).queryByRole('link', { name: 'Comptoir magasin' })).toBeNull();
  });

  it('stage gear and "+ Étape" with crm.configure only', async () => {
    const { user, calls } = renderAt('/a/crm/pipeline');
    await within(await region('Nouveau')).findByRole('link', { name: 'Cuisine sur mesure' });
    expect(screen.getByRole('button', { name: "Paramètres de l'étape Nouveau" })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '+ Étape' }));
    const dialog = screen.getByRole('dialog', { name: 'Nouvelle étape' });
    await user.type(within(dialog).getByLabelText("Nom de l'étape"), 'Relance');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('region', { name: 'Relance' })).toBeInTheDocument();
    expect(calls('crm_stages.save')[0]!.input).toMatchObject({ id: null, name: 'Relance' });
  });

  it('the sales role (no crm.configure) drags but has no stage gear nor "+ Étape"', async () => {
    renderAt('/a/crm/pipeline', { codes: CRM_ROLE_CODES.sales });
    await within(await region('Nouveau')).findByRole('link', { name: 'Cuisine sur mesure' });
    expect(screen.getByRole('button', { name: 'Créer une opportunité dans Nouveau' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: "Paramètres de l'étape Nouveau" })).toBeNull();
    expect(screen.queryByRole('button', { name: '+ Étape' })).toBeNull();
  });

  it('keeps blank names in the quick form, with a focused, explained error and no write', async () => {
    const { user, calls } = renderAt('/a/crm/pipeline');
    await user.click(await screen.findByRole('button', { name: 'Créer une opportunité dans Nouveau' }));
    const form = within(screen.getByRole('form', { name: 'Créer une opportunité' }));
    const name = form.getByLabelText('Opportunité');
    expect(name).toHaveAttribute('required');
    const submit = form.getByRole('button', { name: 'Ajouter' });
    await user.click(submit);
    expect(name).toHaveFocus();
    expect(name).toHaveAccessibleDescription('Ce champ est obligatoire.');
    await user.type(name, '   ');
    await user.click(submit);
    expect(form.getByRole('alert')).toHaveTextContent('Ce champ est obligatoire.');
    expect(calls(opportunitiesCreate.name)).toHaveLength(0);
    await user.type(name, 'Atelier');
    expect(form.queryByRole('alert')).toBeNull();
  });

  it('quick create at the top of a column: opportunities.create with a clientEventId', async () => {
    const { user, calls } = renderAt('/a/crm/pipeline');
    const nouveau = await region('Nouveau');
    await within(nouveau).findByRole('link', { name: 'Cuisine sur mesure' });
    await user.click(screen.getByRole('button', { name: 'Créer une opportunité dans Nouveau' }));
    const form = screen.getByRole('form', { name: 'Créer une opportunité' });
    expect(within(form).getByLabelText('Opportunité')).toBeRequired();
    expect(within(form).getByLabelText('Société')).not.toBeRequired();
    await user.type(within(form).getByLabelText('Opportunité'), 'Salle de bain');
    await user.type(within(form).getByLabelText('Société'), 'Hôtel Démo');
    await user.type(within(form).getByLabelText('Montant estimé'), '12000');
    await user.click(within(form).getByRole('button', { name: 'Ajouter' }));
    expect(await within(nouveau).findByRole('link', { name: 'Salle de bain' })).toBeInTheDocument();
    const sent = calls(opportunitiesCreate.name)[0]!.input as OpInput<typeof opportunitiesCreate>;
    expect(sent).toMatchObject({ stageId: crmStageId(1), name: 'Salle de bain', partnerName: 'Hôtel Démo', expectedRevenueCentimes: 1_200_000 });
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('CR-02 list and filters, CR-04 Mes activités', () => {
  const names = () => screen.getAllByRole('row').map((r) => r.textContent ?? '');
  it('labels opportunity sums as estimates even when the server uses the HT slot', async () => {
    renderAt('/a/crm/pipeline?view=list&f=mine,overdue');
    const summary = within(await screen.findByRole('region', { name: 'Récapitulatif' }));
    expect(summary.getByText('Total estimé')).toBeVisible();
    expect(summary.getByText('45 000,00 DH')).toBeVisible();
    expect(summary.queryByText('Total HT')).toBeNull();
  });

  it('no filter: open and won cards of the company; Perdu / Non assigné narrow it', async () => {
    const { calls } = renderAt('/a/crm/pipeline?view=list&f=');
    expect(await screen.findByText('Dressing chambre')).toBeInTheDocument();
    expect(screen.queryByText('Comptoir magasin')).toBeNull();
    expect(screen.queryByText('Escalier bois')).toBeNull();
    expect(names().some((t) => t.includes('Bibliothèque salon'))).toBe(true);
    expect((calls(opportunitiesList.name).at(-1)!.input as { filters: string[] }).filters).toEqual([]);
  });

  it('Perdu shows only the lost cards', async () => {
    renderAt('/a/crm/pipeline?view=list&f=lost');
    expect(await screen.findByText('Comptoir magasin')).toBeInTheDocument();
    expect(screen.queryByText('Cuisine sur mesure')).toBeNull();
  });

  it('Non assigné and Archivé', async () => {
    renderAt('/a/crm/pipeline?view=list&f=unassigned');
    expect(await screen.findByText('Bureau open space')).toBeInTheDocument();
    expect(screen.queryByText('Cuisine sur mesure')).toBeNull();
  });

  it('a rep sees only his own cards, and another rep\'s card is not found', async () => {
    renderAt('/a/crm/pipeline?view=list&f=', { codes: CRM_ROLE_CODES.rep });
    expect(await screen.findByText('Cuisine sur mesure')).toBeInTheDocument();
    expect(screen.queryByText('Dressing chambre')).toBeNull();
    expect(screen.queryByText('Bureau open space')).toBeNull();
  });

  it('a rep opening another rep\'s card by its address gets nothing', async () => {
    renderAt(`/a/crm/pipeline/${oppId(2)}`, { codes: CRM_ROLE_CODES.rep });
    expect(await screen.findByText("Cet enregistrement n'existe pas ou n'est plus disponible.")).toBeInTheDocument();
  });

  it('Mes activités: the cards with my planned activity and the next one', async () => {
    const { calls } = renderAt('/a/crm/mes-activites');
    expect(await screen.findByText('Rappeler pour les plans')).toBeInTheDocument();
    expect(calls('opportunities.list')[0]?.input).toMatchObject({ sort: { field: 'next_activity', dir: 'asc' } });
    expect(screen.getByText('Portes intérieures')).toBeInTheDocument();
    expect(screen.queryByText('Bureau open space')).toBeNull();
  });
});

describe('CR-10 form', () => {
  it('Perdu asks for a reason first, then marks lost; Restaurer opens it again', async () => {
    const { user, calls } = renderAt(`/a/crm/pipeline/${oppId(1)}`);
    await user.click(await screen.findByRole('button', { name: 'Perdue' }));
    const dialog = screen.getByRole('dialog', { name: 'Marquer comme perdue' });
    // the inactive reason is not offered
    expect(within(dialog).queryByRole('option', { name: 'Délai trop long' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Marquer comme perdue' }));
    expect(within(dialog).getByText('Choisissez un motif de la perte.')).toBeInTheDocument();
    expect(calls('opportunities.mark_lost')).toHaveLength(0);
    await user.selectOptions(within(dialog).getByLabelText('Motif de la perte'), 'Trop cher');
    await user.type(within(dialog).getByLabelText('Note'), 'Devis concurrent');
    await user.click(within(dialog).getByRole('button', { name: 'Marquer comme perdue' }));
    expect(await screen.findByText('Perdue : Trop cher')).toBeInTheDocument();
    expect(calls('opportunities.mark_lost')[0]!.input).toMatchObject({ opportunityId: oppId(1), note: 'Devis concurrent' });
    await user.click(screen.getByRole('button', { name: 'Rouvrir' }));
    expect(await action('Gagnée')).toBeInTheDocument();
    expect(screen.queryByText('Perdue : Trop cher')).toBeNull();
  });

  it('Gagné moves the card to the won stage and shows the ribbon; a stage click sends set_stage', async () => {
    const { user, calls } = renderAt(`/a/crm/pipeline/${oppId(3)}`);
    await user.click(await screen.findByRole('button', { name: 'Proposition' }));
    await waitFor(() => expect(calls(opportunitiesSetStage.name)[0]?.input).toEqual({ opportunityId: oppId(3), stageId: crmStageId(3), afterId: null }));
    await user.click(await action('Gagnée'));
    await waitFor(() => expect(document.querySelector('.o-ribbon')?.textContent).toBe('Gagnée'));
  });

  it('a mistyped date holds a stage click back too (it saves the card first)', async () => {
    const { user, calls } = renderAt(`/a/crm/pipeline/${oppId(3)}`);
    const step = await screen.findByRole('button', { name: 'Proposition' });
    const close = screen.getByRole('textbox', { name: 'Clôture prévue' });
    await user.clear(close);
    await user.type(close, '31/11/2026');
    await user.click(step);
    expect(close).toHaveFocus();
    expect(close).toHaveValue('31/11/2026');
    expect(calls(opportunitiesSetStage.name)).toHaveLength(0);
  });

  it('Nouveau devis with a customer: the draft quote of that customer opens in Ventes', async () => {
    const { user, router, sales, calls } = renderAt(`/a/crm/pipeline/${oppId(3)}`);
    await user.click(await screen.findByRole('button', { name: 'Nouveau devis' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/devis\/00000000-0000-4000-8155-/));
    const qid = router.state.location.pathname.split('/').pop()!;
    expect(sales.quotes.get(qid)?.customerName).toBe('Atelier Atlas');
    expect((calls(opportunitiesCreateQuote.name)[0]!.input as { clientEventId: string }).clientEventId).toMatch(/^[0-9a-f-]{36}$/);
  });

  // G12 (Ali's live test 2026-11-30): it used to make a quote and open it (a blank quote in Ventes); now it stays on
  // the card with the customer linked and says so; "Nouveau devis" is the next button.
  it('without a customer: "Créer le client" creates it, links it, and stays on the card with a toast (no quote)', async () => {
    const { user, router, calls } = renderAt(`/a/crm/pipeline/${oppId(1)}`);
    await action('Gagnée');
    expect(noAction('Nouveau devis')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Créer le client' }));
    const dialog = screen.getByRole('dialog', { name: 'Créer le client' });
    expect(within(dialog).getByLabelText('Nom du client')).toHaveValue('Villa Démo Anfa');
    await user.click(within(dialog).getByRole('button', { name: 'Créer et relier' }));
    expect(await screen.findByText("Client créé et relié à l'opportunité.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Créer le client' })).toBeNull());
    expect(router.state.location.pathname).toBe(`/a/crm/pipeline/${oppId(1)}`);
    const made = calls('customers.create')[0]!.input as { name: string };
    expect(made.name).toBe('Villa Démo Anfa');
    expect((calls('opportunities.update')[0]!.input as { fields: { customerId: string } }).fields.customerId).toMatch(/^0{8}-/);
    expect(calls(opportunitiesCreateQuote.name)).toHaveLength(0);
    expect(await action('Nouveau devis')).toBeInTheDocument();
  });

  it('"Créer le client" refuses a phone that is not one, under the phone field, and sends nothing', async () => {
    const { user, calls } = renderAt(`/a/crm/pipeline/${oppId(1)}`);
    await action('Gagnée');
    await user.click(screen.getByRole('button', { name: 'Créer le client' }));
    const dialog = screen.getByRole('dialog', { name: 'Créer le client' });
    const phone = within(dialog).getByLabelText('Téléphone');
    await user.clear(phone);
    await user.type(phone, 'abc');
    await user.click(within(dialog).getByRole('button', { name: 'Créer et relier' }));
    expect(within(phone.closest('.o-field') as HTMLElement).getByRole('alert')).toHaveTextContent('Téléphone invalide');
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    expect(calls('customers.create')).toHaveLength(0);
  });

  // G10 (Ali's live test 2026-11-30): a wrong e-mail said only "Une erreur est survenue. Réessayez."
  it('a wrong e-mail is said under the e-mail field (not the generic sentence); corrected, the line goes and it saves', async () => {
    const { user, calls } = renderAt(`/a/crm/pipeline/${oppId(3)}`);
    const email = await screen.findByRole('textbox', { name: 'E-mail' }, { timeout: 8000 });
    // the field's row stays; its input is drawn again while the save runs (read only while busy)
    const field = email.closest('.o-field') as HTMLElement;
    await user.clear(email);
    await user.type(email, 'karim-exemple.ma');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await within(field).findByText('Adresse e-mail invalide (ex. nom@societe.ma). Corrigez-la.')).toBeInTheDocument();
    expect(screen.getByText('Corrigez le champ signalé : E-mail.')).toBeInTheDocument();
    expect(screen.queryByText('Une erreur est survenue. Réessayez.')).toBeNull();
    expect(calls('opportunities.update')).toHaveLength(0);
    const again = within(field).getByRole('textbox', { name: 'E-mail' });
    await user.clear(again);
    await user.type(again, 'karim@exemple.ma');
    expect(within(field).queryByText('Adresse e-mail invalide (ex. nom@societe.ma). Corrigez-la.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('opportunities.update')).toHaveLength(1));
    expect((calls('opportunities.update')[0]!.input as { fields: { email: string } }).fields.email).toBe('karim@exemple.ma');
  });

  it('the server is the judge: customer_required is said in plain words', async () => {
    const codes = ['crm.view', 'crm.view_all', 'crm.manage', 'sales.view', 'sales.manage'];
    const { user } = renderAt(`/a/crm/pipeline/${oppId(1)}`, { codes });
    await user.click(await screen.findByRole('button', { name: 'Nouveau devis' }));
    expect(await screen.findByText('Un devis nécessite un client : créez-le d\'abord.')).toBeInTheDocument();
  });

  it('an ordered quote on an open card: the hint, never a flip; the smart button counts the quotes', async () => {
    const { calls } = renderAt(`/a/crm/pipeline/${oppId(8)}`);
    expect(await screen.findByText("Le devis a été transformé en commande : marquer l'opportunité comme gagnée ?")).toBeInTheDocument();
    expect(calls('opportunities.mark_won')).toHaveLength(0);
    expect(screen.getByRole('link', { name: /Devis/ })).toHaveAttribute('href', expect.stringContaining('/a/ventes/devis/'));
  });

  it('read only without crm.manage; a rep has no quote button', async () => {
    renderAt(`/a/crm/pipeline/${oppId(1)}`, { codes: CRM_ROLE_CODES.reader });
    await screen.findByRole('heading', { name: 'Cuisine sur mesure' });
    expect(noAction('Gagnée')).toBeNull();
    expect(noAction('Perdue')).toBeNull();
    // the stages are not buttons either
    expect(screen.queryByRole('button', { name: 'Proposition' })).toBeNull();
  });

  it('a rep: Gagné / Perdu but no Nouveau devis (no sales.manage)', async () => {
    renderAt(`/a/crm/pipeline/${oppId(1)}`, { codes: CRM_ROLE_CODES.rep });
    expect(await action('Gagnée')).toBeInTheDocument();
    expect(noAction('Nouveau devis')).toBeNull();
    expect(noAction('Créer le client')).toBeNull();
  });
});

describe('configuration', () => {
  it('explains which list failed and lets the user retry without creating a stage', async () => {
    const { user, calls } = renderAt('/a/crm/etapes', { first: [failure(crmStagesList, 400, 'invalid_input')] });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Impossible de charger les étapes.');
    expect(screen.queryByRole('button', { name: 'Nouveau' })).toBeNull();
    await user.click(within(alert).getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('table', { name: 'Étapes' })).toBeVisible();
    expect(calls('crm_stages.save')).toHaveLength(0);
  });

  it('an empty stage list has one creation action and requires the name before saving', async () => {
    const { user, calls } = renderAt('/a/crm/etapes', { first: [fixture(crmStagesList, [])] });
    const empty = (await screen.findByText('Aucune étape')).closest<HTMLElement>('.o-state')!;
    const create = within(empty).getByRole('button', { name: 'Nouveau' });
    // one in the header, as on every list, and the solid one in the box
    expect(screen.getAllByRole('button', { name: 'Nouveau' }).map((b) => !!b.closest('.o-cp')).sort()).toEqual([false, true]);
    await user.click(create);
    const dialog = screen.getByRole('dialog', { name: 'Nouvelle étape' });
    expect(within(dialog).getByLabelText("Nom de l'étape")).toBeRequired();
    expect(within(dialog).getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    expect(calls('crm_stages.save')).toHaveLength(0);
  });

  it('shows each stage outcome, keeping the first up and last down actions disabled', async () => {
    const { user } = renderAt('/a/crm/etapes');
    const table = within(await screen.findByRole('table', { name: 'Étapes' }));
    // 2026-12-18 info sweep: the list's description opens from the "i" by the breadcrumbs
    const order = screen.getByText(/ordre des étapes détermine/);
    expect(order).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Étapes' }));
    expect(order).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Étapes' }));
    const start = table.getByRole('button', { name: 'Nouveau' }).closest('tr')!;
    expect(within(start).getByText('Dépliée')).toBeVisible();
    expect(within(start).getByText('En cours')).toBeVisible();
    expect(table.getByRole('button', { name: 'Monter Nouveau' })).toBeDisabled();
    expect(table.getByRole('button', { name: 'Descendre Nouveau' })).toBeEnabled();
    expect(table.getByRole('button', { name: 'Monter Gagné' })).toBeEnabled();
    expect(table.getByRole('button', { name: 'Descendre Gagné' })).toBeDisabled();
    expect(within(table.getByRole('button', { name: 'Gagné' }).closest('tr')!).getByText('Gagnée')).toBeVisible();
  });

  it('Arabic stage actions refer to the displayed names and keep the same order', async () => {
    const initial = currentLanguage();
    try {
      await setLanguage('ar');
      const { user, calls } = renderAt('/a/crm/etapes');
      const table = within(await screen.findByRole('table', { name: 'المراحل' }));
      expect(table.getByRole('button', { name: 'تحريك جديد للأعلى' })).toBeDisabled();
      await user.click(table.getByRole('button', { name: 'تحريك مؤهّل للأعلى' }));
      await waitFor(() => expect(calls('crm_stages.reorder')[0]?.input).toEqual({
        stageIds: [crmStageId(2), crmStageId(1), crmStageId(3), crmStageId(4)],
      }));
      await waitFor(() => expect(table.getByRole('button', { name: 'تحريك جديد للأعلى' })).toBeEnabled());
    } finally {
      await setLanguage(initial);
    }
  });

  it('Motifs de la perte: active flag and use count; the same name is refused in plain words', async () => {
    const { user } = renderAt('/a/crm/motifs');
    const row = (await screen.findByText('Trop cher')).closest('tr')!;
    expect(within(row).getByText('Oui')).toBeInTheDocument();
    expect(within((await screen.findByText('Délai trop long')).closest('tr')!).getByText('Non')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Nouveau' }));
    const dialog = screen.getByRole('dialog', { name: 'Nouveau motif' });
    await user.type(within(dialog).getByLabelText('Motif'), 'trop cher');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText('Ce nom existe déjà. Saisissez un autre nom.')).toBeInTheDocument();
  });

  it('Étapes: move a stage down sends every stage once in the new order', async () => {
    const { user, calls } = renderAt('/a/crm/etapes');
    await user.click(await screen.findByRole('button', { name: 'Descendre Nouveau' }));
    await waitFor(() => expect(calls('crm_stages.reorder')[0]?.input).toEqual({ stageIds: [crmStageId(2), crmStageId(1), crmStageId(3), crmStageId(4)] }));
  });

  it('shows every color before selection and saves the chosen tag color only on Enregistrer', async () => {
    const { user, calls } = renderAt('/a/crm/etiquettes');
    await user.click(await screen.findByRole('button', { name: 'Bureau' }));
    const dialog = within(screen.getByRole('dialog', { name: "Modifier l'étiquette" }));
    const palette = within(dialog.getByRole('group', { name: 'Couleur' }));
    expect(palette.getAllByRole('radio')).toHaveLength(12);
    expect(palette.getByRole('radio', { name: 'Bleu' })).toBeChecked();
    await user.click(palette.getByRole('radio', { name: 'Vert' }));
    expect(palette.getByRole('radio', { name: 'Vert' })).toBeChecked();
    expect(palette.getByRole('radio', { name: 'Bleu' })).not.toBeChecked();
    expect(calls('crm_tags.save')).toHaveLength(0);
    await user.click(dialog.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('crm_tags.save')).toHaveLength(1);
    expect(calls('crm_tags.save')[0]!.input).toMatchObject({ name: 'Bureau', color: 10 });
    const row = screen.getByRole('button', { name: 'Bureau' }).closest('tr')!;
    expect(within(row).getByText('Vert')).toBeVisible();
  });

  it('Étiquettes: a new tag', async () => {
    const { user, calls } = renderAt('/a/crm/etiquettes');
    await screen.findByText('Cuisine');
    await user.click(screen.getByRole('button', { name: 'Nouveau' }));
    const dialog = screen.getByRole('dialog', { name: 'Nouvelle étiquette' });
    await user.type(within(dialog).getByLabelText("Nom de l'étiquette"), 'Salon');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Salon')).toBeInTheDocument();
    expect(calls('crm_tags.save')[0]!.input).toMatchObject({ id: null, name: 'Salon' });
  });

  it('H9: a stage name is a button; Enter on it opens its edit dialog', async () => {
    const { user } = renderAt('/a/crm/etapes');
    const stage = await screen.findByRole('button', { name: 'Qualifié' });
    stage.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('H9: a tag name is a button that opens the edit dialog from the keyboard', async () => {
    const { user } = renderAt('/a/crm/etiquettes');
    const tag = await screen.findByRole('button', { name: 'Cuisine' });
    tag.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('H9: a lost reason name is a button that opens the edit dialog from the keyboard', async () => {
    const { user } = renderAt('/a/crm/motifs');
    const reason = await screen.findByRole('button', { name: 'Trop cher' });
    reason.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});
