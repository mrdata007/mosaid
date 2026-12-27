// Marchés › Dossiers (1627): the address <-> what is asked, the typed form -> the fields sent, the invoice's proposed
// lines, then the screens: the list and its filters, the four tabs, each write, and what a person without rights sees.
import { marcheFoldersSave, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import '../../../i18n/ns/marches';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import type { PermissionCode } from '../../permissions';
import { APPS } from '../../registry';
import { folderId, foldersServer, INVOICE, type FoldersOptions } from '../folders-fixtures';
import { folderFields, folderForm, folderTab, invoiceLines, listAsk, payable, valueRate, vatInside, type Folder } from '../folders-logic';

const flat = (s: string | null | undefined) => (s ?? '').replace(/\s/g, ' ');
const ALL: PermissionCode[] = ['contracts.view', 'contracts.manage', 'tenders.view', 'sales.view', 'payments.view', 'costs.view', 'partners.view'];
const RATES = [0, 1000, 2000];

function renderAt(path: string, opts: { codes?: PermissionCode[]; first?: FixtureEntry[]; server?: FoldersOptions } = {}) {
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, opts.codes ?? ALL), ...companyServer(), ...foldersServer(opts.server)], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}
const last = (xs: { input?: unknown }[]) => xs.at(-1)!.input;
const noRawKeys = () => expect(document.body.textContent ?? '').not.toMatch(/marches:|folders\.[a-z]|money\.|paiements\.status/);
const row = async (name: RegExp) => (await screen.findByText(name)).closest('tr')!;
const FOLDER = `/a/marches/dossiers?id=${folderId(1)}`;
/** A row's actions are behind its "…" button. */
const rowMenu = (name: string) => `Options pour ${name}`;

describe('Dossiers (pure)', () => {
  it('address to question: unknown values are ignored, the payment filter only with its right', () => {
    const p = new URLSearchParams(`q= porte &etat=draft&paiement=overdue&client=${folderId(90)}&du=2026-01-01&au=x&tri=end&page=3`);
    expect(listAsk(p, true)).toMatchObject({ search: 'porte', status: ['draft'], payment: 'overdue', customerId: folderId(90), from: '2026-01-01', to: null, sort: 'end', dir: 'asc', offset: 80, archived: false });
    expect(listAsk(p, false).payment).toBeNull();
    expect(listAsk(new URLSearchParams('etat=nope&client=abc&page=-4&tri=zz'), true)).toMatchObject({ status: [], customerId: null, sort: 'created', dir: 'desc', offset: 0 });
    expect(folderTab('factures')).toBe('factures');
    expect(folderTab('nope')).toBe('resume');
  });

  it('VAT inside a typed amount, and the rate read back', () => {
    expect(vatInside(12_000, 2000)).toBe(2000);
    expect(vatInside(10_000, 0)).toBe(0);
    expect(valueRate(48_000_000, 8_000_000, RATES)).toBe(2000);
    expect(valueRate(48_000_000, 5_000_000, RATES)).toBeNull();
    expect(valueRate(null, null, RATES)).toBeNull();
  });

  it('form: the first thing to fix, then the fields; a contract folder sends its title and notes only', () => {
    const d = { ...folderForm(null, RATES), code: ' M1 ', title: 'Portes', customerId: folderId(90), value: '480 000' };
    expect(folderFields({ ...d, code: '' }, null)).toEqual({ problem: 'code' });
    expect(folderFields({ ...d, title: ' ' }, null)).toEqual({ problem: 'title' });
    expect(folderFields({ ...d, customerId: null }, null)).toEqual({ problem: 'customer' });
    expect(folderFields({ ...d, startOn: '2026-02-01', endOn: '2026-01-01' }, null)).toEqual({ problem: 'dates' });
    expect(folderFields({ ...d, value: 'beaucoup' }, null)).toEqual({ problem: 'value' });
    expect(folderFields({ ...d, value: '', start: true }, null)).toEqual({ problem: 'valueNeeded' });
    expect(folderFields({ ...d, start: true }, null)).toEqual({ fields: { code: 'M1', title: 'Portes', notes: '', customerId: folderId(90), startOn: null, endOn: null, valueCentimes: 48_000_000, vatRateBp: 2000, start: true } });
    const contract = { status: 'in_progress', contractId: folderId(80) } as Folder;
    expect(folderFields({ ...d, code: '', notes: 'ok' }, contract)).toEqual({ fields: { title: 'Portes', notes: 'ok' } });
  });

  it('proposed invoice lines: a share of the contract with or without VAT, what was made, nothing', () => {
    const f = { code: 'M1', title: 'Portes', valueCentimes: 48_000_000, valueVatCentimes: 8_000_000 };
    const o = { percent: 30, percentText: '30', products: [{ itemId: null, label: 'Porte', qty: '12.5', status: 'finished' }, { itemId: null, label: 'Non finie', qty: '1', status: 'in_production' }] as never, pricesIncludeVat: false, rates: RATES, lineText: 'x' };
    expect(flat(invoiceLines('percent', f, o)[0]!.price)).toMatch(/^120 ?000,00$/);
    expect(flat(invoiceLines('percent', f, { ...o, pricesIncludeVat: true })[0]!.price)).toMatch(/^144 ?000,00$/);
    expect(invoiceLines('products', f, o)).toEqual([{ itemId: null, itemName: null, description: 'Porte', qty: '12,5' }]);
    expect(invoiceLines('free', f, o)).toEqual([]);
    expect(payable([INVOICE, { ...INVOICE, state: 'draft' }, { ...INVOICE, owedCentimes: 0 }])).toHaveLength(1);
  });
});

describe('Dossiers (list)', () => {
  it('each folder with its state and figures; filters go to the address and to the server', async () => {
    const { user, router, calls } = renderAt('/a/marches/dossiers');
    const r = flat((await row(/^Portes et fenêtres$/)).textContent);
    for (const t of ['MAR-2026-014', 'Résidence Exemple SARL', 'En cours', '480 000 DH', '100 000 DH', '72 500 DH', '10 833 DH', '13 %', '12']) expect(r).toContain(t);
    const late = flat((await row(/^Voirie Démo$/)).textContent);
    expect(late).toContain('En retard');
    expect(late).toContain('En retard de paiement');
    await user.selectOptions(screen.getByLabelText('Statut'), 'draft');
    expect(await screen.findByText('Aucun dossier ne correspond à ces filtres.')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?etat=draft');
    await user.click(screen.getAllByRole('button', { name: 'Effacer les filtres' })[0]!);
    expect(await screen.findByText('Portes et fenêtres')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Paiement'), 'overdue');
    await waitFor(() => expect(last(calls('marche_folders.list'))).toMatchObject({ payment: 'overdue' }));
    await user.type(screen.getByLabelText('Rechercher'), 'voirie');
    await waitFor(() => expect(last(calls('marche_folders.list'))).toMatchObject({ search: 'voirie', payment: 'overdue' }));
    noRawKeys();
  });

  it('new folder: what is missing is said, nothing is sent', async () => {
    const { user, router, calls } = renderAt('/a/marches/dossiers', { server: { empty: true } });
    await user.click((await screen.findAllByRole('button', { name: 'Nouveau dossier' }))[0]!);
    const d = within(screen.getByRole('dialog'));
    await user.click(d.getByRole('button', { name: 'Créer le dossier' }));
    expect(d.getByRole('alert')).toHaveTextContent('Indiquez une référence.');
    expect(calls('marche_folders.save')).toHaveLength(0);
    expect(router.state.location.search).toBe('');
  });

  it('without the money rights: no money column, no payment filter, no button', async () => {
    const { calls } = renderAt('/a/marches/dossiers?paiement=overdue', { codes: ['contracts.view', 'tenders.view'], server: { readOnly: true } });
    expect(await screen.findByText('Portes et fenêtres')).toBeInTheDocument();
    for (const h of ['Encaissé', 'Dépenses', 'Bénéfice net']) expect(screen.queryByRole('columnheader', { name: h })).toBeNull();
    expect(screen.queryByLabelText('Paiement')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Nouveau dossier' })).toBeNull();
    expect(last(calls('marche_folders.list'))).toMatchObject({ payment: null });
  });
});

describe('Dossiers (a folder)', () => {
  it('overview: the figures and how the profit is counted', async () => {
    renderAt(FOLDER);
    const t = flat((await screen.findByRole('list', { name: "Vue d'ensemble" })).textContent);
    for (const s of ['Valeur du marché480 000,00', 'Facturé144 000,00', '30 % de la valeur', 'Montant dû44 000,00', 'Bénéfice net10 833,33', '+ 24 en fabrication']) expect(t).toContain(s);
    expect(flat(document.body.textContent)).toContain('Les deux sont comptés sans la TVA.');
    expect(screen.getByRole('list', { name: 'Dépenses par catégorie' })).toHaveTextContent('Matières premières');
    noRawKeys();
  });

  it('edit: a reference already taken is said in plain words, the window stays open', async () => {
    const { user, calls } = renderAt(FOLDER, { first: [failure(marcheFoldersSave, 409, 'duplicate_document')] });
    await user.click(await screen.findByRole('button', { name: 'Modifier' }));
    const d = within(screen.getByRole('dialog'));
    await user.clear(d.getByLabelText('Référence'));
    await user.type(d.getByLabelText('Référence'), '12/2026');
    await user.click(d.getByRole('button', { name: 'Enregistrer' }));
    expect(await d.findByRole('alert')).toHaveTextContent('Cette référence est déjà utilisée par un autre dossier.');
    expect(last(calls('marche_folders.save'))).toMatchObject({ folderId: folderId(1), fields: { code: '12/2026', customerId: folderId(90), valueCentimes: 48_000_000, vatRateBp: 2000 } });
  });

  it('expenses: filter, add one, the amounts sent are typed ones with their VAT', async () => {
    const { user, calls } = renderAt(`${FOLDER}&tab=depenses`);
    expect(await screen.findByText('Profilés aluminium')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'À confirmer seulement' }));
    expect(screen.queryByText('Profilés aluminium')).toBeNull();
    await user.click(screen.getByRole('button', { name: rowMenu('Livraison sur site') }));
    expect(screen.getByRole('menuitem', { name: 'Confirmer' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Ajouter une dépense' }));
    const d = within(screen.getByRole('dialog'));
    const add = d.getByRole('button', { name: 'Ajouter une dépense' });
    await user.click(add);
    expect(d.getByRole('alert')).toHaveTextContent('Choisissez une catégorie.');
    await user.selectOptions(d.getByLabelText('Catégorie'), 'labour');
    await user.type(d.getByLabelText('Description'), 'Équipe de pose');
    await user.type(d.getByLabelText('Montant TTC (DH)'), '1 200');
    await user.click(add);
    await waitFor(() => expect(calls('marche_folders.add_expense')).toHaveLength(1));
    expect(last(calls('marche_folders.add_expense'))).toMatchObject({ folderId: folderId(1), kind: 'labour', description: 'Équipe de pose', totalCentimes: 120_000, vatCentimes: 20_000, vatRateBp: 2000, supplierId: null, receipt: null });
  });

  it('products: only hand notes are edited or removed, removing asks first', async () => {
    const { user, calls } = renderAt(`${FOLDER}&tab=produits`);
    expect(await screen.findByRole('button', { name: rowMenu('Porte alu') })).toBeInTheDocument();
    // a line that comes from a run has nothing to edit here: it can only be taken out of the folder
    await user.click(screen.getByRole('button', { name: rowMenu('Fenêtre coulissante') }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Retirer']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: rowMenu('Porte alu') }));
    expect(screen.getByRole('menuitem', { name: 'Modifier' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer' }));
    expect(calls('marche_folders.product_remove')).toHaveLength(0);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(last(calls('marche_folders.product_remove'))).toEqual({ folderId: folderId(1), productId: folderId(20) }));
    await user.click(await screen.findByRole('button', { name: 'Ajouter un produit' }));
    const d = within(screen.getByRole('dialog'));
    await user.type(d.getByLabelText('Nom du produit'), 'Garde-corps');
    await user.type(d.getByLabelText('Quantité'), '2,5');
    await user.click(d.getByRole('button', { name: 'Ajouter un produit' }));
    await waitFor(() => expect(last(calls('marche_folders.product_save'))).toMatchObject({ productId: null, fields: { label: 'Garde-corps', qty: 2.5, status: 'finished', unitCostCentimes: null } }));
  });

  it('invoices: amounts, state, payments; what to invoice is checked; a payment opens on the invoice', async () => {
    const { user } = renderAt(`${FOLDER}&tab=factures`);
    const r = flat((await screen.findByRole('link', { name: 'FA-2026-0003' })).closest('tr')!.textContent);
    for (const t of ['10/12/2026', '09/01/2027', 'Partiellement payée', '120 000,00', '24 000,00', '144 000,00', '44 000,00']) expect(r).toContain(t);
    const p = flat(screen.getByRole('table', { name: 'Paiements reçus' }).textContent);
    for (const t of ['Virement', 'VIR-88', 'Encaissé']) expect(p).toContain(t);
    noRawKeys();
    await user.click(screen.getByRole('button', { name: 'Créer une facture' }));
    const d = within(screen.getByRole('dialog'));
    await user.type(d.getByLabelText('Pourcentage de la valeur'), '130');
    await user.click(d.getByRole('button', { name: 'Continuer' }));
    expect(d.getByRole('alert')).toHaveTextContent('Indiquez un pourcentage entre 0 et 100.');
    await user.click(d.getByRole('button', { name: 'Annuler' }));
    await user.click(screen.getByRole('button', { name: rowMenu('FA-2026-0003') }));
    await user.click(screen.getByRole('menuitem', { name: 'Encaisser' }));
    expect(flat((await screen.findByRole('dialog')).textContent)).toContain('Montant dû 44 000,00');
  });

  it('file an existing expense here; cancel needs a reason', async () => {
    const { user, calls } = renderAt(`${FOLDER}&tab=depenses`);
    await user.click(await screen.findByRole('button', { name: 'Classer une dépense existante' }));
    await user.click(await within(screen.getByRole('dialog')).findByRole('button', { name: 'Classer ici' }));
    await waitFor(() => expect(last(calls('marche_folders.file'))).toEqual({ folderId: folderId(1), kind: 'expense', id: folderId(50), on: true }));
    await user.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Fermer' }).at(-1)!);
    await user.click(screen.getByRole('button', { name: 'Autres actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler le dossier' }));
    const d = within(screen.getByRole('dialog'));
    await user.click(d.getByRole('button', { name: 'Annuler le dossier' }));
    expect(d.getByRole('alert')).toHaveTextContent('Indiquez le motif.');
    await user.type(d.getByLabelText('Motif'), 'Projet abandonné');
    await user.click(d.getByRole('button', { name: 'Annuler le dossier' }));
    await waitFor(() => expect(last(calls('marche_folders.set_status'))).toEqual({ folderId: folderId(1), status: 'cancelled', reason: 'Projet abandonné' }));
  });

  it('a draft can be started or cancelled, not completed', async () => {
    const { user } = renderAt(FOLDER, { server: { draft: true } });
    await user.click(await screen.findByRole('button', { name: 'Autres actions' }));
    expect(screen.getByRole('menuitem', { name: 'Annuler le dossier' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Terminer le dossier' })).not.toBeInTheDocument();
  });

  it('without the money rights: three tabs, no money, no button, and nothing hidden is asked', async () => {
    const { calls } = renderAt(`${FOLDER}&tab=factures`, { codes: ['contracts.view', 'tenders.view'], server: { readOnly: true } });
    expect(await screen.findByRole('list', { name: "Vue d'ensemble" })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(["Vue d'ensemble", 'Produits fabriqués', 'Notes']);
    for (const t of ['Encaissé', 'Bénéfice net', 'Dépenses par catégorie']) expect(screen.queryByText(t)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Modifier' })).toBeNull();
    expect(calls('marche_folders.invoices')).toHaveLength(0);
    expect(calls('marche_folders.expenses')).toHaveLength(0);
  });
});
