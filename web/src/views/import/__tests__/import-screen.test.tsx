// The import screen in the app (shell, router, session, step-up dialog) over the invented import server
// (fixtures.ts): the gear, suggestions, the required-field block, the test with "erreurs seulement", the
// import with the PIN asked mid-way, resume after a reload, the same job id on an upload retry and on a re-pick.
import { IMPORT_TARGET_METAS, mePermissions, vatRates } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient, opKey } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { companyServer, planFixtures } from '../../../apps/fixtures';
import { customersServer } from '../../../apps/ventes/clients.fixtures';
import { lotId, marchesServer, OWNER_CODES, tenderId } from '../../../apps/marches/fixtures';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { KanbanView } from '../../kanban/KanbanView';
import { ListView } from '../../list/ListView';
import { CUSTOMERS_META, DEMO_JOB, importServer, type ImportServerOptions } from '../fixtures';

// the customers target's meta as the contract will hold it (T1): the gear is drawn from IMPORT_TARGET_METAS
vi.mock('@erp/contract', async (importOriginal) => {
  const real = await importOriginal<typeof import('@erp/contract')>();
  const { CUSTOMERS_META: meta } = await import('../fixtures');
  return { ...real, IMPORT_TARGET_METAS: { ...real.IMPORT_TARGET_METAS, customers: meta } };
});

const VIEWS: ViewRenderers = { list: (p) => <ListView {...p} />, kanban: (p) => <KanbanView {...p} /> };
const IMPORTER = ['partners.view', 'partners.edit', 'data.import'];

function renderAt(path: string | string[], opts: ImportServerOptions & { queryClient?: ReturnType<typeof createQueryClient>; permissions?: string[]; first?: FixtureEntry[]; extra?: FixtureEntry[] } = {}) {
  const server = importServer(opts);
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? IMPORTER), ...server.entries, ...(opts.extra ?? []), ...customersServer().entries, ...companyServer(), ...planFixtures()],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
      'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
      ...server.routes,
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: Array.isArray(path) ? path : [path], initialIndex: Array.isArray(path) ? path.length - 1 : 0 });
  render(
    <SessionGate transport={transport} queryClient={opts.queryClient ?? createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name);
  return { router, server, calls, transport, user: userEvent.setup() };
}

const xlsx = () => new File([new Uint8Array(2048)], 'clients.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
const IMPORT_AT = `/a/contacts/contacts?import=${DEMO_JOB}`;

async function uploadFile(user: ReturnType<typeof userEvent.setup>) {
  await user.upload(await screen.findByLabelText('Choisir un fichier'), xlsx());
  await screen.findByRole('columnheader', { name: 'Champ Mosaid' });
}

beforeEach(() => localStorage.clear());

describe('the gear of an importable list', () => {
  it('data.import + partners.edit: Importer and Imports récents; Importer opens the screen with a new job id', async () => {
    const { user, router, calls } = renderAt('/a/contacts/contacts?view=list');
    await user.click(await screen.findByRole('button', { name: 'Importer et imports récents' }));
    expect(screen.getByRole('menuitem', { name: 'Imports récents' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Importer des enregistrements' }));
    await waitFor(() => expect(router.state.location.search).toMatch(/^\?view=list&import=[0-9a-f-]{36}$/), { timeout: 8000 });
    expect(await screen.findByRole('heading', { name: 'Importer : Clients' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Télécharger le modèle' })).toBeInTheDocument();
    expect(calls('imports.get')).toHaveLength(0);
    expect(screen.getByText(/5 Mo et 5 000 lignes maximum/)).toBeInTheDocument();
    // the breadcrumb goes back to the list with its view
    await user.click(within(document.querySelector('.o-breadcrumbs') as HTMLElement).getAllByRole('link')[0]!);
    await waitFor(() => expect(router.state.location.search).toBe('?view=list'));
  });

  it('without data.import (or without the target right): no gear', async () => {
    renderAt('/a/contacts/contacts?view=list', { permissions: ['partners.view', 'partners.edit'] });
    await screen.findAllByRole('row');
    expect(screen.queryByRole('button', { name: 'Importer et imports récents' })).toBeNull();
  });
});

describe('Fichier -> Colonnes', () => {
  it('suggested columns pre-filled, first values shown, a required field without column blocks the test', async () => {
    const { user, server, calls } = renderAt(IMPORT_AT);
    await uploadFile(user);
    expect(server.calls.uploads[0]).toContain(`id=${DEMO_JOB}`);
    expect(server.calls.uploads[0]).toContain('target=customers');
    const nameSelect = screen.getByRole('combobox', { name: 'Champ pour la colonne Raison sociale' });
    expect(nameSelect).toHaveValue('name');
    expect(screen.getByRole('combobox', { name: 'Champ pour la colonne ICE' })).toHaveValue('ice');
    expect(screen.getByRole('combobox', { name: 'Champ pour la colonne Remarque' })).toHaveValue('');
    expect(screen.getByText('Client 1 · Client 2 · Client 3 · Client 4 · Client 5')).toBeInTheDocument();
    const test = screen.getByRole('button', { name: 'Tester' });
    expect(test).toBeEnabled();

    await user.selectOptions(nameSelect, '');
    expect(screen.getByRole('alert')).toHaveTextContent('Colonnes obligatoires sans correspondance : Nom');
    expect(test).toBeDisabled();
    // Nom on another column takes it there
    await user.selectOptions(screen.getByRole('combobox', { name: 'Champ pour la colonne Remarque' }), 'name');
    expect(test).toBeEnabled();
    await user.click(test);
    await waitFor(() => expect(calls('imports.set_mapping')).toHaveLength(1));
    expect(calls('imports.set_mapping')[0]!.input).toEqual({ jobId: DEMO_JOB, mapping: { name: 3, ice: 1, city: 2 }, options: {} });
  });

  it('upload retry after a lost answer: the same job id', async () => {
    const { user, server } = renderAt(IMPORT_AT, { uploadFirst: [{ status: 503, body: { code: 'internal' } }] });
    await user.upload(await screen.findByLabelText('Choisir un fichier'), xlsx());
    expect(await screen.findByText(/Pas de réponse du serveur/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Renvoyer « clients.xlsx »' }));
    await screen.findByRole('columnheader', { name: 'Champ Mosaid' });
    expect(server.calls.uploads).toHaveLength(2);
    expect(server.calls.uploads[1]).toBe(server.calls.uploads[0]);
  });

  it('a refused file says why in French (macros)', async () => {
    const { user } = renderAt(IMPORT_AT, { uploadFirst: [{ status: 400, body: { code: 'unsafe_file' } }] });
    await user.upload(await screen.findByLabelText('Choisir un fichier'), xlsx());
    expect(await screen.findByRole('alert')).toHaveTextContent('Fichier refusé par sécurité');
  });
});

describe('Arabic screen (BUG-006)', () => {
  it('the title and the column help are Arabic: no French target name, no French help', async () => {
    const meta = {
      ...CUSTOMERS_META,
      labelAr: 'الزبناء',
      fields: CUSTOMERS_META.fields.map((f) => (f.key === 'name' ? { ...f, help: '120 caractères au plus.', helpAr: 'ما لا يزيد عن 120 حرفاً.' } : f)),
    };
    i18n.addResourceBundle('ar', 'views', (await import('../../../i18n/ar/views.json')).default, true, true);
    await i18n.changeLanguage('ar');
    try {
      const { user } = renderAt(IMPORT_AT, { meta });
      await user.upload(await screen.findByLabelText(/.+/, { selector: 'input[type="file"]' }), xlsx());
      expect(await screen.findByText('ما لا يزيد عن 120 حرفاً.')).toBeInTheDocument();
      const title = document.querySelector('.o-import__title')!;
      expect(title.textContent).toContain('استيراد: الزبناء');
      expect(title.textContent).not.toContain('Clients');
      expect(screen.queryByText('120 caractères au plus.')).toBeNull();
    } finally {
      await i18n.changeLanguage('fr');
    }
  });
});

describe('Test -> Import', () => {
  it('test in chunks, counts, "erreurs seulement", then the import with the PIN asked mid-way', async () => {
    const { user, server, calls } = renderAt(IMPORT_AT, { errorLines: [5, 120], pinAt: [100] });
    await uploadFile(user);
    const test = screen.getByRole('button', { name: 'Tester' });
    // buttons lock on the first click: a double click sends one mapping
    await user.dblClick(test);
    const importBtn = await screen.findByRole('button', { name: 'Importer les 298 lignes valides' });
    expect(calls('imports.set_mapping')).toHaveLength(1);
    expect(server.calls.check).toEqual([0, 100, 200]);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '300 / 300');
    const counts = screen.getByText('Refusées').closest('div')!;
    expect(within(counts).getByText('2')).toBeInTheDocument();

    // the lines, then errors only (the server filters)
    // every warning of a line is shown, not only the first
    expect(await screen.findByText('Téléphone : le 0 du début a été remis (0612345678)')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Erreurs seulement' }));
    await waitFor(() => expect(calls('imports.rows').at(-1)!.input).toMatchObject({ jobId: DEMO_JOB, onlyErrors: true, offset: 0 }));
    await waitFor(() => expect(screen.getAllByText('ICE invalide (15 chiffres)')).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Télécharger les lignes refusées' })).toBeInTheDocument();

    // the import: the PIN is asked when the server says the 5 minutes passed (at line 100), then it goes on
    await user.click(importBtn);
    await user.type(await screen.findByLabelText(/^Code PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('Import terminé : 298 lignes enregistrées.')).toBeInTheDocument();
    expect(server.calls.run).toEqual([0, 100, 100, 200]);
    expect(calls('POST /v1/auth/step-up')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Retour à la liste' })).toHaveAttribute('href', '/a/contacts/contacts');
  });

  it('PIN dialog closed mid-import: paused, "Reprendre l\'import" continues from the same line', async () => {
    const { user, server } = renderAt(IMPORT_AT, { errorLines: [], pinAt: [100] });
    await uploadFile(user);
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    await user.click(await screen.findByRole('button', { name: 'Importer les 300 lignes valides' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(await screen.findByText(/le code PIN n'a pas été confirmé/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '100 / 300');
    await user.click(screen.getByRole('button', { name: "Reprendre l'import" }));
    expect(await screen.findByText('Import terminé : 300 lignes enregistrées.')).toBeInTheDocument();
    expect(server.calls.run).toEqual([0, 100, 100, 200]);
  });

  it('all or nothing (opening invoices): a refused line blocks the import button', async () => {
    const meta = { ...CUSTOMERS_META, key: 'customers', partial: false };
    const { user } = renderAt(IMPORT_AT, { meta, errorLines: [7] });
    await uploadFile(user);
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    expect(await screen.findByRole('button', { name: 'Importer les 300 lignes' })).toBeDisabled();
    expect(screen.getByText(/rien n'est importé tant qu'une ligne est refusée/)).toBeInTheDocument();
  });
});

describe('resume after a reload', () => {
  it('a test half done goes on by itself from the server cursor', async () => {
    const { server } = renderAt(IMPORT_AT, { start: { status: 'checking', nextRow: 100 } });
    expect(await screen.findByRole('button', { name: 'Importer les 299 lignes valides' })).toBeInTheDocument();
    expect(server.calls.check).toEqual([100, 200]);
  });

  it('an import half done waits for "Reprendre l\'import", then goes on from where it stopped', async () => {
    const { user, server } = renderAt(IMPORT_AT, { start: { status: 'importing', nextRow: 200 }, errorLines: [] });
    const resume = await screen.findByRole('button', { name: "Reprendre l'import" });
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '200 / 300');
    expect(server.calls.run).toEqual([]);
    await user.click(resume);
    expect(await screen.findByText('Import terminé : 300 lignes enregistrées.')).toBeInTheDocument();
    expect(server.calls.run).toEqual([200]);
  });

  it('"Imports récents" lists the job with "Reprendre"', async () => {
    const { user, router } = renderAt('/a/contacts/contacts?import=recent', { start: { status: 'checked', nextRow: 300 } });
    const row = (await screen.findByText('clients.xlsx')).closest('tr')!;
    expect(within(row).getByText('19/11/2026 14:05')).toBeInTheDocument();
    expect(within(row).getByText('Testé')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Reprendre' }));
    await waitFor(() => expect(router.state.location.search).toBe(`?import=${DEMO_JOB}`));
    expect(await screen.findByRole('button', { name: 'Importer les 299 lignes valides' })).toBeInTheDocument();
  });
});

describe('QA (stop 3) fixes', () => {
  it('no_session in the middle of the test: the session-expired screen, not a generic error', async () => {
    const { user } = renderAt(IMPORT_AT, { checkFirst: [{ status: 401, body: { code: 'no_session' } }] });
    await uploadFile(user);
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    expect(await screen.findByText('Session expirée')).toBeInTheDocument();
  });

  it('the first import chunk refused (forbidden_role): back on Test with the reason, Importer offered again', async () => {
    const { user, server } = renderAt(IMPORT_AT, { errorLines: [], runFirst: [{ status: 403, body: { code: 'forbidden_role' } }] });
    await uploadFile(user);
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    await user.click(await screen.findByRole('button', { name: 'Importer les 300 lignes valides' }));
    expect(await screen.findByText("Vous n'avez pas le droit d'importer ici.")).toBeInTheDocument();
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('Test');
    expect(screen.queryByRole('button', { name: "Reprendre l'import" })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Importer les 300 lignes valides' }));
    expect(await screen.findByText('Import terminé : 300 lignes enregistrées.')).toBeInTheDocument();
    expect(server.calls.run).toEqual([0, 0, 100, 200]);
  });

  it('the file input sits inside its label (the label carries the focus ring)', async () => {
    renderAt(IMPORT_AT);
    const input = await screen.findByLabelText('Choisir un fichier');
    expect(input.closest('label')).toHaveClass('o-import__pick');
  });

  it('"Nouvel import" on a closed job replaces it in the history: Back goes to the list', async () => {
    const { user, router } = renderAt(['/a/contacts/contacts?view=list', `/a/contacts/contacts?view=list&import=${DEMO_JOB}`], { start: { status: 'cancelled', nextRow: 0 } });
    await user.click(await screen.findByRole('button', { name: 'Nouvel import' }));
    await waitFor(() => expect(router.state.location.search).toMatch(/^\?view=list&import=[0-9a-f-]{36}$/));
    expect(router.state.location.search).not.toContain(DEMO_JOB);
    await router.navigate(-1);
    await waitFor(() => expect(router.state.location.search).toBe('?view=list'));
  });

  it('opening invoices: a typed total of 0 keeps Tester locked with a French hint', async () => {
    const meta = IMPORT_TARGET_METAS.customer_open_items!;
    const { user } = renderAt(`/a/comptabilite/factures?import=${DEMO_JOB}`, { meta, permissions: ['sales.view', 'sales.post', 'payments.view', 'data.import'] });
    await uploadFile(user);
    await user.type(screen.getByLabelText('Date de reprise *'), '31/12/2025');
    const total = screen.getByLabelText('Total attendu (DH), à taper *');
    await user.type(total, '0');
    expect(screen.getByText(/Montant illisible ou nul/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tester' })).toBeDisabled();
    await user.clear(total);
    await user.type(total, '12 500,00');
    expect(screen.queryByText(/Montant illisible ou nul/)).toBeNull();
  });

  it('a tender import offers the lots of that tender and sends the chosen one', async () => {
    const meta = IMPORT_TARGET_METAS.tender_lines!;
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}?import=${DEMO_JOB}&target=tender_lines`, {
      meta,
      permissions: [...OWNER_CODES, 'data.import'],
      extra: marchesServer().entries,
    });
    await uploadFile(user);
    const lot = screen.getByRole('combobox', { name: 'Lot' });
    await waitFor(() => expect(within(lot).getByRole('option', { name: 'Lot 1 — Lot unique — aménagement' })).toBeInTheDocument());
    await user.selectOptions(lot, lotId(1));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Champ pour la colonne Raison sociale' }), meta.fields.find((f) => f.required)!.key);
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    await waitFor(() => expect(calls('imports.set_mapping')).toHaveLength(1));
    expect((calls('imports.set_mapping')[0]!.input as { options: unknown }).options).toEqual({ tenderId: tenderId(3), lotId: lotId(1) });
  });

  it('a price list import is not opened on a tender address', async () => {
    renderAt(`/a/marches/appels-offres/${tenderId(3)}?import=${DEMO_JOB}&target=price_rules`, { permissions: [...OWNER_CODES, 'data.import'], extra: marchesServer().entries });
    await waitFor(() => expect(document.querySelector('.o-import-view')).toBeNull());
    await new Promise((r) => setTimeout(r, 300));
    expect(document.querySelector('.o-import-view')).toBeNull();
  });
});

describe('fix round A (QA 2026-11-20)', () => {
  it('BUG-2 / BUG-1: the sheet read is a choice; choosing another re-reads the same file on the SAME job (0219: no new upload of the day)', async () => {
    const sheets = [
      { name: 'Archive 2019', hidden: true, empty: false },
      { name: 'Feuil1', hidden: false, empty: false },
    ];
    const { user, server, calls, router } = renderAt(IMPORT_AT, { sheets, hiddenColumns: ['Notes internes'] });
    await uploadFile(user);
    const sheet = screen.getByRole('combobox', { name: 'Feuille' });
    expect(sheet).toHaveValue('Feuil1');
    expect(within(sheet).getByRole('option', { name: 'Archive 2019 (masquée)' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Ligne des titres' })).toHaveValue('1');
    expect(screen.getByText(/colonne masquée « Notes internes » ignorée/)).toBeInTheDocument();
    await user.selectOptions(sheet, 'Archive 2019');
    await waitFor(() => expect(server.calls.uploads).toHaveLength(2));
    expect(server.calls.uploads[1]).toContain('sheet=Archive%202019');
    expect(server.calls.uploads[1]).toContain(`id=${DEMO_JOB}`);
    expect(server.calls.uploads[1]).toContain('repick=1');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Feuille' })).toHaveValue('Archive 2019'));
    // another header line: the same job again, the sheet kept
    await user.selectOptions(screen.getByRole('combobox', { name: 'Ligne des titres' }), '2');
    await waitFor(() => expect(server.calls.uploads).toHaveLength(3));
    expect(server.calls.uploads[2]).toContain(`id=${DEMO_JOB}`);
    expect(server.calls.uploads[2]).toContain('repick=1');
    expect(server.calls.uploads[2]).toContain('sheet=Archive%202019');
    expect(server.calls.uploads[2]).toContain('headerRow=2');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Ligne des titres' })).toHaveValue('2'));
    // nothing cancelled, the address stays on the job
    expect(calls('imports.cancel')).toHaveLength(0);
    expect(router.state.location.search).toContain(DEMO_JOB);
  });

  it('0219: after a reload the chosen sheet and header line come back from the job (the file is gone: no choice offered)', async () => {
    // a job id this tab never uploaded (as after a reload: the file is not in memory any more)
    const reloaded = '7c1d2e3f-4a5b-4c6d-8e7f-901234567890';
    renderAt(`/a/contacts/contacts?import=${reloaded}`, { jobId: reloaded, start: { status: 'uploaded', nextRow: 0, sheetName: 'Archive 2019', headerRow: 3 } });
    expect(await screen.findByText('Feuille lue : Archive 2019')).toBeInTheDocument();
    expect(screen.getByText('Titres lus à la ligne 3 du fichier')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Feuille' })).toBeNull();
  });

  it('BUG-10 / BUG-7 / BUG-8: empty, footer and existing lines are not counted as imported; the empty line is not shown; "Test terminé" at 100 %', async () => {
    const { user } = renderAt(IMPORT_AT, {
      rows: 20,
      errorLines: [5],
      checkCodes: { 4: ['ok', 'blank_line'], 6: ['warning', 'exists'], 7: ['warning', 'footer_skipped'] },
    });
    await uploadFile(user);
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    // 20 lines - 1 refused - 1 empty - 1 footer - 1 already in Mosaid
    expect(await screen.findByRole('button', { name: 'Importer les 16 lignes valides' })).toBeEnabled();
    expect(screen.getByText("Test terminé (rien n'est enregistré)")).toBeInTheDocument();
    expect(screen.queryByText(/Test en cours/)).toBeNull();
    // "Prêtes" leaves the empty line out (17 ok - 1)
    const ready = document.querySelector('.o-import__count[data-kind="ok"] dd');
    expect(ready).toHaveTextContent('16');
    const lines = [...document.querySelectorAll('.o-import__lines tbody tr td:first-child')].map((td) => td.textContent);
    expect(lines).not.toContain('4');
    expect(lines).toContain('6');
  });

  it('BUG-8: a too-long cell is refused with its line and column', async () => {
    const { user } = renderAt(IMPORT_AT, { uploadFirst: [{ status: 400, body: { code: 'cell_too_long', params: { line: 14, column: 'Adresse', max: 2000 } } }] });
    await user.upload(await screen.findByLabelText('Choisir un fichier'), xlsx());
    expect(await screen.findByRole('alert')).toHaveTextContent('Cellule trop longue ligne 14, colonne « Adresse » (2000 caractères au plus).');
  });

  it('BUG-11: "Imports récents" lists every kind of import, with its name', async () => {
    renderAt('/a/contacts/contacts?import=recent', { start: { status: 'checked', nextRow: 300 }, meta: { ...CUSTOMERS_META, key: 'suppliers', labelFr: 'Fournisseurs' } });
    const row = (await screen.findByText('clients.xlsx')).closest('tr')!;
    expect(within(row).getByText('Fournisseurs')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Données' })).toBeInTheDocument();
  });
});

describe('Wave 2 importer controls', () => {
  it.each([2000, 0])('submits the authorized buyer’s active %i bp VAT choice in Achats', async (rate) => {
    const meta = IMPORT_TARGET_METAS.items!;
    const mapping = { code: 0, name: 1, unit: 2 };
    const { user, calls, server } = renderAt(`/a/achats/produits?import=${DEMO_JOB}`, {
      meta, rows: 1, start: { status: 'uploaded', nextRow: 0, headers: ['Code', 'Nom', 'Unité'], mapping },
      permissions: ['purchases.view', 'catalog.edit', 'sale_prices.view', 'data.import'],
      first: [fixture(vatRates, [{ rateBp: 0, label: null, active: true }, { rateBp: 2000, label: null, active: true }])],
    });
    const units = await screen.findByRole('checkbox', { name: 'Créer les unités manquantes' });
    expect(units).toBeChecked();
    await user.click(units);
    expect(units).not.toBeChecked();
    const vat = screen.getByRole('combobox', { name: /TVA par défaut/ });
    await waitFor(() => expect(vat).toHaveValue('2000'));
    if (rate === 0) await user.selectOptions(vat, '0');
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    await waitFor(() => expect(calls('imports.set_mapping').map(c => c.input)).toEqual([
      { jobId: DEMO_JOB, mapping, options: { createMissingUnits: false, defaultVatRateBp: rate } },
    ]));
    await user.click(await screen.findByRole('button', { name: /Importer la ligne/ }));
    await waitFor(() => expect(server.calls.run).toEqual([0]));
  });

  it('omits a saved default VAT when the buyer cannot import prices, even with cached active rates', async () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(opKey(vatRates, {}), [{ rateBp: 2000, label: '20 %', active: true }]);
    const meta = IMPORT_TARGET_METAS.items!;
    const mapping = { code: 0, name: 1, unit: 2 };
    const { user, calls, server } = renderAt(`/a/achats/produits?import=${DEMO_JOB}`, {
      queryClient, permissions: ['purchases.view', 'catalog.edit', 'data.import'],
      meta: { ...meta, fields: meta.fields.filter(f => !f.needs?.length) },
      rows: 1, start: { status: 'uploaded', nextRow: 0, headers: ['Code', 'Nom', 'Unité'], mapping,
        options: { createMissingUnits: true, defaultVatRateBp: 2000 } },
    });
    const test = await screen.findByRole('button', { name: 'Tester' });
    expect(screen.queryByRole('combobox', { name: /TVA par défaut/ })).toBeNull();
    await user.click(test);
    await waitFor(() => expect(calls('imports.set_mapping').map(c => c.input)).toEqual([
      { jobId: DEMO_JOB, mapping, options: { createMissingUnits: true } },
    ]));
    expect(queryClient.getQueryData(opKey(vatRates, {}))).toEqual([{ rateBp: 2000, label: '20 %', active: true }]);
    expect(calls('vat.rates')).toHaveLength(0);
    await user.click(await screen.findByRole('button', { name: /Importer la ligne/ }));
    await waitFor(() => expect(server.calls.run).toEqual([0]));
  });

  it('submits the sole active VAT rate from Achats without sales.view', async () => {
    const { user, transport, calls, server } = renderAt(`/a/achats/produits?import=${DEMO_JOB}`, {
      meta: IMPORT_TARGET_METAS.items!, rows: 1,
      permissions: ['purchases.view', 'catalog.edit', 'data.import', 'sale_prices.view'],
      first: [fixture(vatRates, [0, 1000, 2000].map(rateBp => ({ rateBp, label: null, active: rateBp === 1000 })))],
    });
    let releaseRates!: () => void;
    const waiting = new Promise<void>(resolve => { releaseRates = resolve; });
    const post = transport.post.bind(transport);
    vi.spyOn(transport, 'post').mockImplementation(async (path, body, headers) => {
      if (path === '/v1/op/vat.rates') await waiting;
      return post(path, body, headers);
    });
    await uploadFile(user);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Champ pour la colonne ICE' }), 'unit');
    const test = screen.getByRole('button', { name: 'Tester' });
    expect(test).toBeDisabled();
    releaseRates();
    const vat = screen.getByRole('combobox', { name: /TVA par défaut/ });
    await waitFor(() => expect(vat).toHaveValue('1000'));
    expect(within(vat).getAllByRole('option')).toHaveLength(1);
    await user.click(test);
    await waitFor(() => expect(calls('imports.set_mapping')[0]?.input).toMatchObject({ options: { defaultVatRateBp: 1000 } }));
    await user.click(await screen.findByRole('button', { name: /Importer la ligne/ }));
    await waitFor(() => expect(server.calls.run).toEqual([0]));
  });

  it('allows the valid rows immediately even when the result table is still loading', async () => {
    const { user, server, transport } = renderAt(IMPORT_AT, { rows: 4, errorLines: [3] });
    const post = transport.post.bind(transport);
    vi.spyOn(transport, 'post').mockImplementation((path, body, headers) =>
      path === '/v1/op/imports.rows' ? new Promise<never>(() => {}) : post(path, body, headers),
    );
    await uploadFile(user);
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    const run = await screen.findByRole('button', { name: 'Importer les 3 lignes valides' });
    expect(run).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Télécharger les lignes refusées' })).toBeEnabled();
    await user.click(run);
    await waitFor(() => expect(server.calls.run).toEqual([0]));
  });

  it('#505: Odoo 18 open-items file with only amount_residual_signed unlocks Tester and clears the missing indicator until unmapped', async () => {
    const meta = IMPORT_TARGET_METAS.supplier_open_items!;
    const headers = ['name', 'partner_id', 'invoice_date', 'amount_residual_signed', 'move_type'];
    const { user } = renderAt(`/a/comptabilite/factures-fournisseurs?import=${DEMO_JOB}`, {
      meta,
      permissions: ['purchases.view', 'purchases.post', 'payments.view', 'data.import'],
      start: {
        status: 'uploaded',
        nextRow: 0,
        headers,
        mapping: {},
      },
    });
    const signedSelect = await screen.findByRole('combobox', { name: 'Champ pour la colonne amount_residual_signed' });
    expect(signedSelect).toHaveValue('amountSigned');
    await user.type(screen.getByLabelText('Date de reprise *'), '31/12/2025');
    await user.type(screen.getByLabelText('Total attendu (DH), à taper *'), '45 678,90');

    const fieldsList = screen.getByRole('list', { name: 'Champs de Mosaid' });
    const amountChip = within(fieldsList).getByText(/Reste à payer/).closest('li')!;
    expect(amountChip).not.toHaveAttribute('data-missing');
    expect(screen.queryByText(/Colonnes obligatoires sans correspondance/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Tester' })).toBeEnabled();

    // Unmapping amountSigned without mapping amount locks Tester and highlights Reste à payer as missing
    await user.selectOptions(signedSelect, '');
    expect(amountChip).toHaveAttribute('data-missing', 'true');
    expect(screen.getByText(/Colonnes obligatoires sans correspondance/)).toHaveTextContent('Reste à payer');
    expect(screen.getByRole('button', { name: 'Tester' })).toBeDisabled();
  });
});
