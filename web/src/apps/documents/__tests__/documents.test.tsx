// W5 Documents (Drive): the app and its menus by right; the pure helpers (tree, paths, upload block, rules,
// refusals, the list input); the Drive screen against the invented server: folders the server hides stay hidden
// (RH for the ventes role, a folder with a rule), cards never fetch a file, upload -> tag -> move -> new version ->
// restore a version -> bin -> restore, the 25 MB refusal before any byte, the same ids on "Réessayer", a
// read-only company keeps download only, the meter equals drive.usage; Pièces de la société; the workspace form.
import { customersList, driveActionsList, driveActionsRun, driveActionsSave, driveDocumentsCreate, driveDocumentsDeletePermanently, driveDocumentsGet, driveDocumentsLock, LIST_MAX, mePermissions, portalSharedDocumentsList, portalShareDocument, type OpInput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { SettingsPage } from '../../../views/settings/SettingsPage';
import { fileUploadRoute } from '../../comptabilite/fixtures';
import { companyServer, demoPlan, planFixtures } from '../../fixtures';
import { DOCUMENTS, firstAction, visibleApps, visibleMenu } from '../../registry';
import type { ViewState } from '../../../views/url-state';
import { activeFilters, toggleFilter } from '../../../views/search/model';
import { DOCS_SEARCH, listInput } from '../DrivePage';
import { i18n } from '../../../i18n';
import { espaceDraft, espaceWrites, savedName, type Espace } from '../espaces';
import { resetPending } from '../events';
import { CANCELLED_DOCS, driveServer, DOCS, FOLDERS, IDENTITY_FOLDER_ID, ROLES, TAGS, type DriveOptions } from '../fixtures';
import { accessRules, canDeleteForever, canPreview, descendants, driveRefusalOf, folderPath, folderTree, formatBytes, parseWorkspace, recordPath, tooLarge, uploadBlock, usagePercent, type Folder } from '../logic';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
  settings: (p) => (p.action.settings ? <SettingsPage def={p.action.settings} /> : null),
};

const OWNER = ['drive.view', 'drive.upload', 'drive.manage', 'employees.view', 'audit.view'];
const VENTES = ['sales.view', 'partners.view', 'drive.view', 'drive.upload'];

function renderAt(path: string, opts: { permissions?: string[]; drive?: DriveOptions; first?: FixtureEntry[]; plan?: Parameters<typeof planFixtures> } = {}) {
  const drive = driveServer(opts.drive ?? (opts.permissions ? { permissions: opts.permissions, isOwner: false, roleId: ROLES.ventes } : {}));
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? OWNER), ...companyServer(), ...planFixtures(...(opts.plan ?? [])), ...drive.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
    'POST /v1/files': drive.uploadRoute(fileUploadRoute),
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, drive, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name), all: transport.calls };
}

const panel = () => screen.getByRole('navigation', { name: 'Espace de travail' });
const inspector = () => screen.getByRole('complementary', { name: 'Infos et étiquettes' });
const pdf = (name: string, size = 1200) => new File([new Uint8Array(size)], name, { type: 'application/pdf', lastModified: 1_700_000_000_000 });

beforeEach(() => resetPending());

describe('Workspace actions', () => {
  const action = {
    id: '00000000-0000-4000-8000-000000001562', folderId: FOLDERS.societe, destinationId: FOLDERS.achats,
    label: 'Classer les justificatifs', tagId: null, revision: 1, enabled: true,
  };

  it('opens the workspace’s own actions, creates a button, then disables and enables it by revision', async () => {
    let rows: (typeof action)[] = [];
    const { user, router, calls } = renderAt(`/a/documents/espaces/${FOLDERS.societe}`, { first: [
      fixture(driveActionsList, () => rows),
      fixture(driveActionsSave, i => {
        rows = [{ ...action, enabled: i.enabled, revision: i.revision + 1 }];
        return { id: action.id };
      }),
    ] });
    await user.click(await screen.findByRole('link', { name: 'Actions' }));
    expect(router.state.location.pathname).toBe('/a/documents/actions');
    expect(router.state.location.search).toContain(FOLDERS.societe);
    await user.click(await screen.findByRole('button', { name: 'Nouvelle action' }));
    const editor = within(await screen.findByRole('dialog'));
    expect(editor.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    await user.type(editor.getByRole('textbox', { name: 'Nom du bouton' }), action.label);
    await user.selectOptions(editor.getByRole('combobox', { name: 'Déplacer vers' }), FOLDERS.achats);
    await user.click(editor.getByRole('button', { name: 'Enregistrer' }));
    await user.click(await screen.findByRole('button', { name: 'Désactiver' }));
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    expect(calls('drive_actions.list')[0]?.input).toEqual({ folderId: FOLDERS.societe, config: true });
    expect(calls('drive_actions.save').map(c => c.input)).toMatchObject([
      { ...action, id: null, revision: 0 },
      { ...action, enabled: false },
      { ...action, revision: 2 },
    ]);
    expect(calls('drive_actions.run')).toHaveLength(0);
  });

  it('shows the destination and runs the chosen action on the displayed document only after confirmation', async () => {
    const { user, calls } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}&doc=${DOCS.attestation}`, {
      first: [fixture(driveActionsList, [action]), fixture(driveActionsRun, { id: DOCS.attestation })],
    });
    await user.click(await screen.findByRole('button', { name: action.label }));
    const dialog = within(await screen.findByRole('dialog', { name: action.label }));
    expect(dialog.getByText(/Achats/)).toBeVisible();
    expect(calls('drive_actions.run')).toHaveLength(0);
    await user.click(dialog.getByRole('button', { name: 'Appliquer' }));
    await waitFor(() => expect(calls('drive_actions.run')).toHaveLength(1));
    expect(calls('drive_actions.run')[0]!.input).toEqual({
      documentId: DOCS.attestation, actionId: action.id, revision: 1, clientEventId: expect.any(String),
    });
    expect(calls('drive_documents.move')).toHaveLength(0);
  });

  it('does not fetch document workflows for read-only companies', async () => {
    const { calls } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}&doc=${DOCS.attestation}`, {
      plan: [demoPlan({ access: 'read_only', state: 'locked' })],
    });
    await waitFor(() => expect(inspector()).toHaveAttribute('data-doc', DOCS.attestation));
    expect(calls('drive_actions.list')).toHaveLength(0);
  });
});

describe('Documents app by right', () => {
  it('the tile needs drive.view; Documents is the first screen; configuration needs drive.manage; stubs replica only', () => {
    expect(visibleApps([DOCUMENTS], new Set(['sales.view']))).toEqual([]);
    expect(visibleApps([DOCUMENTS], new Set(['drive.view']))).toHaveLength(1);
    expect(firstAction(DOCUMENTS, new Set(['drive.view']))).toBe('documents');
    const viewer = JSON.stringify(visibleMenu(DOCUMENTS, new Set(['drive.view'])));
    expect(viewer).toContain('pieces');
    expect(viewer).not.toContain('espaces');
    const manager = JSON.stringify(visibleMenu(DOCUMENTS, new Set(OWNER)));
    expect(manager).toContain('espaces');
    expect(manager).toContain('etiquettes');
    expect(manager).not.toContain('partages');
    expect(JSON.stringify(visibleMenu(DOCUMENTS, new Set(OWNER), true))).toContain('partages');
  });
});

describe('portal sharing on the document', () => {
  const id = '00000000-0000-4000-8a33-000000000001';
  const row = {
    id, name: 'TEST Azilal', photoPath: 'test/item.jpg', legalName: null, ice: null, taxId: null, tradeRegister: null,
    tradeRegisterCity: null, professionalTax: null, address: null, city: 'Azilal', phone: null, isCompany: true,
    paymentTermsDays: null, active: true, activityState: 'none' as const, salesCount: 0, invoiceCount: 0,
  };
  const path = `/a/documents/documents?ws=${FOLDERS.societe}&doc=${DOCS.attestation}`;
  const first = () => [...companyServer({ customerPortal: true }), fixture(portalSharedDocumentsList, [])];
  const permissions = [...OWNER, 'portal.manage', 'partners.view'];

  it('uses valid customer pages, clears stale selection, searches and submits the selected ID', async () => {
    const { user, calls } = renderAt(path, { permissions, drive: {}, first: [
      ...first(), fixture(customersList, (i) => ({
        rows: i.offset || i.search ? [row] : [{ ...row, id: DOCS.attestation, name: 'TEST Marrakech' }],
        total: i.search ? 1 : LIST_MAX + 1, totals: null, groups: [],
      })), fixture(portalShareDocument, { id }),
    ] });
    const select = await screen.findByRole('combobox', { name: 'Choisir un client' });
    const action = screen.getByRole('button', { name: 'Partager avec le client' });
    // 2026-12-18 info sweep: what sharing does is behind the "i" after the title
    const shareInfo = screen.getByText("Rendez ce document visible dans l'espace client d'un client précis.");
    expect(shareInfo).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Partager avec le client' }));
    expect(shareInfo).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Partager avec le client' }));
    await user.selectOptions(select, await screen.findByRole('option', { name: /TEST Marrakech/ }));
    expect(action).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Clients suivants' }));
    expect(await screen.findByRole('option', { name: /TEST Azilal/ })).toBeInTheDocument();
    expect(action).toBeDisabled();
    expect(calls(customersList.name).at(-1)?.input).toMatchObject({ offset: LIST_MAX, limit: LIST_MAX });
    await user.click(screen.getByRole('button', { name: 'Clients précédents' }));
    await user.type(screen.getByRole('searchbox', { name: /Rechercher un client/ }), 'Azilal');
    await user.selectOptions(select, await screen.findByRole('option', { name: /TEST Azilal/ }));
    expect(calls(customersList.name).at(-1)?.input).toMatchObject({ offset: 0, search: { field: 'all', text: 'Azilal' } });
    await user.click(action);
    await waitFor(() => expect(calls(portalShareDocument.name)[0]?.input).toEqual({ customerId: id, driveDocumentId: DOCS.attestation }));
  });

  it('keeps revocation available without requesting an inaccessible directory', async () => {
    const { calls } = renderAt(path, { permissions: [...OWNER, 'portal.manage'], drive: {}, first: [
      fixture(portalSharedDocumentsList, [{ id, customerId: id, customerName: row.name, driveDocumentId: DOCS.attestation,
        documentName: 'TEST', sharedAt: '2026-12-11T09:00:00Z' }]), ...first(),
    ] });
    expect(await screen.findByRole('button', { name: 'Retirer' })).toBeEnabled();
    expect(screen.getByText(/Demandez l’accès aux contacts/)).toBeInTheDocument();
    expect(calls(customersList.name)).toEqual([]);
  });

  it('shows a failed shares read rather than a false empty list', async () => {
    renderAt(path, { permissions, drive: {}, first: [
      failure(portalSharedDocumentsList, 403, 'forbidden_role'), ...first(), fixture(customersList, { rows: [], total: 0, totals: null, groups: [] }),
    ] });
    expect(await screen.findByText(/Impossible de charger les clients/)).toBeInTheDocument();
    expect(screen.queryByText(/Non partagé sur/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Partager avec le client' })).toBeNull();
  });
});

describe('pure helpers', () => {
  const f = (id: string, parentId: string | null, name: string, o: Partial<Folder> = {}): Folder => ({ id, parentId, name, position: 0, systemKey: null, description: '', archived: false, level: 'write', documentCount: 0, ...o });
  const tree = [f('a', null, 'Projets'), f('b', 'a', 'Chantier'), f('c', 'b', 'Plans'), f('d', null, 'RH', { systemKey: 'rh', level: 'read' }), f('e', 'hidden', 'Orphelin')];

  it('tree: depth-first, closed parents hide children, a hidden parent puts the child at the top', () => {
    expect(folderTree(tree).map((r) => `${r.folder.name}:${r.depth}`)).toEqual(['Projets:0', 'Chantier:1', 'Plans:2', 'RH:0', 'Orphelin:0']);
    expect(folderTree(tree, new Set()).map((r) => r.folder.name)).toEqual(['Projets', 'RH', 'Orphelin']);
    expect(folderPath(tree, 'c')).toBe('Projets / Chantier / Plans');
    expect([...descendants(tree, 'a')].sort()).toEqual(['a', 'b', 'c']);
  });

  it('Charger: hidden without drive.upload or in a read-only company; disabled on Tous, the bin and a read folder', () => {
    const up = new Set(['drive.view', 'drive.upload']);
    expect(uploadBlock({ kind: 'folder', id: 'a' }, tree, new Set(['drive.view']), false)).toBe('no_right');
    expect(uploadBlock({ kind: 'folder', id: 'a' }, tree, up, true)).toBe('read_only');
    expect(uploadBlock({ kind: 'all' }, tree, up, false)).toBe('not_here');
    expect(uploadBlock({ kind: 'trash' }, tree, up, false)).toBe('not_here');
    expect(uploadBlock({ kind: 'folder', id: 'd' }, tree, up, false)).toBe('folder_read');
    expect(uploadBlock({ kind: 'folder', id: 'a' }, tree, up, false)).toBe('none');
  });

  it('rules: write wins over read, no duplicates; refusals in plain words; 25 MB', () => {
    expect(accessRules(['x', 'y', 'x'], ['y', 'z'])).toEqual([
      { roleId: 'x', level: 'write' },
      { roleId: 'y', level: 'write' },
      { roleId: 'z', level: 'read' },
    ]);
    expect(driveRefusalOf(new ApiFailure(409, 'quota_exceeded'))).toBe('quota_exceeded');
    expect(driveRefusalOf(new ApiFailure(413, 'too_large'))).toBe('too_large');
    expect(driveRefusalOf(new ApiFailure(404, 'not_found'))).toBe('not_found');
    expect(driveRefusalOf(new ApiFailure(403, 'forbidden_role'))).toBe('forbidden');
    expect(driveRefusalOf(new ApiFailure(403, 'account_read_only'))).toBe('read_only');
    expect(driveRefusalOf(new ApiFailure(0, 'network'))).toBe('network');
    expect(driveRefusalOf(new ApiFailure(409, 'document_linked'))).toBe('document_linked');
    expect(tooLarge(25 * 1024 * 1024)).toBe(false);
    expect(tooLarge(25 * 1024 * 1024 + 1)).toBe(true);
    expect(formatBytes(53)).toBe('53 o');
    expect(formatBytes(1024 ** 3)).toBe('1 Go');
    expect(usagePercent({ bytesUsed: 256 * 1024 ** 2, quotaBytes: 1024 ** 3 })).toBe(25);
    expect(canPreview('application/pdf')).toBe(true);
    expect(canPreview('text/plain')).toBe(false);
    expect(canPreview('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe(false);
    expect(recordPath('quote', 'q1')).toBe('/a/ventes/devis/q1');
    expect(recordPath('employee', 'e1')).toBe('/a/employes/employes/e1');
    expect(recordPath('expense', 'x1')).toBe('/a/finance/depenses?id=x1');
    expect(parseWorkspace('trash')).toEqual({ kind: 'trash' });
    expect(parseWorkspace('nope')).toEqual({ kind: 'all' });
  });

  it('list input: only the op enum values; the bin = filter trashed; one folder, not its children', () => {
    const state = { view: null, filters: ['mine', 'favorites', 'locked'], groupBy: [], search: [{ field: 'name', text: 'devis' }], sort: null, page: 2 };
    const i = listInput(state, { kind: 'folder', id: FOLDERS.societe }, ['unlinked']);
    expect(i.filters).toEqual(['mine', 'locked', 'unlinked']);
    expect(i.folderId).toBe(FOLDERS.societe);
    expect(i.search).toEqual({ field: 'name', text: 'devis' });
    expect(i.offset).toBe(80);
    expect(listInput(state, { kind: 'trash' }, []).filters).toContain('trashed');
    expect(listInput(state, { kind: 'trash' }, []).folderId).toBeNull();
  });

  it('doc-type filter: one vault type -> docType; the vault entry -> anyVaultType; none -> all; unknown ids dropped', () => {
    const base = { view: null, groupBy: [], search: [], sort: null, page: 1 };
    const ws = { kind: 'all' } as const;
    const one = listInput({ ...base, filters: ['doctype_attestation_cnss'] }, ws, []);
    expect(one.docType).toBe('attestation_cnss');
    expect(one.anyVaultType).toBe(false);
    expect(one.filters).toEqual([]);
    const any = listInput({ ...base, filters: ['doctype_vault'] }, ws, []);
    expect(any.docType).toBeNull();
    expect(any.anyVaultType).toBe(true);
    const none = listInput({ ...base, filters: ['mine'] }, ws, []);
    expect(none.docType).toBeNull();
    expect(none.anyVaultType).toBe(false);
    expect(listInput({ ...base, filters: ['doctype_nope'] }, ws, []).docType).toBeNull();
  });

  it('doc-type group is a single choice: ticking B unticks A; the vault entry is one of the choices', () => {
    const ws = { kind: 'all' } as const;
    let st: ViewState = { view: null, filters: ['mine'], groupBy: [], search: [], sort: null, page: 1 };
    const tick = (id: string) => { st = { ...st, ...toggleFilter(DOCS_SEARCH, st, id) }; };
    tick('doctype_statuts');
    tick('doctype_assurance');
    expect(activeFilters(DOCS_SEARCH, st)).toEqual(['mine', 'doctype_assurance']);
    expect(listInput(st, ws, []).docType).toBe('assurance');
    tick('doctype_vault');
    expect(activeFilters(DOCS_SEARCH, st)).toEqual(['mine', 'doctype_vault']);
    expect(listInput(st, ws, [])).toMatchObject({ docType: null, anyVaultType: true });
    tick('doctype_vault');
    expect(activeFilters(DOCS_SEARCH, st)).toEqual(['mine']);
  });

  it('doc-type filter on the demo data returns only that type; the vault entry only typed papers', async () => {
    const transport = fixtureTransport(driveServer({}).entries);
    const ask = async (extra: object) => {
      const r = (await transport.post('/v1/op/drive_documents.list', { filters: [], groupBy: null, search: null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 80, folderId: null, tagIds: [], linked: null, groupKey: null, docType: null, anyVaultType: false, ...extra })) as { body: { data: { rows: { docType: string | null }[] } } };
      return r.body.data.rows;
    };
    const all = await ask({});
    const one = await ask({ docType: 'attestation_cnss' });
    expect(one.length).toBeGreaterThan(0);
    expect(one.length).toBeLessThan(all.length);
    expect(one.every((d) => d.docType === 'attestation_cnss')).toBe(true);
    const vault = await ask({ anyVaultType: true });
    expect(vault.length).toBeGreaterThanOrEqual(one.length);
    expect(vault.every((d) => d.docType !== null)).toBe(true);
    expect(await ask({ docType: 'statuts', anyVaultType: true })).toEqual([]);
  });
});

describe('DO-01 Documents by right', () => {
  it('opens an expiring file in its workspace and restores the library on close', async () => {
    const { user } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}`);
    const scope = await screen.findByRole('navigation', { name: 'Filtres rapides' });
    const soon = within(scope).getByRole('button', { name: 'Expirent bientôt' });
    await user.click(soon);
    expect(soon).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel()).getByRole('button', { name: /^Société/ })).toHaveAttribute('aria-current', 'true');
    await user.click(await screen.findByRole('button', { name: /Attestation fiscale 2026/ }));
    await user.click(await screen.findByRole('button', { name: 'Fermer' }));
    expect(screen.queryByRole('complementary', { name: 'Infos et étiquettes' })).toBeNull();
    expect(soon).toHaveAttribute('aria-pressed', 'true');
  });

  it('the owner sees every folder with counters, RH included; cards draw the type icon, no file is fetched', async () => {
    const { all } = renderAt('/a/documents/documents');
    await waitFor(() => expect(within(panel()).getByRole('button', { name: /^RH/ })).toBeInTheDocument());
    expect(within(panel()).getByRole('button', { name: /^Direction/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Contrat employé Démo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Attestation fiscale 2026/ })).toHaveTextContent('Attestation fiscale');
    expect(screen.getByRole('button', { name: /Attestation fiscale 2026/ })).not.toHaveTextContent('Pièces >');
    // never a GET of a file to draw a card (each one decrypts and writes a download line)
    expect(all.some((c) => c.name.startsWith('GET /v1/files'))).toBe(false);
    // the meter equals drive.usage (120 Mo of 1 Go)
    expect(screen.getByTestId('drive-usage')).toHaveTextContent('120 Mo sur 1 Go');
    // GA-15: only one drive_documents.aggregate call (for the bin); folder counts come from drive_folders.list
    expect(all.filter((c) => c.name === 'drive_documents.aggregate')).toHaveLength(1);
  });

  it('the ventes role: RH and Direction are not drawn and their files are not listed (the server hides them)', async () => {
    renderAt('/a/documents/documents', { permissions: VENTES, plan: [demoPlan({ state: 'active', isOwner: false })] });
    expect(await screen.findByRole('button', { name: /Devis signé client Démo/ })).toBeInTheDocument();
    expect(within(panel()).queryByRole('button', { name: /^RH/ })).toBeNull();
    expect(within(panel()).queryByRole('button', { name: /^Direction/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Contrat employé Démo/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Budget 2027/ })).toBeNull();
    // no drive.manage: no bin / lock buttons on a document
    await userEvent.setup().click(screen.getByRole('button', { name: /Devis signé client Démo/ }));
    expect(await screen.findByRole('button', { name: 'Télécharger' })).toBeInTheDocument();
    expect(within(inspector()).queryByRole('button', { name: /Corbeille/ })).toBeNull();
    expect(within(inspector()).queryByRole('button', { name: /Verrouiller/ })).toBeNull();
    // no audit.view, not the owner: no log
    expect(within(inspector()).queryByRole('region', { name: 'Journal' })).toBeNull();
  });

  it('Charger: hidden (with the sentence kept) where the person cannot add files; shown in a folder the person may write in', async () => {
    // G3: it used to sit disabled next to "Vous ne pouvez pas ajouter de fichiers dans cet espace de travail"
    const { user } = renderAt('/a/documents/documents');
    expect(await screen.findByText('Pour ajouter un fichier, choisissez un espace de travail.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajouter un fichier' })).toBeNull();
    const all = within(panel()).getByRole('button', { name: 'Tous' });
    expect(all).toHaveAttribute('aria-current', 'true');
    await user.click(await within(panel()).findByRole('button', { name: /^Société/ }));
    expect(within(panel()).getByRole('button', { name: /^Société/ })).toHaveAttribute('aria-current', 'true');
    expect(all).not.toHaveAttribute('aria-current');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ajouter un fichier' })).toBeEnabled());
    expect(screen.queryByText('Pour ajouter un fichier, choisissez un espace de travail.')).toBeNull();
    expect(screen.queryByText('Vous ne pouvez pas ajouter de fichiers dans cet espace de travail')).toBeNull();
  });

  it('a read-only company: Charger hidden, the inspector keeps download only', async () => {
    const { user } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}`, { plan: [demoPlan({ access: 'read_only', state: 'locked' })] });
    const card = await screen.findByRole('button', { name: /Attestation fiscale 2026/ });
    expect(screen.queryByRole('button', { name: 'Ajouter un fichier' })).toBeNull();
    await user.click(card);
    expect(await screen.findByRole('button', { name: 'Télécharger' })).toBeInTheDocument();
    expect(within(inspector()).queryByRole('button', { name: /Nouvelle version|Corbeille|Verrouiller/ })).toBeNull();
    expect(within(inspector()).getByLabelText('Nom du document')).toHaveAttribute('readonly');
  });
});

describe('DO-01 the W5 flow: upload -> tag -> move -> new version -> restore version -> bin -> restore', () => {
  it('runs end to end against the invented server, with an event id on each write that needs one', async () => {
    const { user, calls, drive } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}`);
    await screen.findByRole('button', { name: /Attestation fiscale 2026/ });
    // upload: raw bytes with kind=drive, then create with a client event id; the new card is selected
    await user.upload(screen.getByLabelText('Ajouter un fichier'), pdf('Registre de commerce.pdf'));
    await waitFor(() => expect(calls('drive_documents.create')).toHaveLength(1));
    const q = new URLSearchParams((calls('POST /v1/files')[0]!.input as { query: string }).query);
    expect(q.get('kind')).toBe('drive');
    const create = calls('drive_documents.create')[0]!.input as { clientEventId: string; fileId: string; folderId: string; name: string };
    expect(create).toMatchObject({ fileId: q.get('id'), folderId: FOLDERS.societe, name: 'Registre de commerce.pdf' });
    expect(create.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    const name = await screen.findByLabelText('Nom du document');
    expect(name).toHaveValue('Registre de commerce.pdf');
    await waitFor(() => expect(screen.getByTestId('drive-usage')).toHaveTextContent(`${formatBytes(drive.usage.bytesUsed)} sur 1 Go`));

    // tag
    await user.selectOptions(within(inspector()).getByRole('combobox', { name: 'Ajouter des étiquettes…' }), TAGS.validated);
    await waitFor(() => expect(within(inspector()).getByText('Validé')).toBeInTheDocument());
    // move (to Achats): the card leaves Société, the inspector says Achats
    await user.selectOptions(within(inspector()).getByRole('combobox', { name: 'Espace de travail' }), FOLDERS.achats);
    await waitFor(() => expect(calls('drive_documents.move')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Registre de commerce/ })).toBeNull());
    // new version
    await user.upload(within(inspector()).getByLabelText('Nouvelle version'), pdf('Registre de commerce v2.pdf', 2400));
    await waitFor(() => expect(calls('drive_documents.new_version')).toHaveLength(1));
    expect((calls('drive_documents.new_version')[0]!.input as { clientEventId: string }).clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(within(inspector()).getByRole('button', { name: 'Restaurer la v1' })).toBeInTheDocument());
    // restore version 1 = version 3
    await user.click(within(inspector()).getByRole('button', { name: 'Restaurer la v1' }));
    await waitFor(() => expect(calls('drive_versions.restore')).toHaveLength(1));
    expect(calls('drive_versions.restore')[0]!.input).toMatchObject({ versionNo: 1 });
    await waitFor(() => expect(within(inspector()).getByText('v3')).toBeInTheDocument());
    expect(within(inspector()).getByText('(copie de la v1)')).toBeInTheDocument();
    // the owner sees the log
    expect(within(inspector()).getByRole('region', { name: 'Journal' })).toHaveTextContent('Version restaurée');
    // bin, asked first
    await user.click(within(inspector()).getByRole('button', { name: 'Corbeille' }));
    const dialog = await screen.findByRole('dialog', { name: 'Déplacer vers la corbeille' });
    expect(dialog).toHaveTextContent('ne libère pas d');
    await user.click(within(dialog).getByRole('button', { name: 'Déplacer vers la corbeille' }));
    await waitFor(() => expect(calls('drive_documents.trash')).toHaveLength(1));
    // Corbeille lists it; Restaurer brings it back
    await user.click(within(panel()).getByRole('button', { name: /^Corbeille/ }));
    await user.click(await screen.findByRole('button', { name: /Registre de commerce/ }));
    await user.click(await screen.findByRole('button', { name: 'Restaurer' }));
    await waitFor(() => expect(calls('drive_documents.restore')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Registre de commerce/ })).toBeNull());
    expect([...drive.docs.values()].find((d) => d.doc.name === 'Registre de commerce.pdf')?.doc.trashedAt).toBeNull();
  });

  it('chooses the identity type before uploading in the dedicated RH folder', async () => {
    const { user, calls } = renderAt(`/a/documents/documents?ws=${IDENTITY_FOLDER_ID}`, { drive: { withIdentityFolder: true } });
    const type = await screen.findByRole('combobox', { name: 'Type de pièce d’identité' });
    const fileInput = screen.getByLabelText('Ajouter un fichier');
    expect(fileInput).toBeDisabled();
    expect(calls('POST /v1/files')).toHaveLength(0);
    await user.selectOptions(type, 'passeport');
    await user.upload(fileInput, pdf('Pièce fictive.pdf'));
    await waitFor(() => expect(calls(driveDocumentsCreate.name)).toHaveLength(1));
    expect(calls(driveDocumentsCreate.name)[0]!.input).toMatchObject({
      folderId: IDENTITY_FOLDER_ID, docType: 'passeport', name: 'Pièce fictive.pdf',
    });
  });

  it('opts into a typed-first identity upload in an ordinary Drive folder without changing ordinary uploads', async () => {
    const { user, calls } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}`);
    const ordinary = await screen.findByLabelText('Ajouter un fichier');
    expect(ordinary).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Options d’ajout de fichier' }));
    await user.click(screen.getByRole('menuitem', { name: 'Ajouter une pièce d’identité' }));
    const dialog = screen.getByRole('dialog', { name: 'Ajouter une pièce d’identité' });
    const submit = within(dialog).getByRole('button', { name: 'Ajouter un fichier' });
    expect(submit).toBeDisabled();
    expect(calls('POST /v1/files')).toHaveLength(0);
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Type de pièce d’identité' }), 'cin');
    expect(submit).toBeEnabled();
    await user.upload(within(dialog).getByLabelText('Ajouter une pièce d’identité'), pdf('Pièce fictive.pdf'));
    await waitFor(() => expect(calls(driveDocumentsCreate.name)).toHaveLength(1));
    expect(calls(driveDocumentsCreate.name)[0]!.input).toMatchObject({ folderId: FOLDERS.societe, docType: 'cin' });

    await user.upload(ordinary, pdf('Note ordinaire.pdf'));
    await waitFor(() => expect(calls(driveDocumentsCreate.name)).toHaveLength(2));
    expect(calls(driveDocumentsCreate.name)[1]!.input).toMatchObject({ folderId: FOLDERS.societe, docType: null });
  });

  it('over 25 MB: said in plain words, nothing is sent', async () => {
    const { user, calls } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}`);
    await screen.findByRole('button', { name: /Attestation fiscale 2026/ });
    const big = pdf('Plans.pdf', 10);
    Object.defineProperty(big, 'size', { value: 25 * 1024 * 1024 + 1 });
    await user.upload(screen.getByLabelText('Ajouter un fichier'), big);
    expect(await screen.findByText(/dépasse 25 Mo/)).toBeInTheDocument();
    expect(calls('POST /v1/files')).toHaveLength(0);
    expect(calls('drive_documents.create')).toHaveLength(0);
  });

  it('a network failure keeps the file id and the event id: "Réessayer" sends the same ones', async () => {
    const { user, calls } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}`, { first: [{ op: driveDocumentsCreate, answer: () => ({ status: 503, body: { code: 'internal' } }) }] });
    await screen.findByRole('button', { name: /Attestation fiscale 2026/ });
    await user.upload(screen.getByLabelText('Ajouter un fichier'), pdf('Statuts.pdf'));
    await user.click(await screen.findByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(calls('drive_documents.create')).toHaveLength(2));
    const [a, b] = calls('drive_documents.create').map((c) => c.input as { clientEventId: string; fileId: string });
    expect(b!.clientEventId).toBe(a!.clientEventId);
    expect(b!.fileId).toBe(a!.fileId);
    const ids = calls('POST /v1/files').map((c) => new URLSearchParams((c.input as { query: string }).query).get('id'));
    expect(new Set(ids).size).toBe(1);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull());
  });

  it('quota full: its own sentence, no document made', async () => {
    const { user, calls } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}`, { drive: { bytesUsed: 1024 ** 3 } });
    await screen.findByRole('button', { name: /Attestation fiscale 2026/ });
    await user.upload(screen.getByLabelText('Ajouter un fichier'), pdf('Statuts.pdf'));
    expect(await screen.findByText(/stockage de la société est plein/)).toBeInTheDocument();
    expect(calls('drive_documents.create')).toHaveLength(0);
  });

  it('a document linked to an invoice cannot go to the bin: its own sentence', async () => {
    const { user, drive } = renderAt(`/a/documents/documents?ws=${FOLDERS.ventes}`);
    Object.assign(drive.docs.get(DOCS.devisPdf)!.doc, { linkedType: 'invoice' });
    await user.click(await screen.findByRole('button', { name: /Devis signé client Démo/ }));
    await user.click(await waitFor(() => within(inspector()).getByRole('button', { name: 'Corbeille' })));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Déplacer vers la corbeille' }));
    expect(await within(inspector()).findByText(/ne peut pas être mis à la corbeille/)).toBeInTheDocument();
  });

  it('a document the server no longer shows (null) drops the selection', async () => {
    const { router } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}&doc=${DOCS.attestation}`, { first: [fixture(driveDocumentsGet, null)] });
    await waitFor(() => expect(router.state.location.search).not.toContain('doc='));
    expect(await screen.findByText('Aucun document sélectionné')).toBeInTheDocument();
  });

  it('a write refused with 404 (moved away meanwhile) says so and drops the selection', async () => {
    const { user, router } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}&doc=${DOCS.attestation}`, { first: [failure(driveDocumentsLock, 404, 'not_found')] });
    await user.click(await screen.findByRole('button', { name: 'Verrouiller' }));
    await waitFor(() => expect(router.state.location.search).not.toContain('doc='));
    expect(await screen.findByText(/plus accessible/)).toBeInTheDocument();
  });
});

describe('0107 documents of a cancelled record (Ali: kept, shown as cancelled, deleted only by choice)', () => {
  it('helper: the server decides (deletable = cancelled from its draft, never posted)', () => {
    expect(canDeleteForever({ deletable: true })).toBe(true);
    expect(canDeleteForever({ deletable: false })).toBe(false);
  });

  it('the card and the inspector say "Annulé"; an open order shows no badge and no delete', async () => {
    const { user } = renderAt(`/a/documents/documents?ws=${FOLDERS.ventes}`, { drive: { withCancelled: true } });
    const card = await screen.findByRole('button', { name: /Bon de commande annulé/ });
    expect(within(card).getByText('Annulé')).toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: /Bon de commande en cours/ })).queryByText('Annulé')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Bon de commande en cours/ }));
    await waitFor(() => expect(inspector()).toHaveAttribute('data-doc', CANCELLED_DOCS.openOrder));
    expect(within(inspector()).queryByRole('button', { name: 'Supprimer définitivement' })).toBeNull();
    await user.click(card);
    await waitFor(() => expect(inspector()).toHaveAttribute('data-doc', CANCELLED_DOCS.cancelledOrder));
    expect(within(inspector()).getByText('Annulé')).toBeInTheDocument();
    // A record posted / confirmed then cancelled (here an order, born confirmed): kept, no delete.
    expect(within(inspector()).queryByRole('button', { name: 'Supprimer définitivement' })).toBeNull();
  });

  it('Supprimer définitivement: the warning, then the PIN, then gone (confirmPermanent and the same event id sent)', async () => {
    const { user, calls } = renderAt(`/a/documents/documents?ws=${FOLDERS.ventes}&doc=${CANCELLED_DOCS.cancelledDraft}`, {
      drive: { withCancelled: true },
      first: [failure(driveDocumentsDeletePermanently, 401, 'pin_required')],
    });
    await user.click(await waitFor(() => within(inspector()).getByRole('button', { name: 'Supprimer définitivement' })));
    const dialog = await screen.findByRole('dialog', { name: 'Supprimer définitivement' });
    expect(within(dialog).getByText('Le document sera supprimé définitivement : impossible de le récupérer.')).toBeInTheDocument();
    expect(calls(driveDocumentsDeletePermanently.name)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer définitivement' }));
    await user.type(await screen.findByLabelText(/^Code PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    await screen.findByText('Document supprimé définitivement');
    await waitFor(() => expect(screen.queryByRole('button', { name: /Facture brouillon annulée/ })).toBeNull());
    const sent = calls(driveDocumentsDeletePermanently.name).map((c) => c.input as OpInput<typeof driveDocumentsDeletePermanently>);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ id: CANCELLED_DOCS.cancelledDraft, confirmPermanent: true });
    expect(sent[1]).toEqual(sent[0]);
  });

  it('a retry after a network failure sends the same event; not_found on that retry counts as done', async () => {
    const { user, calls } = renderAt(`/a/documents/documents?ws=${FOLDERS.ventes}&doc=${CANCELLED_DOCS.cancelledDraft}`, {
      drive: { withCancelled: true },
      first: [failure(driveDocumentsDeletePermanently, 503, 'internal'), failure(driveDocumentsDeletePermanently, 404, 'not_found')],
    });
    await user.click(await waitFor(() => within(inspector()).getByRole('button', { name: 'Supprimer définitivement' })));
    const dialog = await screen.findByRole('dialog', { name: 'Supprimer définitivement' });
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer définitivement' }));
    await waitFor(() => expect(calls(driveDocumentsDeletePermanently.name)).toHaveLength(1));
    // Outcome unknown (503): ask again; the same event id goes.
    await user.click(await waitFor(() => within(inspector()).getByRole('button', { name: 'Supprimer définitivement' })));
    await user.click(within(await screen.findByRole('dialog', { name: 'Supprimer définitivement' })).getByRole('button', { name: 'Supprimer définitivement' }));
    await screen.findByText('Document supprimé définitivement');
    const sent = calls(driveDocumentsDeletePermanently.name).map((c) => c.input as OpInput<typeof driveDocumentsDeletePermanently>);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.clientEventId).toBe(sent[0]!.clientEventId);
  });

  it('without drive.manage (ventes): the badge, no delete button', async () => {
    renderAt(`/a/documents/documents?ws=${FOLDERS.ventes}&doc=${CANCELLED_DOCS.cancelledOrder}`, {
      permissions: VENTES,
      drive: { permissions: VENTES, isOwner: false, roleId: ROLES.ventes, withCancelled: true },
    });
    await waitFor(() => expect(within(inspector()).getByText('Annulé')).toBeInTheDocument());
    expect(within(inspector()).queryByRole('button', { name: 'Supprimer définitivement' })).toBeNull();
  });
});

describe('M-DO-31 Pièces de la société', () => {
  it('lists the papers with their validity colour from the server', async () => {
    renderAt('/a/documents/pieces');
    const expired = await screen.findByRole('row', { name: /Attestation CNSS 2025/ });
    expect(within(expired).getByText('Expiré').closest('.o-badge')).toHaveAttribute('data-tone', 'danger');
    const soon = screen.getByRole('row', { name: /Attestation fiscale 2026/ });
    expect(within(soon).getByText('Expire bientôt').closest('.o-badge')).toHaveAttribute('data-tone', 'warning');
  });

  it('names the document type in words, never its code (audit 2026-12-01)', async () => {
    renderAt('/a/documents/pieces');
    const cnss = await screen.findByRole('row', { name: /Attestation CNSS 2025/ });
    expect(within(cnss).getByText('Attestation CNSS', { exact: true })).toBeInTheDocument();
    expect(within(cnss).queryByText('attestation_cnss')).toBeNull();
    const fiscal = screen.getByRole('row', { name: /Attestation fiscale 2026/ });
    expect(within(fiscal).getByText('Attestation fiscale', { exact: true })).toBeInTheDocument();
    expect(within(fiscal).queryByText('attestation_fiscale')).toBeNull();
  });
});

describe('DO-10 / DO-11 Espaces de travail', () => {
  const rec = (o: Partial<Espace> = {}): Espace => ({ id: FOLDERS.direction, parentId: null, name: 'Direction', position: 60, systemKey: null, description: '', archived: false, level: 'write', documentCount: 1, access: [{ roleId: ROLES.admin, level: 'write', roleName: 'Administrateur' }], rulesFromFolderId: FOLDERS.direction, categories: [{ id: 'c1', name: 'Statut', folderId: FOLDERS.direction, position: 1, tags: [] }], ...o });

  it('a seeded folder reads in Arabic in its field, and saving it as read renames nothing', async () => {
    await i18n.changeLanguage('ar');
    const seeded = rec({ systemKey: 'rh' });
    const d = espaceDraft(seeded);
    expect(d.name).not.toBe(seeded.name);
    expect(espaceWrites(d, seeded).save).toBe(false);
    expect(savedName(d, seeded)).toBe(seeded.name);
    await i18n.changeLanguage('fr');
  });
  it('writes of one save: rules only when changed, a moved system folder never, a removed category refused', () => {
    const d = espaceDraft(rec());
    expect(espaceWrites(d, rec())).toEqual({ removed: false, save: false, move: false, rules: null, cats: [] });
    expect(espaceWrites({ ...d, read: [ROLES.ventes] }, rec()).rules).toEqual([
      { roleId: ROLES.admin, level: 'write' },
      { roleId: ROLES.ventes, level: 'read' },
    ]);
    expect(espaceWrites({ ...d, parentId: FOLDERS.projets }, rec({ systemKey: 'rh' })).move).toBe(false);
    expect(espaceWrites({ ...d, parentId: FOLDERS.projets }, rec()).move).toBe(true);
    expect(espaceWrites({ ...d, cats: [] }, rec()).removed).toBe(true);
    expect(espaceWrites({ ...d, cats: [...d.cats, { key: 'n', id: null, name: 'Archives', tags: '' }] }, rec()).cats).toEqual([{ id: null, name: 'Archives' }]);
  });

  it('the list shows full paths; the form shows the rules and saves new ones with set_access', async () => {
    const { user, calls } = renderAt('/a/documents/espaces');
    expect(await screen.findByRole('row', { name: /Projets \/ Chantier Démo/ })).toBeInTheDocument();
    await user.click(screen.getByRole('row', { name: /Direction/ }));
    await user.click(await screen.findByRole('tab', { name: "Droits d'accès" }));
    expect(await screen.findByRole('button', { name: 'Retirer Administrateur' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: new RegExp(ROLES.admin) })).toBeNull();
    // the second "Ajouter" box is Groupes de lecture (right column)
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Ajouter' })[1]!, ROLES.ventes);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('drive_folders.set_access')).toHaveLength(1));
    expect(calls('drive_folders.set_access')[0]!.input).toEqual({ folderId: FOLDERS.direction, rules: [{ roleId: ROLES.admin, level: 'write' }, { roleId: ROLES.ventes, level: 'read' }] });
  });

  it('#115: drive.manage without users.manage populates Droits d\'accès via drive_folders.roles without calling roles.assignable', async () => {
    const driveMgrOnly = ['drive.view', 'drive.manage'];
    const { user, calls } = renderAt('/a/documents/espaces', {
      permissions: driveMgrOnly,
      drive: { permissions: driveMgrOnly, isOwner: false, roleId: ROLES.admin },
    });
    await user.click(await screen.findByRole('row', { name: /Direction/ }));
    await user.click(await screen.findByRole('tab', { name: "Droits d'accès" }));
    const readSelect = screen.getAllByRole('combobox', { name: 'Ajouter' })[1]!;
    expect(await within(readSelect).findByRole('option', { name: 'Ventes' })).toBeInTheDocument();
    expect(within(readSelect).getByRole('option', { name: 'Vérificateur' })).toBeInTheDocument();
    expect(within(readSelect).queryByRole('option', { name: 'Propriétaire' })).toBeNull();
    expect(calls('roles.assignable')).toHaveLength(0);
    expect(calls('drive_folders.roles').length).toBeGreaterThan(0);
    await user.selectOptions(readSelect, ROLES.ventes);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('drive_folders.set_access')).toHaveLength(1));
    expect(calls('drive_folders.set_access')[0]!.input).toEqual({ folderId: FOLDERS.direction, rules: [{ roleId: ROLES.admin, level: 'write' }, { roleId: ROLES.ventes, level: 'read' }] });
  });
});

describe('M-DO-31 the paper type (S2-1)', () => {
  it('a select of the vault types in French, plus "Autre…" whose free text is saved as a code, accents folded', async () => {
    const { user, calls } = renderAt(`/a/documents/documents?ws=${FOLDERS.societe}`);
    await user.click(await screen.findByRole('button', { name: /Attestation fiscale 2026/ }));
    const type = await within(inspector()).findByLabelText('Type de pièce');
    expect(type).toHaveValue('attestation_fiscale');
    expect(within(type).getByRole('option', { name: 'Registre de commerce' })).toHaveValue('registre_commerce');
    await user.selectOptions(type, 'Autre…');
    await user.type(within(inspector()).getByLabelText('Autre type de pièce'), 'Références');
    expect(within(inspector()).getByText('Code enregistré : references')).toBeInTheDocument();
    await user.click(within(inspector()).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('drive_documents.set_details')).toHaveLength(1));
    expect(calls('drive_documents.set_details')[0]!.input).toMatchObject({ docType: 'references' });
    expect(document.body.textContent ?? '').not.toMatch(/documents:/);
  });
});
