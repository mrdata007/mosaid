// W8 Projets: the tile and menus by right, hours h:mm, the drop placement of the shared drag board (never a
// position), the event-id rule of the creates, the project board (columns from the server, quick create), the
// project form by role (Bilan only with costs.view and never fetched without it, Journal only with
// projects.manage), the Bilan = projects.sheet, close refused while hours wait (decision 13) and allowed after
// validation, "À valider" (flags, tick several -> timesheets.validate), the task's timesheet tab (log h:mm, no
// future day, lock on validated lines) and the journal's next page.
import { chantiersGet, mePermissions, projectsClose, projectsGet, projectsJournal, projectsSetFiling, projectsSheet, tasksCreate, tasksList, tasksSetStage, tasksSetState, timesheetsList, timesheetsLog, timesheetsValidate, type OpInput } from '@erp/contract';
import { driveRecordDocuments, projectsCollaborators, projectsSetCollaborator } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { CalendarView } from '../../../views/calendar/CalendarView';
import { FormView } from '../../../views/form/FormView';
import { dropAfter, isNoop, withPending } from '../../../views/kanban/DragBoard';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS, visibleApps, visibleMenu } from '../../registry';
import { PROJET } from '../app';
import { bilanRows, costLinePath, journalPath } from '../bilan';
import { chantiersServer, siteId, OWNER_CODES as SITE_OWNER_CODES } from '../../chantiers/fixtures';
import { ProjectEvent, withProjectEvent } from '../events';
import { costId, lineId, projId, projetsServer, ROLE_CODES, stageId, taskId, type ProjetsOptions } from '../fixtures';
import { activeFilterNames } from '../empty';
import { formatMinutes, lifecycleButtons, lineErrors, nextBefore, parseHours, remainingErrors, stageText, toValidatePath } from '../logic';
import { TASK_FORM, TASK_SEARCH, type Task } from '../tasks';
import { elapsedSeconds } from '../TaskTimer';
import { todayCasablanca } from '../logic';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  calendar: (p) => <CalendarView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

type Role = keyof typeof ROLE_CODES;

function renderAt(path: string, opts: { role?: Role; codes?: readonly string[]; first?: FixtureEntry[]; overrides?: FixtureEntry[]; server?: ProjetsOptions } = {}) {
  const codes = opts.codes ?? ROLE_CODES[opts.role ?? 'owner'];
  const pj = projetsServer({ codes, ...opts.server });
  const overrides = opts.overrides ?? [];
  const entries = pj.entries.filter(entry => !overrides.some(o => o.op.name === entry.op.name));
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...overrides, ...entries, ...chatterServer().entries], {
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
  return { router, pj, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('Project filing', () => {
  function setup(id = 2, role: Role = 'owner', linked = false, extra: FixtureEntry[] = []) {
    const source = projetsServer({ codes: ROLE_CODES[role] }).entries.find(e => e.op.name === projectsGet.name)!;
    let filingState: 'active' | 'archived' | 'removed' = 'active';
    let filingVersion = 0;
    const overrides = [
      ...extra,
      fixture(projectsGet, q => {
        const { data } = source.answer(q).body as { data: unknown };
        const rec = projectsGet.output.parse(data);
        return rec && { ...rec, filingState, filingVersion };
      }),
      linked ? failure(projectsSetFiling, 409, 'document_linked') : fixture(projectsSetFiling, input => {
        filingState = input.action === 'archive' ? 'archived' : input.action === 'remove' ? 'removed' : 'active';
        filingVersion++;
        return { id: input.projectId };
      }),
    ];
    const view = renderAt(`/a/projet/projets/${projId(id)}`, { role, overrides });
    const open = async () => view.user.click(await screen.findByRole('button', { name: 'Actions' }));
    const choose = async (name: string, accept = true) => {
      await view.user.click(await screen.findByRole('menuitem', { name }));
      const confirm = within(await screen.findByRole('dialog'));
      expect(confirm.getByText(id === 2 ? /Portail atelier/ : /Cuisine villa Anfa/)).toBeVisible();
      await view.user.click(confirm.getByRole('button', { name: accept ? name : 'Annuler' }));
    };
    return { ...view, open, choose };
  }

  it('adds and removes an internal collaborator through the smart button, with no access changes', async () => {
    const userId = projId(11);
    const person = { userId, name: 'Salma TEST', assigned: false, available: true, revision: 0 };
    const { user, calls, router } = setup(2, 'owner', false, [
      fixture(projectsCollaborators, () => [{ ...person }]),
      fixture(projectsSetCollaborator, input => {
        person.assigned = input.assigned;
        person.revision++;
        return { id: input.projectId };
      }),
    ]);
    expect(calls('projects.collaborators')).toHaveLength(0);
    await user.click(await screen.findByRole('link', { name: 'Collaborateurs' }));
    const modal = within(await screen.findByRole('dialog', { name: 'Collaborateurs' }));
    expect(modal.getByText(/Liste interne : ajouter une personne/)).toBeVisible();
    const finder = modal.getByRole('searchbox', { name: /Rechercher un membre/ });
    await user.type(finder, 'Sa');
    expect(calls('projects.collaborators').at(-1)?.input).toMatchObject({ projectId: projId(2), q: 'Sa' });
    await user.click(await modal.findByRole('button', { name: 'Ajouter Salma TEST' }));
    await user.click(await modal.findByRole('button', { name: 'Retirer Salma TEST' }));
    expect(await modal.findByText('Aucun collaborateur pour le moment.')).toBeVisible();
    expect(calls('projects.set_collaborator').map(c => c.input)).toEqual([
      { projectId: projId(2), userId, revision: 0, assigned: true, clientEventId: expect.any(String) },
      { projectId: projId(2), userId, revision: 1, assigned: false, clientEventId: expect.any(String) },
    ]);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(router.state.location.pathname).toBe(`/a/projet/projets/${projId(2)}`);
    expect(calls('projects.update')).toHaveLength(0);
  });

  it('keeps project controls and restricted panels out of a name-only response', async () => {
    const projectId = projId(1);
    const source = projetsServer({ codes: ROLE_CODES.owner }).entries.find(e => e.op.name === projectsGet.name)!;
    const { data } = source.answer({ projectId }).body as { data: unknown };
    const record = projectsGet.output.parse(data)!;
    const { calls } = renderAt(`/a/projet/projets/${projectId}?collaborators=1`, {
      overrides: [fixture(projectsGet, { ...record, filingState: null, filingVersion: null })],
    });
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    expect(screen.queryByRole('link', { name: 'Collaborateurs' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clôturer' })).toBeNull();
    for (const name of ['Bilan', 'Journal', 'Feuilles de temps']) expect(screen.queryByRole('tab', { name })).toBeNull();
    for (const op of ['projects.collaborators', 'projects.journal', 'projects.sheet', 'timesheets.list']) {
      expect(calls(op)).toHaveLength(0);
    }
  });

  it('does not open or query the roster for a non-manager with the direct URL', async () => {
    const { calls } = renderAt(`/a/projet/projets/${projId(1)}?collaborators=1`, { role: 'production' });
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Collaborateurs' })).toBeNull();
    expect(calls('projects.collaborators')).toHaveLength(0);
  });

  it('archives and restores an accepted project by version, with no delete or lifecycle change', async () => {
    const { open, choose, calls } = setup(1);
    await open();
    expect(screen.queryByRole('menuitem', { name: 'Supprimer' })).toBeNull();
    await choose('Archiver', false);
    expect(calls('projects.set_filing')).toHaveLength(0);
    await open();
    await choose('Archiver');
    expect(await screen.findByText(/Projet archivé/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Clôturer' })).toBeNull();
    await open();
    await choose('Désarchiver');
    await screen.findByRole('button', { name: 'Clôturer' });
    expect(calls('projects.set_filing').map(c => c.input)).toEqual([
      { projectId: projId(1), action: 'archive', version: 0, clientEventId: expect.any(String) },
      { projectId: projId(1), action: 'restore', version: 1, clientEventId: expect.any(String) },
    ]);
    expect(calls('projects.close')).toHaveLength(0);
  });

  it('keeps a removed draft restorable and hides edits until restoration', async () => {
    const { open, choose, calls } = setup();
    await open();
    await choose('Supprimer');
    expect(await screen.findByText(/Brouillon supprimé/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Accepter' })).toBeNull();
    await open();
    expect(screen.queryByRole('menuitem', { name: 'Dupliquer' })).toBeNull();
    await choose('Désarchiver');
    await screen.findByRole('button', { name: 'Accepter' });
    expect(calls('projects.set_filing')[0]!.input).toMatchObject({ action: 'remove', version: 0 });
  });

  it('explains why a draft with links must be kept', async () => {
    const { open, choose } = setup(2, 'owner', true);
    await open();
    await choose('Supprimer');
    expect(await screen.findByText(/Ce projet contient des heures/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Accepter' })).toBeVisible();
  });

  it('keeps timesheets available without granting managers’ controls to production', async () => {
    const { open } = setup(2, 'production');
    await open();
    expect(screen.getByRole('menuitem', { name: 'Feuilles de temps' })).toBeVisible();
    for (const name of ['Archiver', 'Supprimer', 'Dupliquer']) expect(screen.queryByRole('menuitem', { name })).toBeNull();
  });
});

describe('Projet app by right', () => {
  it('every member has the tile; À valider needs timesheets.approve; stubs only in the replica build', () => {
    expect(visibleApps([PROJET], new Set(['sales.view']))).toHaveLength(1);
    const ventes = JSON.stringify(visibleMenu(PROJET, new Set(ROLE_CODES.ventes)));
    for (const absent of ['"a-valider"', '"feuilles"', '"etiquettes"', '"parametres"']) expect(ventes).not.toContain(absent);
    const owner = JSON.stringify(visibleMenu(PROJET, new Set(ROLE_CODES.owner)));
    for (const live of ['"projets"', '"taches"', '"a-valider"', '"par-employe"', '"analyse"', '"etiquettes"']) expect(owner).toContain(live);
    expect(owner).not.toContain('"types-activites"');
    expect(JSON.stringify(visibleMenu(PROJET, new Set(ROLE_CODES.owner), true))).toContain('"types-activites"');
  });
});

describe('hours, buttons, cursors (pure)', () => {
  it('h:mm both ways; no future day; 1..1440 minutes', () => {
    expect(formatMinutes(90)).toBe('01:30');
    expect(formatMinutes(0)).toBe('00:00');
    expect(formatMinutes(null)).toBe('');
    expect(parseHours('1:30')).toBe(90);
    expect(parseHours('3')).toBe(180);
    expect(parseHours('')).toBeNull();
    expect(parseHours('1:75')).toBeNaN();
    expect(parseHours('1,5')).toBeNaN();
    expect(lineErrors({ workDate: '2026-11-19', hours: '1:00' }, '2026-11-18')).toEqual({ workDate: 'invalidNumber' });
    expect(lineErrors({ workDate: '2026-11-18', hours: '25:00' }, '2026-11-18')).toEqual({ hours: 'invalidNumber' });
    expect(lineErrors({ workDate: null, hours: '' }, '2026-11-18')).toEqual({ workDate: 'required', hours: 'required' });
    expect(lineErrors({ workDate: '2026-11-18', hours: '0:45' }, '2026-11-18')).toEqual({});
  });

  it('lifecycle buttons follow status and rights', () => {
    expect(lifecycleButtons({ status: 'draft', canManage: true, canClose: true })).toEqual(['accept', 'cancel']);
    expect(lifecycleButtons({ status: 'accepted', canManage: true, canClose: true })).toEqual(['close', 'cancel']);
    expect(lifecycleButtons({ status: 'accepted', canManage: true, canClose: false })).toEqual([]);
    expect(lifecycleButtons({ status: 'closed', canManage: true, canClose: true })).toEqual(['reopen']);
    expect(lifecycleButtons({ status: 'cancelled', canManage: true, canClose: true })).toEqual([]);
  });

  it('journal: the next page starts before the last item; À valider link of a project', () => {
    expect(nextBefore([])).toBeNull();
    expect(nextBefore([{ at: 'a', itemId: '1' }, { at: 'b', itemId: '2' }])).toEqual({ at: 'b', itemId: '2' });
    expect(toValidatePath('Cuisine villa')).toBe('/a/projet/a-valider?f=draft&q=project%3ACuisine%20villa');
  });
});

describe('drag board placement (the server gives positions)', () => {
  it('after which card a drop lands', () => {
    const ids = ['a', 'b', 'c'];
    expect(dropAfter(ids, 'x', null, true)).toBe('c');
    expect(dropAfter(ids, 'x', 'a', false)).toBeNull();
    expect(dropAfter(ids, 'x', 'a', true)).toBe('a');
    expect(dropAfter(ids, 'x', 'c', false)).toBe('b');
    expect(dropAfter(ids, 'b', 'b', true)).toBeUndefined();
    // the dragged card is left out of its own column
    expect(dropAfter(ids, 'a', 'b', false)).toBeNull();
    expect(dropAfter([], 'x', null, true)).toBeNull();
  });

  it('a move to the same place is not sent; a pending move is drawn where it was dropped', () => {
    expect(isNoop(['a', 'b'], { itemId: 'b', fromColumn: 's', toColumn: 's', afterItemId: 'a' })).toBe(true);
    expect(isNoop(['a', 'b'], { itemId: 'b', fromColumn: 's', toColumn: 's', afterItemId: null })).toBe(false);
    expect(isNoop(['a'], { itemId: 'a', fromColumn: 's', toColumn: 't', afterItemId: null })).toBe(false);
    const p = { itemId: 'a', fromColumn: 's', toColumn: 't', afterItemId: 'y', item: 'a' };
    expect(withPending('s', ['a', 'b'], (x) => x, p)).toEqual(['b']);
    expect(withPending('t', ['x', 'y', 'z'], (x) => x, p)).toEqual(['x', 'y', 'a', 'z']);
    expect(withPending('t', ['x'], (x) => x, null)).toEqual(['x']);
  });
});

describe('event ids of the creates (rule of money.tsx)', () => {
  it('kept after network / invalid_event / unknown, renewed after a refusal that wrote nothing', () => {
    let n = 0;
    const e = new ProjectEvent(() => `id-${++n}`);
    for (const r of ['network', 'invalid_event', 'other', 'bad_answer']) {
      e.afterFailure(r);
      expect(e.current).toBe('id-1');
    }
    for (const r of ['project_closed', 'invalid_date', 'forbidden', 'not_found']) {
      const before = e.current;
      e.afterFailure(r);
      expect(e.current).not.toBe(before);
    }
  });

  it('withProjectEvent: same id on a retry after a network failure, a new one after a success', async () => {
    const seen: string[] = [];
    const run = (err?: ApiFailure) =>
      withProjectEvent('pj-test', async (id) => {
        seen.push(id);
        if (err) throw err;
        return 'ok';
      });
    await expect(run(new ApiFailure(0, 'network'))).rejects.toThrow();
    await run();
    await run();
    expect(seen[0]).toBe(seen[1]);
    expect(seen[2]).not.toBe(seen[1]);
  });
});

describe('the board of one project', () => {
  it('columns from task_stages.list, each read with its own groupKey; cards in the server order', async () => {
    const { calls } = renderAt(`/a/projet/taches-projet?p=${projId(1)}`);
    const todo = await screen.findByRole('region', { name: 'À faire' });
    await within(todo).findByRole('link', { name: 'Montage caissons' });
    const titles = within(todo).getAllByRole('link').map((l) => l.textContent);
    expect(titles).toEqual(['Montage caissons', 'Pose plan de travail', 'Percer les charnières']);
    expect(within(screen.getByRole('region', { name: 'Terminé' })).getByRole('link', { name: 'Prise de mesures' })).toBeInTheDocument();
    const keys = calls('tasks.list').map((c) => (c.input as OpInput<typeof tasksList>).groupKey?.value);
    expect(keys).toEqual(expect.arrayContaining([stageId(1), stageId(2), stageId(3)]));
  });

  it('a project task permission refusal avoids repeated requests without hiding other retry controls', async () => {
    renderAt(`/a/projet/taches-projet?p=${projId(1)}`, { first: [failure(tasksList, 403, 'forbidden_role')] });
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(screen.queryByText('Aucune fiche à cette étape.')).toBeNull();
  });

  it('a failed task read keeps the retry and never announces an empty stage', async () => {
    renderAt(`/a/projet/taches-projet?p=${projId(1)}`, { first: [failure(tasksList, 422, 'invalid_input')] });
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
    expect(screen.queryByText('Aucune fiche à cette étape.')).toBeNull();
  });

  it('quick create in a column: tasks.create with that stage and an event id, the column read again', async () => {
    const { user, calls } = renderAt(`/a/projet/taches-projet?p=${projId(1)}`);
    await screen.findByRole('link', { name: 'Montage caissons' });
    await user.click(screen.getByRole('button', { name: 'Créer une tâche dans En cours' }));
    const title = screen.getByPlaceholderText('par ex. Découper les panneaux');
    expect(title).toBeRequired();
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    expect(title).toHaveAccessibleDescription('Ce champ est obligatoire.');
    expect(calls(tasksCreate.name)).toHaveLength(0);
    await user.type(screen.getByPlaceholderText('par ex. Découper les panneaux'), 'Vernir les portes');
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    await within(screen.getByRole('region', { name: 'En cours' })).findByRole('link', { name: 'Vernir les portes' });
    const sent = calls(tasksCreate.name)[0]!.input as OpInput<typeof tasksCreate>;
    expect(sent).toMatchObject({ projectId: projId(1), stageId: stageId(2), title: 'Vernir les portes' });
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('read-only for a role without tasks.manage: no quick create, no stage button', async () => {
    renderAt(`/a/projet/taches-projet?p=${projId(1)}`, { role: 'ventes' });
    await screen.findByRole('link', { name: 'Montage caissons' });
    expect(screen.queryByRole('button', { name: /Créer une tâche dans/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '+ Étape' })).toBeNull();
  });

  it('the server places a dragged card (task_stages / tasks.set_stage stand-in): positions 1..n', () => {
    const pj = projetsServer();
    const t3 = pj.tasks.find((t) => t.id === taskId(3))!;
    const entry = pj.entries.find((e) => e.op.name === 'tasks.set_stage')!;
    expect(entry.answer({ taskId: taskId(3), stageId: stageId(3), afterTaskId: null }).status).toBe(200);
    expect(t3.state).toBe('done');
    expect(pj.tasks.filter((t) => t.stageId === stageId(1)).map((t) => [t.title, t.position])).toEqual([
      ['Pose plan de travail', 1],
      ['Percer les charnières', 2],
    ]);
  });
});

describe('project form by role', () => {
  it('owner: Bilan and Journal tabs; the Bilan shows projects.sheet to the centime', async () => {
    const { user, pj } = renderAt(`/a/projet/projets/${projId(1)}`, {
      server: { attendanceLabourCentimes: { [projId(1)]: 12_345 } },
    });
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    await user.click(screen.getByRole('tab', { name: 'Bilan' }));
    const sheet = pj.sheetOf(projId(1));
    const table = await screen.findByRole('table', { name: 'Bilan' });
    const flat = (x: string | null | undefined) => (x ?? '').replace(/\s/g, '');
    const attendance = screen.getByText('Pointage chantier validé').nextElementSibling;
    expect(flat(attendance?.textContent)).toBe(flat(formatMoney(12_345)));
    expect(flat(within(table).getByRole('row', { name: /Coût total/ }).textContent)).toContain(flat(formatMoney(sheet.actual.totalCostCentimes)));
    for (const r of bilanRows(sheet)) if (r.actual !== null) expect(table.textContent?.replace(/\s/g, '')).toContain(formatMoney(r.actual).replace(/\s/g, ''));
    expect(flat(document.querySelector('[data-row="margin"]')?.textContent)).toContain(flat(formatMoney(sheet.actual.grossMarginCentimes!)));
    expect(screen.getByRole('tab', { name: 'Journal' })).toBeInTheDocument();
  });

  it('opens timesheets only for this project from its gear menu and keeps the form in place', async () => {
    const path = `/a/projet/projets/${projId(1)}`;
    const { user, calls, router } = renderAt(path, { role: 'owner' });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Feuilles de temps' }));
    const modal = within(await screen.findByRole('dialog', { name: 'Feuilles de temps' }));
    expect(modal.getByText('Cuisine villa Anfa')).toBeVisible();
    await waitFor(() => expect(calls(timesheetsList.name).length).toBeGreaterThan(0));
    for (const call of calls(timesheetsList.name)) expect(call.input).toMatchObject({ projectId: projId(1), taskId: null, offset: 0 });
    await user.click(modal.getByText('Fermer', { selector: 'button' }));
    expect(router.state.location.pathname).toBe(path);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('hides the timesheet action for a user without timesheets.log', async () => {
    const { user, calls } = renderAt(`/a/projet/projets/${projId(1)}`, { role: 'ventes' });
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    const actions = screen.queryByRole('button', { name: 'Actions' });
    if (actions) await user.click(actions);
    expect(screen.queryByRole('menuitem', { name: 'Feuilles de temps' })).toBeNull();
    expect(calls(timesheetsList.name)).toHaveLength(0);
  });

  it('prepares a project copy and creates only the edited draft, preserving the original work and finances', async () => {
    const { user, router, calls } = renderAt(`/a/projet/projets/${projId(1)}`, { role: 'owner' });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dupliquer' }));
    await user.click(await screen.findByRole('button', { name: 'Préparer la copie' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/projet/projets/new'));
    const title = await screen.findByDisplayValue('Cuisine villa Anfa');
    expect(calls('projects.create')).toHaveLength(0);
    await user.type(title, ' B');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('projects.create')).toHaveLength(1));
    const input = calls('projects.create')[0]!.input;
    expect(input).toMatchObject({
      name: 'Cuisine villa Anfa B', description: 'Cuisine complète, caissons chêne.',
      allocatedMinutes: 2400, tagIds: [expect.any(String)], customerId: expect.any(String),
    });
    for (const key of ['id', 'health', 'status', 'managerUserId', 'salePriceCentimes', 'saleVatCentimes']) {
      expect(input).not.toHaveProperty(key);
    }
    for (const op of ['projects.update', 'projects.accept', 'projects.set_health', 'tasks.create', 'timesheets.log']) {
      expect(calls(op)).toHaveLength(0);
    }
  });

  it('admin: no Bilan tab and projects.sheet never called; ventes: no Journal and no journal call', async () => {
    const admin = renderAt(`/a/projet/projets/${projId(1)}`, { role: 'admin' });
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    expect(screen.queryByRole('tab', { name: 'Bilan' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Journal' })).toBeInTheDocument();
    expect(admin.calls(projectsSheet.name)).toHaveLength(0);
    admin.router.dispose();
    document.body.innerHTML = '';
    const ventes = renderAt(`/a/projet/projets/${projId(1)}`, { role: 'ventes' });
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    expect(screen.queryByRole('tab', { name: 'Journal' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Bilan' })).toBeNull();
    expect(ventes.calls(projectsJournal.name)).toHaveLength(0);
    expect(ventes.calls(projectsSheet.name)).toHaveLength(0);
  });

  it.each(['production', 'ventes'] as const)('does not request a restricted project thread for %s', async (role) => {
    const view = renderAt(`/a/projet/projets/${projId(1)}`, { role });
    expect(await screen.findByRole('heading', { name: 'Cuisine villa Anfa' })).toBeVisible();
    expect(document.querySelector('.o-chatter')).toBeNull();
    for (const name of ['chatter.thread', 'chatter.summary', 'activities.for_record']) expect(view.calls(name)).toHaveLength(0);
  });

  it.each(['production', 'ventes'] as const)('checks task rights separately from project rights for %s', async (role) => {
    const view = renderAt(`/a/projet/taches/${taskId(2)}`, { role });
    expect(await screen.findByRole('heading', { name: 'Découpe des panneaux' })).toBeVisible();
    if (role === 'production') await waitFor(() => expect(view.calls('chatter.summary')).toHaveLength(1));
    expect(view.calls('employees.faces')).toHaveLength(role === 'production' ? 1 : 0);
    expect(await screen.findByText('Rachid Ouazzani')).toBeVisible();
    for (const name of ['chatter.thread', 'chatter.summary', 'activities.for_record']) {
      expect(view.calls(name)).toHaveLength(role === 'production' ? 1 : 0);
    }
  });

  it('keeps discussion and activities on a managed project', async () => {
    const view = renderAt(`/a/projet/projets/${projId(1)}`, { role: 'owner' });
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    await waitFor(() => expect(view.calls('chatter.thread')).toHaveLength(1));
    expect(view.calls('chatter.summary')).toHaveLength(1);
    expect(view.calls('activities.for_record')).toHaveLength(1);
  });

  it('close refused while hours wait (decision 13): the sentence and the way to À valider; after validation it closes', async () => {
    const { user, pj, calls } = renderAt(`/a/projet/projets/${projId(1)}`);
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    await user.click(screen.getByRole('button', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Clôturer le projet' });
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    expect(await within(dialog).findByText(/des heures attendent encore d'être validées/)).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Voir les heures à valider' })).toHaveAttribute('href', toValidatePath('Cuisine villa Anfa'));
    expect(calls(projectsClose.name)).toHaveLength(1);
    // the drafts validated (as "À valider" would), the close passes
    const validate = pj.entries.find((e) => e.op.name === timesheetsValidate.name)!;
    validate.answer({ lineIds: pj.lines.filter((l) => l.status === 'draft').map((l) => l.id) });
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await user.click(screen.getByRole('button', { name: 'Clôturer' }));
    const again = await screen.findByRole('dialog', { name: 'Clôturer le projet' });
    await user.click(within(again).getByRole('button', { name: 'Clôturer' }));
    await waitFor(() => expect(pj.projects.find((p) => p.id === projId(1))!.status).toBe('closed'));
  });

  it('journal: a next page asks before the last item shown', async () => {
    const { user, calls } = renderAt(`/a/projet/projets/${projId(1)}`, { first: [] });
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    await user.click(screen.getByRole('tab', { name: 'Journal' }));
    const list = await screen.findByRole('list', { name: 'Journal' });
    await within(list).findByText('Facture validée');
    // the invoice amount is shown, an event without amount shows none
    expect(within(list).getByText('Facture validée').closest('li')?.textContent?.replace(/\s/g, '')).toContain(formatMoney(169632).replace(/\s/g, ''));
    const first = calls(projectsJournal.name)[0]!.input as OpInput<typeof projectsJournal>;
    expect(first.before).toBeNull();
  });
});

describe('task actions', () => {
  const path = `/a/projet/taches/${taskId(2)}`;
  it('copies the plan into an editable unsaved task, leaving dates, people and history behind', async () => {
    const { user, calls, router } = renderAt(path);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Dupliquer' }));
    await user.click(await screen.findByRole('button', { name: 'Préparer la copie' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/projet/taches/new'));
    const title = await screen.findByRole('textbox', { name: /Titre de la tâche/ });
    expect(title).toHaveValue('Découpe des panneaux');
    expect(calls('tasks.create')).toHaveLength(0);
    await user.type(title, ' B');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('tasks.create')).toHaveLength(1));
    expect(calls('tasks.create')[0]!.input).toMatchObject({
      title: 'Découpe des panneaux B', projectId: projId(1), stageId: null,
      plannedMinutes: 600, priority: 1, assigneeIds: [], deadline: null,
    });
    expect(calls('tasks.update')).toHaveLength(0);
    expect(calls('timesheets.log')).toHaveLength(0);
  });

  it('confirms archive and restores the same record without erasing time', async () => {
    const { user, calls } = renderAt(path);
    const choose = async (name: string) => {
      await user.click(await screen.findByRole('button', { name: 'Actions' }));
      await user.click(await screen.findByRole('menuitem', { name }));
      const dialog = within(await screen.findByRole('dialog'));
      expect(dialog.getByText(/Découpe des panneaux/)).toBeVisible();
      return dialog;
    };
    await user.click((await choose('Archiver')).getByRole('button', { name: 'Retour' }));
    expect(calls('tasks.archive')).toHaveLength(0);
    await user.click((await choose('Archiver')).getByRole('button', { name: 'Archiver' }));
    await screen.findByText(/Tâche archivée/);
    expect(screen.queryByRole('button', { name: 'Lancer' })).toBeNull();
    await user.click((await choose('Désarchiver')).getByRole('button', { name: 'Désarchiver' }));
    await screen.findByRole('button', { name: 'Lancer' });
    expect(calls('tasks.archive').map(c => c.input)).toEqual([
      { taskId: taskId(2), archived: true }, { taskId: taskId(2), archived: false },
    ]);
    expect(calls('timesheets.delete_draft')).toHaveLength(0);
  });

  it('withholds task management on closed projects and for readers, and ignores malformed copies', () => {
    for (const r of [{ canEdit: false }, { canEdit: true, projectStatus: 'closed' }, { canEdit: true, projectStatus: 'cancelled' }]) {
      expect(TASK_FORM.gear!(r as Task)).toEqual([]);
    }
    expect(TASK_FORM.prefill!({ taskCopy: { title: 'bad' } }, TASK_FORM.toDraft(null))).toBeNull();
  });

  it('counts completed seconds from the start and never infers a negative duration', () => {
    expect([0, 1, 2, 60000, 60001].map(end => elapsedSeconds(1, end))).toEqual([0, 0, 0, 59, 60]);
  });

  it('does not start a timer for finished or archived work', () => {
    const actions = (r: Partial<Task>) => TASK_FORM.actions(r as Task, { company: null }).map(a => a.id);
    expect(actions({ state: 'in_progress' })).toContain('start');
    for (const r of [{ state: 'done' }, { state: 'cancelled' }, { archived: true },
      { projectStatus: 'closed' }, { projectStatus: 'cancelled' }] as const) {
      expect(actions(r)).not.toContain('start');
    }
  });

  it('allows logging own time without task management, checks minutes and writes only after review', async () => {
    const today = todayCasablanca();
    const { user, calls } = renderAt(path, { codes: ['timesheets.log', 'drive.view'], server: { today } });
    await user.click(await screen.findByRole('button', { name: 'Lancer' }));
    expect(screen.queryByRole('button', { name: 'Documents' })).toBeNull();
    const d = within(await screen.findByRole('dialog'));
    await user.type(d.getByLabelText('Description'), ' Coupe ');
    await user.click(d.getByRole('button', { name: 'Arrêter et vérifier' }));
    const save = d.getByRole('button', { name: 'Enregistrer en brouillon' });
    expect(save).toBeDisabled();
    const hours = d.getByLabelText('Heures passées');
    await user.clear(hours);
    await user.type(hours, '24:01');
    expect(save).toBeDisabled();
    await user.clear(hours);
    await user.type(hours, '1:15');
    expect(calls(timesheetsLog.name)).toHaveLength(0);
    await user.click(save);
    await waitFor(() => expect(calls(timesheetsLog.name)).toHaveLength(1));
    expect(calls(timesheetsLog.name)[0]!.input).toMatchObject({
      taskId: taskId(2), projectId: projId(1), employeeId: null, workDate: today, minutes: 75, note: 'Coupe',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('can return to the timer, then discard it without logging', async () => {
    const { user, calls } = renderAt(path, { role: 'production' });
    await user.click(await screen.findByRole('button', { name: 'Lancer' }));
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await user.click(screen.getByRole('button', { name: 'Revenir au chronomètre' }));
    expect(screen.getByRole('timer')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await user.click(screen.getByRole('button', { name: 'Quitter' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls(timesheetsLog.name)).toHaveLength(0);
  });

  it('opens the linked files panel for the current task with Drive access', async () => {
    const { user, calls } = renderAt(path, { role: 'production', first: [fixture(driveRecordDocuments, { rows: [], count: 0 })] });
    await user.click(await screen.findByRole('button', { name: 'Documents' }));
    expect(await screen.findByRole('heading', { name: 'Pièces jointes' })).toBeVisible();
    expect(calls(driveRecordDocuments.name).map(x => x.input)).toEqual([{ recordType: 'project_task', recordId: taskId(2) }]);
  });

  it.each([['drive.view'], ['tasks.manage']])('does not open documents with only %s', async code => {
    const { calls } = renderAt(path, { codes: [code] });
    await screen.findByRole('heading', { name: 'Découpe des panneaux' });
    for (const name of ['Lancer', 'Documents']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(calls(driveRecordDocuments.name)).toHaveLength(0);
  });
});

describe('timesheets', () => {
  it('shows the missing hourly cost to a self-logger without showing a wage amount', async () => {
    const codes = ['timesheets.log', 'projects.view'];
    const server = projetsServer({ codes });
    for (const l of server.lines) l.costPending = true;
    renderAt('/a/projet/feuilles', { codes, first: server.entries });
    expect((await screen.findAllByText('Coût horaire à définir')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('columnheader', { name: 'Coût de main-d’œuvre' })).toBeNull();
  });
  it('À valider: drafts only; the no-cost flag for the owner (not for admin); tick and Valider -> timesheets.validate', async () => {
    const { user, calls } = renderAt('/a/projet/a-valider');
    const row = await screen.findByRole('row', { name: /Hamid Tazi/ });
    expect(within(row).getByText('Coût horaire non renseigné')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Samir Démo.*Étapes le même jour/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /Relevé cuisine/ })).toBeNull();
    // before any tick: "Valider" is in sight, off, with what to do
    expect(screen.getByRole('button', { name: 'Valider' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Valider' })).toHaveAccessibleDescription('Cochez les lignes à valider.');
    await user.click(within(row).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    const dialog = await screen.findByRole('dialog', { name: 'Valider les feuilles de temps' });
    await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls(timesheetsValidate.name)).toHaveLength(1));
    expect((calls(timesheetsValidate.name)[0]!.input as OpInput<typeof timesheetsValidate>).lineIds).toEqual([lineId(3)]);
    await waitFor(() => expect(screen.queryByRole('row', { name: /Hamid Tazi/ })).toBeNull());
  });

  it('admin sees no cost flag (labourCentimes null)', async () => {
    renderAt('/a/projet/a-valider', { role: 'admin' });
    await screen.findByRole('row', { name: /Hamid Tazi/ });
    expect(screen.queryByText('Coût horaire non renseigné')).toBeNull();
  });

  it('task tab: log 1:30 -> 90 minutes with an event id; a future day refused in the page; validated lines locked', async () => {
    const today = todayCasablanca();
    const { user, calls } = renderAt(`/a/projet/taches/${taskId(2)}`, { server: { today } });
    await screen.findByRole('heading', { name: 'Découpe des panneaux' });
    await user.click(screen.getByRole('tab', { name: 'Feuilles de temps' }));
    const form = await screen.findByRole('form', { name: 'Ajouter une ligne' });
    await user.type(within(form).getByLabelText('Heures passées'), '1:30');
    await user.type(within(form).getByLabelText('Description'), 'Ponçage');
    await user.click(within(form).getByRole('button', { name: 'Ajouter une ligne' }));
    await waitFor(() => expect(calls(timesheetsLog.name).length).toBeGreaterThan(0));
    const sent = calls(timesheetsLog.name)[0]!.input as OpInput<typeof timesheetsLog>;
    expect(sent).toMatchObject({ taskId: taskId(2), projectId: projId(1), minutes: 90, note: 'Ponçage', workDate: today });
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    await user.type(within(form).getByLabelText('Heures passées'), '25:00');
    await user.click(within(form).getByRole('button', { name: 'Ajouter une ligne' }));
    expect(await within(form).findByText(/entre 0:01 et 24:00/)).toBeInTheDocument();
    expect(calls(timesheetsLog.name)).toHaveLength(1);
  });

  it('task tab: a mistyped date logs nothing (it used to log the day before it); corrected, the line has that day', async () => {
    const { user, calls } = renderAt(`/a/projet/taches/${taskId(2)}`, { server: { today: todayCasablanca() } });
    await screen.findByRole('heading', { name: 'Découpe des panneaux' });
    await user.click(screen.getByRole('tab', { name: 'Feuilles de temps' }));
    const form = await screen.findByRole('form', { name: 'Ajouter une ligne' });
    await user.type(within(form).getByLabelText('Heures passées'), '1:30');
    const day = within(form).getByRole('textbox', { name: 'Date' });
    await user.clear(day);
    await user.type(day, '31/11/2026');
    await user.click(within(form).getByRole('button', { name: 'Ajouter une ligne' }));
    expect(day).toHaveFocus();
    expect(calls(timesheetsLog.name)).toHaveLength(0);
    await user.clear(day);
    await user.type(day, '30/11/2026');
    await user.click(within(form).getByRole('button', { name: 'Ajouter une ligne' }));
    await waitFor(() => expect(calls(timesheetsLog.name)).toHaveLength(1));
    expect(calls(timesheetsLog.name)[0]!.input).toMatchObject({ workDate: '2026-11-30' });
  });

  it('G12: the message goes as soon as the value is corrected (no new "Ajouter" needed)', async () => {
    const today = todayCasablanca();
    const { user, calls } = renderAt(`/a/projet/taches/${taskId(2)}`, { server: { today } });
    await screen.findByRole('heading', { name: 'Découpe des panneaux' });
    await user.click(screen.getByRole('tab', { name: 'Feuilles de temps' }));
    const form = await screen.findByRole('form', { name: 'Ajouter une ligne' });
    const hours = within(form).getByLabelText('Heures passées');
    await user.type(hours, '25:00');
    await user.click(within(form).getByRole('button', { name: 'Ajouter une ligne' }));
    expect(await within(form).findByText(/entre 0:01 et 24:00/)).toBeInTheDocument();
    expect(hours).toHaveAttribute('aria-invalid', 'true');
    await user.clear(hours);
    await user.type(hours, '2:00');
    expect(within(form).queryByRole('alert')).toBeNull();
    expect(hours).not.toHaveAttribute('aria-invalid');
    expect(calls(timesheetsLog.name)).toHaveLength(0);
  });

  it('G12 pure: a shown error stays while still wrong (its kind may change), goes once valid; an unseen one waits', () => {
    expect(remainingErrors({ hours: 'invalidNumber' }, {})).toEqual({});
    expect(remainingErrors({ hours: 'invalidNumber' }, { hours: 'required' })).toEqual({ hours: 'required' });
    expect(remainingErrors({ hours: 'required' }, { hours: 'required', workDate: 'required' })).toEqual({ hours: 'required' });
  });

  it('project tab: the validated line has its lock and no delete', async () => {
    const { user } = renderAt(`/a/projet/projets/${projId(1)}`);
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    await user.click(screen.getByRole('tab', { name: 'Feuilles de temps' }));
    const panel = await screen.findByRole('tabpanel');
    const validated = await within(panel).findByText('Relevé cuisine');
    const tr = validated.closest('tr')!;
    expect(within(tr).getByRole('img', { name: 'Validée' })).toBeInTheDocument();
    expect(within(tr).queryByRole('button')).toBeNull();
  });
});

describe('G12: one status for a task (its board column)', () => {
  it('pure: the status words are the column, with Annulé beside it only for a cancelled task', () => {
    expect(stageText({ stageName: 'À faire', state: 'in_progress' })).toBe('À faire');
    expect(stageText({ stageName: 'Terminé', state: 'done' })).toBe('Terminé');
    expect(stageText({ stageName: 'En cours', state: 'cancelled' })).toBe('En cours · Annulée');
  });

  it('the form shows the column the board shows ("À faire", no second "État"); choosing "En cours" moves the card (tasks.set_stage only)', async () => {
    const { user, pj, calls } = renderAt(`/a/projet/taches/${taskId(3)}`);
    await screen.findByRole('heading', { name: 'Montage caissons' });
    const field = await screen.findByRole('combobox', { name: 'Étape' });
    await waitFor(() => expect(within(field).getByRole('option', { name: 'À faire' })).toBeInTheDocument());
    expect(field).toHaveValue(stageId(1));
    expect(within(field).getAllByRole('option').map((o) => o.textContent)).toEqual(['', 'À faire', 'En cours', 'Terminé']);
    expect(screen.queryByLabelText('État')).toBeNull();
    await user.selectOptions(field, 'En cours');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(tasksSetStage.name)).toHaveLength(1));
    expect(calls(tasksSetStage.name)[0]!.input).toEqual({ taskId: taskId(3), stageId: stageId(2), afterTaskId: null });
    expect(calls(tasksSetState.name)).toHaveLength(0);
    expect(pj.tasks.find((t) => t.id === taskId(3))!.stageId).toBe(stageId(2));
  });

  it('Toutes les tâches: one status column (Étape) that says the column; no "État" badge saying another status', async () => {
    renderAt('/a/projet/taches');
    const row = await screen.findByRole('row', { name: /Montage caissons/ });
    expect(screen.getByRole('columnheader', { name: 'Étape' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'État' })).toBeNull();
    expect(within(row).getByText('À faire')).toBeInTheDocument();
    expect(within(row).queryByText('En cours')).toBeNull();
  });
});

describe('G12: Projet empty screens say why', () => {
  it('pure: the active filter names, then the searched words', () => {
    const label = (k: string) => i18n.t(k as 'app.name');
    expect(activeFilterNames(TASK_SEARCH, { filters: ['mine', 'open'], groupBy: [], search: [] }, label)).toEqual(['Mes tâches', 'Tâches ouvertes']);
    expect(activeFilterNames(TASK_SEARCH, { filters: [], groupBy: [], search: [{ field: 'title', text: 'vis' }] }, label)).toEqual(['« vis »']);
    expect(activeFilterNames(TASK_SEARCH, { filters: [], groupBy: [], search: [] }, label)).toEqual([]);
  });

  it('Mes tâches: the default filter hides everything -> "Filtre actif" with a one-click clear that shows the tasks', async () => {
    const { user } = renderAt('/a/projet/mes-taches');
    expect(await screen.findByText('Filtre actif : Mes tâches, Tâches ouvertes')).toBeInTheDocument();
    expect(screen.queryByText('Aucun enregistrement trouvé')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Tout afficher' }));
    expect(await screen.findByText('Prise de mesures')).toBeInTheDocument();
    expect(screen.queryByText(/Filtre actif/)).toBeNull();
  });

  it('Toutes les tâches of a new company: its default filter is not to blame', async () => {
    renderAt('/a/projet/taches', { server: { empty: true } });
    expect(await screen.findByText("Aucune tâche pour l'instant.")).toBeInTheDocument();
    expect(screen.queryByText(/Filtre actif/)).toBeNull();
  });

  it('Projets with none yet: why and the next step (Nouveau), or who creates them for a reader', async () => {
    const owner = renderAt('/a/projet/projets', { server: { empty: true } });
    expect(await screen.findByText("Aucun projet pour l'instant.")).toBeInTheDocument();
    expect(screen.getByText('Choisissez « Nouveau » pour créer le premier projet.')).toBeInTheDocument();
    expect(screen.queryByText('Aucun enregistrement trouvé')).toBeNull();
    owner.router.dispose();
    document.body.innerHTML = '';
    renderAt('/a/projet/projets', { role: 'ventes', server: { empty: true } });
    expect(await screen.findByText("Les projets apparaissent ici dès qu'un responsable les crée.")).toBeInTheDocument();
  });

  it('Toutes les tâches with none at all and no filter: the way to the projects', async () => {
    renderAt('/a/projet/taches?f=', { server: { empty: true } });
    expect(await screen.findByText("Aucune tâche pour l'instant.")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Voir les projets' })).toHaveAttribute('href', '/a/projet/projets');
  });
});

describe('L8 / L9 links from a project', () => {
  /** chantiers.get of the Chantiers fixture's first site, answered for project 1 (a chantier IS a project). */
  const siteOfProject1 = (): FixtureEntry => {
    const cw = chantiersServer({ codes: [...SITE_OWNER_CODES] });
    const get = cw.entries.find((e) => e.op.name === chantiersGet.name)!;
    const site = (get.answer({ projectId: siteId(1) }).body as { data: Record<string, unknown> }).data;
    return fixture(chantiersGet, (q) => (q.projectId === projId(1) ? ({ ...site, projectId: projId(1) } as never) : null));
  };

  it('L9 pure: journal rows and cost lines map to their record; the project itself and unknown types open nothing', () => {
    expect(journalPath({ recordType: 'quote', recordId: 'q1' }, 'p1')).toBe('/a/ventes/devis/q1');
    expect(journalPath({ recordType: 'invoice', recordId: 'i1' }, 'p1')).toBe('/a/comptabilite/factures/i1');
    expect(journalPath({ recordType: 'project', recordId: 'p1' }, 'p1')).toBeNull();
    expect(journalPath({ recordType: 'drive_document_x', recordId: 'd1' }, 'p1')).toBeNull();
    expect(costLinePath({ source: 'supplier_invoice_line', docId: 'b1' })).toBe('/a/comptabilite/factures-fournisseurs/b1');
  });

  it('L9 Journal: a quote / invoice row opens it; the bill row stays text without purchases.view; the project rows stay text', async () => {
    const { user } = renderAt(`/a/projet/projets/${projId(1)}`);
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    await user.click(screen.getByRole('tab', { name: 'Journal' }));
    const list = await screen.findByRole('list', { name: 'Journal' });
    await within(list).findByText('Transport panneaux', { exact: false });
    expect(within(list).getByRole('link', { name: /D2026\/0012/ })).toHaveAttribute('href', `/a/ventes/devis/${costId(21)}`);
    expect(within(list).getByRole('link', { name: /F2026\/0040/ })).toHaveAttribute('href', `/a/comptabilite/factures/${costId(22)}`);
    expect(within(list).queryByRole('link', { name: /Transport panneaux/ })).toBeNull();
    expect(within(list).queryByRole('link', { name: /Cuisine villa Anfa/ })).toBeNull();
  });

  it('L9 Bilan: a bill cost line opens the bill only with purchases.view', async () => {
    const owner = renderAt(`/a/projet/projets/${projId(1)}`);
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    await owner.user.click(screen.getByRole('tab', { name: 'Bilan' }));
    await screen.findByText('Transport panneaux');
    expect(screen.queryByRole('link', { name: 'Transport panneaux' })).toBeNull();
    owner.router.dispose();
    document.body.innerHTML = '';
    const buyer = renderAt(`/a/projet/projets/${projId(1)}`, { codes: [...ROLE_CODES.owner, 'purchases.view'] });
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    await buyer.user.click(screen.getByRole('tab', { name: 'Bilan' }));
    expect(await screen.findByRole('link', { name: 'Transport panneaux' })).toHaveAttribute('href', `/a/comptabilite/factures-fournisseurs/${costId(11)}`);
  });

  it('L8: a project that is a chantier links to it with sites.view; without it chantiers.get is never asked', async () => {
    const site = renderAt(`/a/projet/projets/${projId(1)}`, { codes: [...ROLE_CODES.owner, 'sites.view'], first: [siteOfProject1()] });
    expect(await screen.findByRole('link', { name: /^Chantier/ })).toHaveAttribute('href', `/a/chantiers/chantiers/${projId(1)}`);
    site.router.dispose();
    document.body.innerHTML = '';
    const plain = renderAt(`/a/projet/projets/${projId(2)}`, { codes: [...ROLE_CODES.owner, 'sites.view'], first: [siteOfProject1()] });
    await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(plain.calls(chantiersGet.name)).toHaveLength(1));
    expect(screen.queryByRole('link', { name: /^Chantier/ })).toBeNull();
    plain.router.dispose();
    document.body.innerHTML = '';
    const none = renderAt(`/a/projet/projets/${projId(1)}`, { first: [siteOfProject1()] });
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    expect(none.calls(chantiersGet.name)).toHaveLength(0);
    expect(screen.queryByRole('link', { name: /^Chantier/ })).toBeNull();
  });

  it('0730: shows closed TTC and open restated markers and renders "Passage en hors taxes" cost line read-only', async () => {
    expect(costLinePath({ source: 'cost_basis_switch', docId: 's1' })).toBeNull();

    // Open restated project: marker banner in Bilan + read-only "Passage en hors taxes" cost line
    const open = renderAt(`/a/projet/projets/${projId(1)}`, {
      server: {
        costBasisMarkers: {
          [projId(1)]: { marker: 'restated_at_switch', switchDate: '2026-11-27' },
          [projId(3)]: { marker: 'ttc_before_switch', switchDate: '2026-11-27' },
        },
        extraCostLines: [
          {
            source: 'cost_basis_switch',
            id: costId(99),
            docId: costId(98),
            docDate: '2026-11-27',
            label: 'Passage en hors taxes',
            kind: 'materials',
            kindSet: false,
            amountCentimes: -1000,
          },
          {
            source: 'cost_basis_switch',
            id: costId(99),
            docId: costId(98),
            docDate: '2026-11-27',
            label: 'Passage en hors taxes',
            kind: 'other',
            kindSet: false,
            amountCentimes: -2000,
          },
        ],
      },
    });
    await screen.findByRole('heading', { name: 'Cuisine villa Anfa' });
    await open.user.click(screen.getByRole('tab', { name: 'Bilan' }));
    expect(await screen.findByText('Passé en hors taxes le 27/11/2026')).toBeInTheDocument();
    const switchCells = await screen.findAllByText('Passage en hors taxes');
    expect(switchCells).toHaveLength(2);
    const matRow = switchCells[0]!.closest('tr')!;
    const otherRow = switchCells[1]!.closest('tr')!;
    expect(within(matRow).getByText('Matières')).toBeInTheDocument();
    expect(within(otherRow).getByText('Autre')).toBeInTheDocument();
    for (const row of [matRow, otherRow]) {
      expect(within(row).queryByRole('combobox')).toBeNull();
      expect(within(row).queryByRole('link')).toBeNull();
    }
    open.router.dispose();
    document.body.innerHTML = '';

    // Closed project before switch: "Valorisé TTC (avant le 27/11/2026)"
    const closed = renderAt(`/a/projet/projets/${projId(3)}`, {
      server: {
        costBasisMarkers: {
          [projId(3)]: { marker: 'ttc_before_switch', switchDate: '2026-11-27' },
        },
      },
    });
    await screen.findByRole('heading', { name: 'Escalier métal' });
    await closed.user.click(screen.getByRole('tab', { name: 'Bilan' }));
    expect(await screen.findByText('Valorisé TTC (avant le 27/11/2026)')).toBeInTheDocument();
  });

  it('H9: a project tag name is a button; Enter on it opens the edit dialog without the mouse', async () => {
    const { user } = renderAt('/a/projet/etiquettes');
    const tag = await screen.findByRole('button', { name: 'Cuisine' });
    tag.focus();
    expect(tag).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});

describe('Bureau directory, cards and filter bars on Projets', () => {
  it('filters projects by status in one click and opens either the task board or the project sheet from the card', async () => {
    const { user, router } = renderAt('/a/projet/projets');
    await screen.findByText('Cuisine villa Anfa');
    const bar = screen.getByRole('navigation', { name: 'Filtres des projets' });
    await user.click(within(bar).getByRole('button', { name: 'Clôturés' }));
    await waitFor(() => expect(screen.queryByText('Cuisine villa Anfa')).toBeNull());
    expect(await screen.findByText('Escalier métal')).toBeInTheDocument();

    const card = screen.getByRole('article', { name: 'Escalier métal' });
    await user.click(within(card).getByRole('link', { name: 'Fiche projet' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/projet/projets/${projId(3)}`));
  });

  it('switches cleanly between Annulé and Clôturé without combining statuses while preserving Mes projets', async () => {
    const { user, router, pj, calls } = renderAt('/a/projet/projets?f=cancelled');
    pj.projects.find((p) => p.id === projId(2))!.status = 'cancelled';

    expect(await screen.findByText('Portail atelier')).toBeInTheDocument();
    expect(screen.queryByText('Escalier métal')).toBeNull();
    const bar = screen.getByRole('navigation', { name: 'Filtres des projets' });
    const cancelledChip = within(bar).getByRole('button', { name: 'Annulés' });
    const closedChip = within(bar).getByRole('button', { name: 'Clôturés' });
    const mineToggle = screen.getByRole('button', { name: 'Mes projets' });
    expect(cancelledChip).toHaveAttribute('aria-pressed', 'true');
    expect(closedChip).toHaveAttribute('aria-pressed', 'false');

    await user.click(mineToggle);
    await waitFor(() => expect(mineToggle).toHaveAttribute('aria-pressed', 'true'));

    await user.click(closedChip);
    await waitFor(() => expect(screen.queryByText('Portail atelier')).toBeNull());
    expect(await screen.findByText('Escalier métal')).toBeInTheDocument();
    expect(closedChip).toHaveAttribute('aria-pressed', 'true');
    expect(cancelledChip).toHaveAttribute('aria-pressed', 'false');
    expect(mineToggle).toHaveAttribute('aria-pressed', 'true');
    expect(new URLSearchParams(router.state.location.search).get('f')?.split(',').sort()).toEqual(['closed', 'mine']);
    expect((calls('projects.list').at(-1)!.input as { filters: string[] }).filters.slice().sort()).toEqual(['closed', 'mine']);

    await user.click(cancelledChip);
    await waitFor(() => expect(screen.queryByText('Escalier métal')).toBeNull());
    expect(await screen.findByText('Portail atelier')).toBeInTheDocument();
    expect(cancelledChip).toHaveAttribute('aria-pressed', 'true');
    expect(closedChip).toHaveAttribute('aria-pressed', 'false');
    expect(mineToggle).toHaveAttribute('aria-pressed', 'true');
    expect(new URLSearchParams(router.state.location.search).get('f')?.split(',').sort()).toEqual(['cancelled', 'mine']);
    expect((calls('projects.list').at(-1)!.input as { filters: string[] }).filters.slice().sort()).toEqual(['cancelled', 'mine']);
  });

  it.each([
    ['open', 'Ouverts', ['open']],
    // never a Projets filter: dropped, so the link shows every project
    ['active', 'Tous', []],
  ])('an old ?f=%s link still works (tab %s)', async (f, tab, filters) => {
    const { calls } = renderAt(`/a/projet/projets?f=${f}`);
    expect(await screen.findByText('Cuisine villa Anfa')).toBeInTheDocument();
    const bar = screen.getByRole('navigation', { name: 'Filtres des projets' });
    expect(within(bar).getByRole('button', { name: tab })).toHaveAttribute('aria-pressed', 'true');
    expect((calls('projects.list').at(-1)!.input as { filters: string[] }).filters).toEqual(filters);
    expect(screen.queryByText('Escalier métal') === null).toBe(f === 'open');
  });

  it('Ouverts holds drafts and accepted projects together', async () => {
    const { user } = renderAt('/a/projet/projets');
    await screen.findByText('Escalier métal');
    const bar = screen.getByRole('navigation', { name: 'Filtres des projets' });
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Tous', 'Ouverts', 'Brouillons', 'Acceptés', 'Clôturés', 'Annulés']);
    await user.click(within(bar).getByRole('button', { name: 'Ouverts' }));
    await waitFor(() => expect(screen.queryByText('Escalier métal')).toBeNull());
    expect(await screen.findByText('Cuisine villa Anfa')).toBeInTheDocument();
  });

  it('offers a direct Fiche projet shortcut from the task board control panel', async () => {
    renderAt(`/a/projet/taches-projet?p=${projId(1)}`);
    const link = await screen.findByRole('link', { name: 'Fiche projet' });
    expect(link).toHaveAttribute('href', `/a/projet/projets/${projId(1)}`);
  });
});

describe('the task board without a project', () => {
  it('keeps its heading and links to the projects', async () => {
    renderAt('/a/projet/taches-projet');
    expect(await screen.findByRole('link', { name: i18n.t('projet:board.seeProjects') })).toHaveAttribute('href', '/a/projet/projets');
    expect(screen.getByRole('heading', { level: 1, name: i18n.t('projet:board.title') })).toBeInTheDocument();
  });
});
