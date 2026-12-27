// W12 Employés (Ali's RH rules): employees.view reads, employees.edit changes; wages only with wages.view (changed
// with wages.edit, the pay keys never sent without it); a CIN / CNSS change goes to the Checker; the ID photo is
// never shown; kanban / list / form on workers.list / workers.save; a new employee needs a name, the face is optional
// (without one: PHOTO_PLACEHOLDER_FACE, the server's silhouette, "Photo à prendre").
import { mePermissions, PHOTO_PLACEHOLDER_FACE, workersList, workersSave } from '@erp/contract';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS, visibleApps, visibleMenu } from '../../registry';
import { EMPLOYES } from '../app';
import { siteHint } from '../screens';
import { demoWorkers, drawnAvatarSvg, SILHOUETTE_PATH, workerId, workersServer } from '../fixtures';
import { filterWorkers, toDraft, touchesIdentity, validateDraft, workerCreateInput, workerUpdateInput, type Employee } from '../logic';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const RH = ['employees.view', 'employees.edit', 'wages.view', 'wages.edit'];

function renderAt(path: string, permissions: string[] = RH, overrides: FixtureEntry[] = []) {
  const w = workersServer({ permissions });
  const own = [...overrides, fixture(mePermissions, permissions), ...companyServer(), ...w.entries];
  // S3: the chatter under the employee form (ops this server does not answer itself)
  const chatter = chatterServer().entries.filter((e) => !own.some((o) => o.op === e.op));
  const transport = fixtureTransport([...own, ...chatter], {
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

const rec = (n: number, wagesEdit = true): Employee => ({ ...demoWorkers()[n - 1]!, wagesEdit });

describe('employee rules', () => {
  it('only the changed keys; the pay keys only for wages.edit; a CIN / CNSS change goes to the Checker', () => {
    const r = rec(1);
    expect(workerUpdateInput(toDraft(r), r)).toBeNull();
    expect(workerUpdateInput({ ...toDraft(r), trade: ' Coffreur ' }, r)).toEqual({ id: r.id, trade: 'Coffreur' });
    expect(workerUpdateInput({ ...toDraft(r), dayRate: '250,50' }, r)).toEqual({ id: r.id, dayRateCentimes: 25_050 });
    expect(workerUpdateInput({ ...toDraft(r), dayRate: '' }, r)).toEqual({ id: r.id, dayRateCentimes: null });
    // without wages.edit the pay keys are never sent, even when the draft differs
    const ro = rec(1, false);
    expect(workerUpdateInput({ ...toDraft(ro), dayRate: '999', payBasis: 'heure' }, ro)).toBeNull();
    const id = workerUpdateInput({ ...toDraft(r), idNumber: 'ZZ1234' }, r);
    expect(id).toEqual({ id: r.id, idNumber: 'ZZ1234' });
    expect(touchesIdentity(id)).toBe(true);
    expect(touchesIdentity(workerUpdateInput({ ...toDraft(r), trade: 'Peintre' }, r))).toBe(false);
    expect(workerUpdateInput({ ...toDraft(r), cnssNumber: '  ' }, r)).toEqual({ id: r.id, cnssNumber: null });
  });

  it('validation: name and kind required, CIN / CNSS shape, the rate an amount', () => {
    const d = toDraft(rec(1));
    expect(validateDraft(d)).toEqual({});
    expect(validateDraft({ ...d, displayName: ' ' })).toEqual({ displayName: 'required' });
    expect(validateDraft({ ...d, idNumber: 'A1' })).toEqual({ idNumber: 'invalidNumber' });
    expect(validateDraft({ ...d, dayRate: '12,345' })).toEqual({ dayRate: 'invalidAmount' });
    expect(workerCreateInput({ displayName: ' Ali ', trade: 'Maçon', workerKind: 'tacheron', facePhotoPath: 'file:x' })).toEqual({ id: null, displayName: 'Ali', trade: 'Maçon', workerKind: 'tacheron', facePhotoPath: 'file:x' });
  });

  it('filters: kind (OR), sans CNSS, archived only on demand', () => {
    const all = demoWorkers();
    expect(filterWorkers(all, []).every((w) => w.active)).toBe(true);
    expect(filterWorkers(all, ['archived']).every((w) => !w.active)).toBe(true);
    expect(filterWorkers(all, ['tacheron', 'journalier']).every((w) => w.workerKind !== 'permanent')).toBe(true);
    expect(filterWorkers(all, ['no_cnss']).every((w) => w.cnssState === 'a_immatriculer')).toBe(true);
  });

  it('fixtures: drawn faces only (an SVG), never a photo of anybody', () => {
    expect(drawnAvatarSvg('Brahim Démo', 1)).toMatch(/^<svg [^>]*>.*BD<\/text><\/svg>$/);
    expect(demoWorkers().every((w) => w.facePhotoPath.startsWith('file:'))).toBe(true);
    // the invented rows are what the contract allows
    const parsed = workersList.output.safeParse(demoWorkers());
    expect(parsed.success ? null : parsed.error.issues.slice(0, 3)).toBeNull();
  });
});

describe('tile and menus', () => {
  it('employees.view opens the tile; the pilot menu has Employés only (the rest is replica-only)', () => {
    expect(visibleApps(APPS, new Set(['employees.view'])).map((a) => a.id)).toContain('employes');
    expect(visibleApps(APPS, new Set(['sales.view'])).map((a) => a.id)).not.toContain('employes');
    expect(visibleMenu(EMPLOYES, new Set(['employees.view'])).map((n) => n.id)).toEqual(['employes-menu']);
    expect(visibleMenu(EMPLOYES, new Set(['employees.view']), true).map((n) => n.id)).toEqual(['employes-menu', 'departements', 'configuration']);
  });
});

describe('Employés screens', () => {
  it('kanban: active workers with trade and kind; the face from the file route', async () => {
    renderAt('/a/employes/employes');
    expect(await screen.findByText('Brahim Démo')).toBeInTheDocument();
    expect(screen.getAllByText('Maçon').length).toBeGreaterThan(0);
    const img = document.querySelector('img[src*="/v1/files/"]');
    expect(img).not.toBeNull();
  });

  it('list: the Tâcheron filter', async () => {
    const { user } = renderAt('/a/employes/employes?view=list&f=tacheron');
    const rows = await screen.findAllByRole('row');
    expect(rows.length).toBeGreaterThan(1);
    for (const r of rows.slice(1)) if (r.textContent?.trim()) expect(within(r).getByText('Tâcheron')).toBeInTheDocument();
    expect(user).toBeDefined();
  });

  it('0106 list: the Chantier column from workers.list (empty when none or a hidden site)', async () => {
    renderAt('/a/employes/employes?view=list');
    const brahim = (await screen.findByText('Brahim Démo')).closest('tr')!;
    expect(within(brahim).getByText('Chantier Démo Nord')).toBeInTheDocument();
    const youssef = screen.getByText('Youssef Exemple').closest('tr')!;
    expect(within(youssef).getByText('Chantier Exemple Sud')).toBeInTheDocument();
    const mustapha = screen.getByText('Mustapha Essai').closest('tr')!;
    expect(within(mustapha).queryByText(/Chantier/)).toBeNull();
  });

  it('0106 form: the chantier read only, with the day of the roll call it comes from', async () => {
    renderAt(`/a/employes/employes/${workerId(1)}`);
    expect(await screen.findByText('Chantier Démo Nord')).toBeInTheDocument();
    expect(screen.getByText('Selon le pointage du 10/11/2026.')).toBeInTheDocument();
    expect(siteHint({ siteName: null, siteLastDay: null })).toBe('Aucun pointage sur un chantier auquel vous avez accès.');
    // a server before 0106 sends no site keys at all
    expect(siteHint({})).toBe('Aucun pointage sur un chantier auquel vous avez accès.');
  });

  it('prints only the employment sheet, including for a reader without edit rights', async () => {
    const { user, calls } = renderAt(`/a/employes/employes/${workerId(1)}`, ['employees.view']);
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    try {
      await user.click(await screen.findByRole('button', { name: 'Actions' }));
      expect(screen.queryByRole('menuitem', { name: 'Dupliquer' })).toBeNull();
      await user.click(screen.getByRole('menuitem', { name: 'Imprimer' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Fiche de l’employé' }));
      expect(dialog.getByText('Brahim Démo')).toBeInTheDocument();
      const page = document.querySelector('.o-print-page')!;
      expect(page).toHaveTextContent('Brahim Démo');
      expect(page).not.toHaveTextContent(/AB100000|CNSS|CIN|Salaire|DH/);
      expect(page.querySelector('img')).toBeNull();
      await user.click(dialog.getByRole('button', { name: 'Imprimer' }));
      expect(print).toHaveBeenCalledTimes(1);
      await user.click(dialog.getByRole('button', { name: 'Annuler' }));
      expect(document.querySelector('.o-print-page')).toBeNull();
      expect(calls(workersSave.name)).toHaveLength(0);
    } finally {
      print.mockRestore();
    }
  });

  it('duplicates only the trade and kind and still needs a new name before saving (the face is optional)', async () => {
    const { user, calls, router } = renderAt(`/a/employes/employes/${workerId(1)}`);
    const source = rec(1);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dupliquer' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Nouvel employé' }));
    expect(await screen.findByLabelText('Métier')).toHaveValue(source.trade);
    expect(screen.getByLabelText("Type d'employé")).toHaveValue(source.workerKind);
    expect(screen.getByLabelText("Nom de l'employé")).toHaveValue('');
    expect(router.state.location.state).toEqual({ job: { trade: source.trade, kind: source.workerKind } });
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Ce champ est obligatoire.')).toBeInTheDocument();
    expect(screen.queryByText('Choisissez la photo du visage.')).toBeNull();
    expect(calls(workersSave.name)).toHaveLength(0);
  });

  it('D23, phone: a changed employee gets one worded, primary Enregistrer (pinned); Annuler brings the form back', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('48em'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      const { user } = renderAt(`/a/employes/employes/${workerId(1)}`);
      const name = await screen.findByLabelText("Nom de l'employé");
      const form = document.querySelector('.o-form-view')!;
      expect(form).not.toHaveAttribute('data-pin-save');
      await user.type(name, ' x');
      const save = screen.getByRole('button', { name: 'Enregistrer' });
      expect(save).toHaveTextContent('Enregistrer');
      expect(save).toHaveClass('o-btn--primary');
      expect(form).toHaveAttribute('data-pin-save');
      expect(form.querySelectorAll('.o-btn--primary')).toHaveLength(1);
      await user.click(screen.getByRole('button', { name: 'Annuler les modifications' }));
      expect(form).not.toHaveAttribute('data-pin-save');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('S3: the employee form has its chatter (record type employee, the employee id)', async () => {
    const { calls } = renderAt(`/a/employes/employes/${workerId(1)}`);
    expect(await screen.findByRole('heading', { name: 'Brahim Démo' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Discussion' })).toBeInTheDocument();
    await waitFor(() => expect(calls('chatter.summary').map((c) => c.input)).toContainEqual({ recordType: 'employee', recordId: workerId(1) }));
  });

  it.each([
    ['fr', 'Actions', 'Réactiver', /Cette personne a déjà une fiche employé active/],
    ['ar', 'إجراءات', 'إعادة تفعيل', /لهذا الشخص بطاقة موظف نشطة بالفعل/],
  ] as const)('explains a refused reactivation in %s on the archived employee form', async (language, actions, restore, message) => {
    const id = workerId(10);
    await setLanguage(language);
    try {
      const { user, calls } = renderAt(`/a/employes/employes/${id}`, RH, [failure(workersSave, 409, 'employee_already_active')]);
      await user.click(await screen.findByRole('button', { name: actions }));
      await user.click(screen.getByRole('menuitem', { name: restore }));
      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(calls('workers.save').map(call => call.input)).toEqual([{ id, active: true }]);
    } finally {
      cleanup();
      await setLanguage('fr');
    }
  });

  it('employees.view only: no Salaire tab, nothing editable, the server sent no wage', async () => {
    const { calls } = renderAt(`/a/employes/employes/${workerId(1)}`, ['employees.view']);
    expect(await screen.findByRole('heading', { name: 'Brahim Démo' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Salaire' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Métier' })).toBeNull();
    await waitFor(() => expect(calls('workers.list').length).toBeGreaterThan(0));
  });

  it('wages.view without wages.edit: the rate shown, read only', async () => {
    const { user } = renderAt(`/a/employes/employes/${workerId(2)}`, ['employees.view', 'employees.edit', 'wages.view']);
    await user.click(await screen.findByRole('tab', { name: 'Salaire' }));
    expect(await screen.findByText('210,00')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Taux' })).toBeNull();
  });

  it('wages.edit: change the day rate; the CIN change says it goes to the Checker', async () => {
    const { user, calls } = renderAt(`/a/employes/employes/${workerId(1)}`);
    await user.click(await screen.findByRole('tab', { name: 'Salaire' }));
    const rate = await screen.findByRole('textbox', { name: 'Taux' });
    await user.clear(rate);
    await user.type(rate, '260');
    await user.click(screen.getByRole('tab', { name: 'Informations privées' }));
    const cin = await screen.findByRole('textbox', { name: 'N° de CIN' });
    await user.clear(cin);
    await user.type(cin, 'BK998877');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('workers.save')).toHaveLength(1));
    expect(calls('workers.save')[0]!.input).toEqual({ id: workerId(1), idNumber: 'BK998877', dayRateCentimes: 26_000 });
    expect(await screen.findByText('Enregistré. La CIN et le n° CNSS sont envoyés au Vérificateur.')).toBeInTheDocument();
    expect(await screen.findByText('Identité (CIN / CNSS) en attente du Vérificateur.')).toBeInTheDocument();
  });

  it('a refused identity says so above the sheet; the ID photo is never drawn', async () => {
    renderAt(`/a/employes/employes/${workerId(3)}`);
    expect(await screen.findByText("Le Vérificateur a refusé l'identité (CIN / CNSS) : corrigez-la.")).toBeInTheDocument();
    // only the face (file route); the ID card photo (idDocumentId) has no place on this screen
    expect(document.querySelectorAll('img[src*="/v1/files/"]')).toHaveLength(1);
  });

  it('new employee with a photo: name required, then the face upload and workers.save (unchanged)', async () => {
    const { user, calls, router } = renderAt('/a/employes/nouveau');
    await user.click(await screen.findByRole('button', { name: 'Enregistrer' }));
    expect(screen.getByText('Ce champ est obligatoire.')).toBeInTheDocument();
    // the face is not an error any more: a gentle hint, never role=alert
    expect(screen.queryByText('Choisissez la photo du visage.')).toBeNull();
    expect(calls('workers.save')).toHaveLength(0);
    await user.type(screen.getByLabelText("Nom de l'employé"), 'Nouvel Ouvrier');
    await user.type(screen.getByLabelText('Métier'), 'Ferrailleur');
    await user.selectOptions(screen.getByLabelText("Type d'employé"), 'tacheron');
    await user.upload(screen.getByLabelText('Photo du visage (facultative)'), new File([new Uint8Array([1, 2, 3])], 'visage.png', { type: 'image/png' }));
    // a photo is there: no hint, a way to take it back
    expect(screen.queryByText(/Sans photo, cette personne n'apparaît pas sur l'écran de connexion/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Retirer la photo' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('workers.save')).toHaveLength(1));
    const fileId = new URLSearchParams((calls('POST /v1/files')[0]!.input as { query: string }).query).get('id');
    expect(calls('workers.save')[0]!.input).toEqual({ id: null, displayName: 'Nouvel Ouvrier', trade: 'Ferrailleur', workerKind: 'tacheron', facePhotoPath: `file:${fileId}` });
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/employes\/employes\/00000000-0000-4000-8000-0000000079\d\d$/));
  });

  it('a double click before React repaints creates just one employee', async () => {
    const { user, calls, router } = renderAt('/a/employes/nouveau');
    await user.type(await screen.findByLabelText("Nom de l'employé"), 'Employé Unique');
    const save = screen.getByRole('button', { name: 'Enregistrer' });
    act(() => {
      save.click();
      save.click();
    });
    expect(save).toBeDisabled();
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/employes\/employes\//));
    expect(calls('workers.save')).toHaveLength(1);
  });

  it('a refused creation leaves the employee draft available for a retry', async () => {
    const { user, calls } = renderAt('/a/employes/nouveau', RH, [failure(workersSave, 409, 'employee_already_active')]);
    const name = await screen.findByLabelText("Nom de l'employé");
    await user.type(name, 'Employé à corriger');
    const save = screen.getByRole('button', { name: 'Enregistrer' });
    await user.click(save);
    await waitFor(() => expect(save).toBeEnabled());
    expect(name).toHaveValue('Employé à corriger');
    await user.click(save);
    await waitFor(() => expect(calls('workers.save')).toHaveLength(2));
  });

  it('new employee without a photo (office PC): saved with the silhouette, "Photo à prendre" on the form and the list', async () => {
    const { user, calls, router, w } = renderAt('/a/employes/nouveau');
    // the hint is plain text under the picker, not an alert, and nothing blocks the save
    const hint = await screen.findByText(/Sans photo, cette personne n'apparaît pas sur l'écran de connexion et ne peut pas se connecter par son visage\./);
    expect(hint.closest('[role="alert"]')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // 2026-12-18 info sweep: "only the name is required" stays written; the rest of the explanation is behind the "i"
    expect(screen.getByText('Seul le nom est obligatoire.')).toBeVisible();
    const later = screen.getByText(/La CIN, le n° CNSS et le taux s'ajoutent ensuite sur la fiche/);
    expect(later).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Nouvel employé' }));
    expect(later).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Nouvel employé' }));
    await user.type(screen.getByLabelText("Nom de l'employé"), 'Employé Bureau');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('workers.save')).toHaveLength(1));
    // no upload: the server makes the face (0198)
    expect(calls('POST /v1/files')).toHaveLength(0);
    expect(calls('workers.save')[0]!.input).toEqual({ id: null, displayName: 'Employé Bureau', trade: '', workerKind: 'journalier', facePhotoPath: PHOTO_PLACEHOLDER_FACE });
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/employes\/employes\/00000000-0000-4000-8000-0000000079\d\d$/));
    const made = w.workers.find((x) => x.displayName === 'Employé Bureau')!;
    expect(made).toMatchObject({ facePhotoPath: SILHOUETTE_PATH, photoMissing: true });
    // the form: the silhouette image (a real file, never a broken image), the banner and "Ajouter la photo"
    expect(await screen.findByText(/Photo à prendre : prenez la photo de son visage/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ajouter la photo' })).toBeVisible();
    expect(document.querySelector(`img[src*="${SILHOUETTE_PATH.slice(5)}"]`)).not.toBeNull();
  });

  it('new employee: a picked photo taken back saves with the silhouette; edit then adds the real photo', async () => {
    const { user, calls, router, w } = renderAt('/a/employes/nouveau');
    await user.type(await screen.findByLabelText("Nom de l'employé"), 'Employé Retour');
    await user.upload(screen.getByLabelText('Photo du visage (facultative)'), new File([new Uint8Array([1, 2, 3])], 'visage.png', { type: 'image/png' }));
    await user.click(screen.getByRole('button', { name: 'Retirer la photo' }));
    expect(screen.queryByRole('button', { name: 'Retirer la photo' })).toBeNull();
    expect(screen.getByText(/Sans photo, cette personne n'apparaît pas sur l'écran de connexion/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('workers.save')).toHaveLength(1));
    expect(calls('POST /v1/files')).toHaveLength(0);
    expect(calls('workers.save')[0]!.input).toMatchObject({ facePhotoPath: PHOTO_PLACEHOLDER_FACE });
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/employes\/employes\//));
    // edit: Ajouter la photo puts the real face (same checks as before), the badge goes
    await user.click(await screen.findByRole('button', { name: 'Ajouter la photo' }));
    const dialog = await screen.findByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Photo du visage'), new File([new Uint8Array([4, 5, 6])], 'vrai.png', { type: 'image/png' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer la photo' }));
    await waitFor(() => expect(calls('workers.save')).toHaveLength(2));
    const fileId = new URLSearchParams((calls('POST /v1/files')[0]!.input as { query: string }).query).get('id');
    expect(calls('workers.save')[1]!.input).toEqual({ id: w.workers.find((x) => x.displayName === 'Employé Retour')!.id, facePhotoPath: `file:${fileId}` });
    expect(w.workers.find((x) => x.displayName === 'Employé Retour')).toMatchObject({ facePhotoPath: `file:${fileId}`, photoMissing: false });
  });

  it('new employee page in Arabic: the optional face and its hint', async () => {
    await setLanguage('ar');
    try {
      renderAt('/a/employes/nouveau');
      expect(await screen.findByText(/بدون صورة، لا يظهر هذا الشخص في شاشة تسجيل الدخول/)).toBeInTheDocument();
      expect(screen.getByLabelText('صورة الوجه (اختيارية)')).toBeInTheDocument();
    } finally {
      await setLanguage('fr');
    }
  });

  it('employees.view without employees.edit: no Nouveau, the new page is closed', async () => {
    const { router } = renderAt('/a/employes/nouveau', ['employees.view']);
    expect(await screen.findByText("Vous n'avez pas accès à cet écran.")).toBeInTheDocument(); // B6: said, not sent home
    expect(router.state.location.pathname).not.toBe('/');
  });
});
