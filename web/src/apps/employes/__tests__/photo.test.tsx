// 0198 "photo à prendre": employees made by an import carry the company's grey silhouette. The list shows a
// "Photo à prendre" badge and a "Photo manquante" filter; Employés › Photo manquante (employees.edit only) opens
// on it; the form says so and offers "Ajouter la photo" (upload the face, workers.save), after which the employee
// leaves the list.
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { companyServer } from '../../fixtures';
import { visibleMenu } from '../../registry';
import { EMPLOYES } from '../app';
import { demoWorkers, workerId, workersServer } from '../fixtures';
import { employeeBanner, filterWorkers, isPhotoMissing } from '../logic';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const RH = ['employees.view', 'employees.edit', 'wages.view', 'wages.edit'];
/** Workers 1 and 4 still on the silhouette (worker 1 also has an identity waiting for the Checker). */
const withMissing = () => demoWorkers().map((w, i) => ({ ...w, photoMissing: i === 0 || i === 3 }));

function renderAt(path: string, permissions: string[] = RH) {
  const w = workersServer({ permissions, workers: withMissing() });
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer(), ...w.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
    'POST /v1/files': (b) => ({ status: 200, body: { id: new URLSearchParams((b as { query: string }).query).get('id'), mime: 'image/png', bytes: 3 } }),
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, w, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('photo à prendre: rules', () => {
  it('the filter keeps the employees on the silhouette (and still hides the archived)', () => {
    const all = withMissing();
    expect(filterWorkers(all, ['photo_missing']).map((w) => w.id)).toEqual([workerId(1), workerId(4)]);
    expect(filterWorkers(all, ['photo_missing', 'permanent']).map((w) => w.id)).toEqual([workerId(1), workerId(4)]);
    expect(filterWorkers(all, ['photo_missing', 'journalier'])).toEqual([]);
    // a server before 0198 sends no flag: nobody is "photo à prendre"
    expect(filterWorkers(demoWorkers(), ['photo_missing'])).toEqual([]);
    expect(isPhotoMissing({ photoMissing: undefined })).toBe(false);
  });

  it('the banner: a refused identity first, then the photo, then an identity waiting', () => {
    expect(employeeBanner({ identityStatus: 'rejected', photoMissing: true })).toEqual({ tone: 'danger', key: 'identity.rejected' });
    expect(employeeBanner({ identityStatus: 'waiting', photoMissing: true })).toEqual({ tone: 'warning', key: 'photo.banner' });
    expect(employeeBanner({ identityStatus: 'waiting', photoMissing: false })).toEqual({ tone: 'info', key: 'identity.waiting' });
    expect(employeeBanner({ identityStatus: 'approved' })).toBeNull();
  });

  it('the menu entry "Photo manquante" only for employees.edit', () => {
    const ids = (codes: string[]) => visibleMenu(EMPLOYES, new Set(codes))[0]?.children?.map((n) => n.id);
    expect(ids(RH)).toContain('photo-manquante');
    expect(ids(['employees.view'])).not.toContain('photo-manquante');
  });
});

describe('photo à prendre: screens', () => {
  it('the list shows the badge; Photo manquante opens on the filter', async () => {
    renderAt('/a/employes/photo-manquante');
    const table = await screen.findByRole('table');
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(3)); // header + 2
    expect(within(table).getAllByText('Photo à prendre')).toHaveLength(2);
    expect(within(table).getByText('Brahim Démo')).toBeInTheDocument();
    expect(within(table).queryByText('Youssef Exemple')).toBeNull();
    expect(screen.getAllByText('Photo manquante').length).toBeGreaterThan(0);
  });

  it('the main list: the badge on those rows only, the filter offered', async () => {
    renderAt('/a/employes/employes?view=list');
    const table = await screen.findByRole('table');
    await waitFor(() => expect(within(table).getByText('Youssef Exemple')).toBeInTheDocument());
    expect(within(table).getAllByText('Photo à prendre')).toHaveLength(2);
  });

  it('the form: banner, "Ajouter la photo" uploads the face and saves it; the badge goes', async () => {
    const { user, calls, w } = renderAt(`/a/employes/employes/${workerId(4)}`);
    expect(await screen.findByText(/Photo à prendre : cet employé a été importé sans photo/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ajouter la photo' }));
    const dialog = await screen.findByRole('dialog');
    // nothing picked: asked for the face, nothing sent
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer la photo' }));
    expect(within(dialog).getByText('Choisissez la photo du visage.')).toBeInTheDocument();
    expect(calls('workers.save')).toHaveLength(0);
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e])], 'visage.png', { type: 'image/png' });
    await user.upload(within(dialog).getByLabelText('Photo du visage'), file);
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer la photo' }));
    await waitFor(() => expect(calls('workers.save')).toHaveLength(1));
    const sent = calls('workers.save')[0]!.input as { id: string; facePhotoPath: string };
    expect(sent.id).toBe(workerId(4));
    expect(sent.facePhotoPath).toMatch(/^file:[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(w.workers.find((x) => x.id === workerId(4))!.photoMissing).toBe(false);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ajouter la photo' })).toBeNull());
  });

  it('employees.view only: no button on the form', async () => {
    renderAt(`/a/employes/employes/${workerId(4)}`, ['employees.view']);
    expect(await screen.findByText(/Photo à prendre : cet employé/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajouter la photo' })).toBeNull();
  });
});
