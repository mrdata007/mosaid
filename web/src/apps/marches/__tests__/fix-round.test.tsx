// Real-tenders fix round (web): the buyer customer at any stage and before "Créer le marché" (S1-2), the Gagné dialog
// per lot with the commission's amount (S2-3), no result before the opening (S2-8), plain refusals (S2-5), the
// paper types (S2-1, S2-6), the notice fields and the échéances of dead tenders.
import { mePermissions } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { docTypeCode, docTypeOf, docTypeValue, OTHER_DOC_TYPE } from '../../documents/Inspector';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { CONTRACT_CODES, contractsServer, WON_TENDER_ID, type ContractsServer } from '../contract-fixtures';
import { lotId, marchesServer, tenderId, type MarchesServer } from '../fixtures';
import { buyerOptions, canSetBuyer, offerCreate, openingPending, variantText, variantValue, wonInput } from '../logic';
import { cautionCell, tenderDraft, tenderFields } from '../tenders';
import { Refusal } from '../ui';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const OWNER = CONTRACT_CODES.owner;
const BUYER = (n: number) => `00000000-0000-4000-8685-${String(n).padStart(12, '0')}`;

function renderAt(path: string, opts: { codes?: readonly string[]; mp?: MarchesServer; cs?: ContractsServer } = {}) {
  const codes = opts.codes ?? OWNER;
  const mp = opts.mp ?? marchesServer({ codes });
  const cs = opts.cs ?? contractsServer(mp, { codes });
  const transport = fixtureTransport([fixture(mePermissions, [...codes]), ...companyServer(), ...mp.entries, ...cs.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, mp, cs, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const noRawKeys = () => expect(document.body.textContent ?? '').not.toMatch(/marches:|documents:/);

/** Tender 4 (filed) with two bid lots, and its opening as given (the fixture's instant = the text + Z). */
function filedWithLots(opening: string | null) {
  const mp = marchesServer({ codes: OWNER });
  const t = mp.tenders.find((x) => x.id === tenderId(4))!;
  Object.assign(t, { openingLocal: opening, openingAt: opening ? `${opening}:00.000Z` : null });
  mp.lots.push({ id: lotId(41), tenderId: t.id, lotNo: 1, object: 'Tables', estimateCentimes: null, cautionCentimes: null, weBid: true, result: null, qualificationText: null, agrements: null });
  mp.lots.push({ id: lotId(42), tenderId: t.id, lotNo: 2, object: 'Chaises', estimateCentimes: null, cautionCentimes: null, weBid: true, result: null, qualificationText: null, agrements: null });
  return mp;
}

describe('S1-2 buyer customer: rules', () => {
  it('public buyers first, other customers after, each once; the search ignores accents; create offered for a new name', () => {
    const pub = [{ id: 'b', name: 'Commune Démo' }];
    const all = [
      { id: 'a', name: 'Atelier Sud' },
      { id: 'b', name: 'Commune Démo' },
    ];
    expect(buyerOptions(pub, all)).toEqual([
      { id: 'b', name: 'Commune Démo', publicBuyer: true },
      { id: 'a', name: 'Atelier Sud', publicBuyer: false },
    ]);
    expect(buyerOptions(pub, all, 'demo').map((o) => o.id)).toEqual(['b']);
    expect(offerCreate('commune démo', buyerOptions(pub, all))).toBe(false);
    expect(offerCreate('Agence Urbaine', buyerOptions(pub, all))).toBe(true);
    expect(offerCreate('  ', [])).toBe(false);
    expect(canSetBuyer({ canManage: true, contractId: null })).toBe(true);
    expect(canSetBuyer({ canManage: true, contractId: 'x' })).toBe(false);
    expect(canSetBuyer({ canManage: false, contractId: null })).toBe(false);
  });
});

describe('S1-2 buyer customer on the sheet', () => {
  it('a filed tender: Changer lists public buyers then the others; tenders.set_buyer with the chosen customer', async () => {
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(4)}`);
    const block = await screen.findByRole('group', { name: "Maître d'ouvrage (client)" });
    await within(block).findByText('Commune Démo');
    await user.click(within(block).getByRole('button', { name: 'Changer' }));
    const d = await screen.findByRole('dialog', { name: "Maître d'ouvrage (client)" });
    const select = within(d).getByLabelText("Maître d'ouvrage (client)");
    await within(select).findByRole('option', { name: 'Société Privée Démo' });
    const groups = within(select).getAllByRole('group');
    expect(groups.map((g) => g.getAttribute('label'))).toEqual(['Acheteurs publics', 'Autres clients']);
    await user.selectOptions(select, BUYER(3));
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('tenders.set_buyer')).toHaveLength(1));
    expect(calls('tenders.set_buyer')[0]!.input).toEqual({ tenderId: tenderId(4), customerId: BUYER(3) });
    expect(await within(block).findByText('Société Privée Démo')).toBeInTheDocument();
    noRawKeys();
  });

  it('no customer linked: Lier, "Créer le client « … »" makes the customer then links it', async () => {
    const mp = marchesServer({ codes: OWNER });
    Object.assign(mp.tenders.find((x) => x.id === tenderId(2))!, { buyerCustomerId: null, buyerName: 'Agence Urbaine Démo' });
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(2)}`, { mp });
    const block = await screen.findByRole('group', { name: "Maître d'ouvrage (client)" });
    expect(within(block).getByText('Aucun client lié')).toBeInTheDocument();
    await user.click(within(block).getByRole('button', { name: 'Lier' }));
    const d = await screen.findByRole('dialog', { name: "Maître d'ouvrage (client)" });
    const create = await within(d).findByRole('option', { name: 'Créer le client « Agence Urbaine Démo »' });
    await user.selectOptions(within(d).getByLabelText("Maître d'ouvrage (client)"), create);
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('tenders.set_buyer')).toHaveLength(1));
    expect(calls('customers.create')[0]!.input).toMatchObject({ name: 'Agence Urbaine Démo' });
    const made = mp.customers.at(-1)!;
    expect(calls('tenders.set_buyer')[0]!.input).toEqual({ tenderId: tenderId(2), customerId: made.id });
    expect(made.publicBuyer).toBe(true);
  });

  it('without partners.edit there is no "Créer le client"; once a contract exists the link is fixed', async () => {
    const codes = OWNER.filter((c) => c !== 'partners.edit');
    const mp = marchesServer({ codes });
    Object.assign(mp.tenders.find((x) => x.id === tenderId(2))!, { buyerCustomerId: null, buyerName: 'Agence Urbaine Démo' });
    mp.tenders.find((x) => x.id === tenderId(4))!.contractId = '00000000-0000-4000-8000-0000000000c1';
    const { user } = renderAt(`/a/marches/appels-offres/${tenderId(2)}`, { mp, codes });
    await user.click(within(await screen.findByRole('group', { name: "Maître d'ouvrage (client)" })).getByRole('button', { name: 'Lier' }));
    const d = await screen.findByRole('dialog', { name: "Maître d'ouvrage (client)" });
    await within(d).findByRole('option', { name: 'Société Privée Démo' });
    expect(within(d).queryByRole('option', { name: /Créer le client/ })).toBeNull();
  });

  it('a tender with its contract: no Changer', async () => {
    const mp = marchesServer({ codes: OWNER });
    mp.tenders.find((x) => x.id === tenderId(4))!.contractId = '00000000-0000-4000-8000-0000000000c1';
    renderAt(`/a/marches/appels-offres/${tenderId(4)}`, { mp });
    const block = await screen.findByRole('group', { name: "Maître d'ouvrage (client)" });
    await within(block).findByText('Commune Démo');
    expect(within(block).queryByRole('button', { name: 'Changer' })).toBeNull();
  });

  it('Nouveau: the same picker lists every active customer; the chosen one fills the buyer and goes as buyerCustomerId', async () => {
    const { user, calls } = renderAt('/a/marches/appels-offres?new=1');
    const d = await screen.findByRole('dialog', { name: "Nouvel appel d'offres" });
    await within(d).findByRole('option', { name: 'Société Privée Démo' });
    await user.selectOptions(within(d).getByLabelText("Maître d'ouvrage (client)"), BUYER(3));
    expect(within(d).getByLabelText("Maître d'ouvrage")).toHaveValue('Société Privée Démo');
    await user.type(within(d).getByLabelText('Référence'), 'AO 31/2026');
    await user.type(within(d).getByLabelText('Objet'), 'Bornes');
    await user.click(within(d).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(calls('tenders.create')).toHaveLength(1));
    expect(calls('tenders.create')[0]!.input).toMatchObject({ buyerName: 'Société Privée Démo', buyerCustomerId: BUYER(3) });
  });
});

describe('S1-2 "Créer le marché" asks the buyer first', () => {
  it('no buyer: the dialog requires it, links it (set_buyer) before create_from_tender', async () => {
    const mp = marchesServer({ codes: OWNER });
    const cs = contractsServer(mp, { withWonTender: true });
    mp.tenders.find((x) => x.id === WON_TENDER_ID)!.buyerCustomerId = null;
    const { user, router, calls } = renderAt(`/a/marches/appels-offres/${WON_TENDER_ID}`, { mp, cs });
    await user.click(await screen.findByRole('button', { name: 'Créer le marché' }, { timeout: 15_000 }));
    const d = await screen.findByRole('dialog', { name: 'Créer le marché' });
    expect(within(d).getByText(/Choisissez d'abord le client maître d'ouvrage/)).toBeInTheDocument();
    await user.type(within(d).getByLabelText('N° du marché'), 'M-2026/15');
    await user.type(within(d).getByLabelText('Approbation notifiée le'), '05/01/2026');
    await user.type(within(d).getByLabelText("Délai d'exécution"), '90');
    await user.click(within(d).getByRole('button', { name: 'Créer le marché' }));
    expect(await within(d).findByText("Choisissez le client maître d'ouvrage.")).toBeInTheDocument();
    expect(calls('contracts.create_from_tender')).toHaveLength(0);
    await within(d).findByRole('option', { name: 'Commune Démo' });
    await user.selectOptions(within(d).getByLabelText("Maître d'ouvrage (client)"), BUYER(1));
    await user.click(within(d).getByRole('button', { name: 'Créer le marché' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/marches\/contrats\/[0-9a-f-]{36}$/));
    expect(calls('tenders.set_buyer')[0]!.input).toEqual({ tenderId: WON_TENDER_ID, customerId: BUYER(1) });
    expect(calls('contracts.create_from_tender')).toHaveLength(1);
  });
});

describe('S2-3 Gagné per lot, S2-8 no result before the opening', () => {
  it('wonInput: all ticked = null; a subset = its ids; none = refused; empty amount = null', () => {
    expect(wonInput(['a', 'b'], ['a', 'b'], '')).toEqual({ lotIds: null, winningAmountCentimes: null });
    expect(wonInput(['a', 'b'], ['b'], '1 250,50')).toEqual({ lotIds: ['b'], winningAmountCentimes: 125_050 });
    expect(wonInput(['a'], [], '')).toBe('noLot');
    expect(wonInput([], [], 'abc')).toBe('badAmount');
    expect(wonInput([], [], '')).toEqual({ lotIds: null, winningAmountCentimes: null });
    expect(openingPending({ openingAt: '2099-01-07T09:00:00.000Z' }, Date.UTC(2026, 10, 20))).toBe(true);
    expect(openingPending({ openingAt: '2026-01-07T09:00:00.000Z' }, Date.UTC(2026, 10, 20))).toBe(false);
    expect(openingPending({ openingAt: null })).toBe(false);
  });

  it('lot 2 unticked + the corrected amount -> mark_won lotIds / winningAmountCentimes; the Lots tab shows gagné / perdu', async () => {
    const mp = filedWithLots(null);
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(4)}`, { mp });
    await user.click(await screen.findByRole('button', { name: 'Gagné' }));
    const d = await screen.findByRole('dialog', { name: 'Confirmer l’attribution du marché' });
    const lot2 = within(d).getByRole('checkbox', { name: 'Lot 2 — Chaises' });
    expect(lot2).toBeChecked();
    await user.click(lot2);
    await user.type(within(d).getByLabelText('Montant corrigé par la commission (TTC)'), '1 000,00');
    await user.click(within(d).getByRole('button', { name: 'Gagné' }));
    await waitFor(() => expect(calls('tenders.mark_won')).toHaveLength(1));
    expect(calls('tenders.mark_won')[0]!.input).toEqual({ tenderId: tenderId(4), lotIds: [lotId(41)], winningAmountCentimes: 100_000 });
    await user.click(await screen.findByRole('tab', { name: 'Lots' }));
    const table = await screen.findByRole('table', { name: 'Lots' });
    expect(within(table).getByRole('row', { name: /Tables/ })).toHaveTextContent('Gagné');
    expect(within(table).getByRole('row', { name: /Chaises/ })).toHaveTextContent('Perdu');
    noRawKeys();
  });

  it('opening still to come: Gagné and Perdu warn, and invalid_date says the bids are not opened yet', async () => {
    const mp = filedWithLots('2099-01-07T10:00');
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(4)}`, { mp });
    await user.click(await screen.findByRole('button', { name: 'Gagné' }));
    const d = await screen.findByRole('dialog', { name: 'Confirmer l’attribution du marché' });
    expect(within(d).getByRole('status')).toHaveTextContent("l'ouverture des plis est prévue le 07/01/2099 10:00");
    await user.click(within(d).getByRole('button', { name: 'Gagné' }));
    expect(await within(d).findByRole('alert')).toHaveTextContent("Les plis ne sont pas encore ouverts (ouverture le 07/01/2099 10:00). Corrigez la date d'ouverture si elle a changé.");
    expect(calls('tenders.mark_won')).toHaveLength(1);
    await user.click(within(d).getByRole('button', { name: 'Annuler' }));
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Perdu' }));
    const lost = await screen.findByRole('dialog', { name: 'Marché perdu' });
    expect(within(lost).getByRole('status')).toHaveTextContent('07/01/2099 10:00');
    await user.type(within(lost).getByLabelText('Attributaire'), 'Société X');
    await user.click(within(lost).getByRole('button', { name: 'Perdu' }));
    expect(await within(lost).findByRole('alert')).toHaveTextContent('Les plis ne sont pas encore ouverts');
    // what was typed stays after the refusal
    expect(within(lost).getByLabelText('Attributaire')).toHaveValue('Société X');
  });

  it('a filed tender: the opening date and place may still be changed (tenders.update), the rest stays read-only', async () => {
    const mp = filedWithLots('2099-01-07T10:00');
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(4)}`, { mp });
    await user.click(await screen.findByRole('tab', { name: 'Dates et lieu' }));
    const opening = await screen.findByLabelText('Ouverture des plis');
    expect(screen.getByText('Lieu', { selector: 'label' }).parentElement!.querySelector('input')).toBeNull();
    await user.clear(opening);
    await user.type(opening, '10/11/2026 10:00');
    await user.type(screen.getByLabelText("Lieu d'ouverture des plis"), 'Salle du conseil');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('tenders.update')).toHaveLength(1));
    expect(calls('tenders.update')[0]!.input).toEqual({ tenderId: tenderId(4), fields: { openingAt: '2026-11-10T10:00', openingPlace: 'Salle du conseil' } });
    expect(mp.tenders.find((x) => x.id === tenderId(4))!.openingLocal).toBe('2026-11-10T10:00');
  });
});

describe('S2-11 notice fields', () => {
  it('opening place, agréments and variante go through tenders.update; variante as Oui / Non / —', () => {
    expect(variantText(true)).toBe('oui');
    expect(variantText(null)).toBe('');
    expect(variantValue('non')).toBe(false);
    expect(variantValue('')).toBeNull();
    const mp = marchesServer();
    const t = mp.tenders[0]!;
    const rec = { ...t, buyerCustomerName: null, openingPlace: 'Siège', agrements: null, variant: null } as unknown as Parameters<typeof tenderDraft>[0];
    const d = tenderDraft(rec);
    expect(d).toMatchObject({ openingPlace: 'Siège', agrements: '', variant: '' });
    expect(tenderFields({ ...d, openingPlace: '', agrements: 'D18', variant: 'oui' }, rec)).toEqual({ openingPlace: null, agrements: 'D18', variant: true });
  });
});

describe('S2-5 refusals in plain words', () => {
  it('invalid_event: no more "déjà été enregistrée"; a dialog may say its own sentence', () => {
    const { unmount } = render(<Refusal error={new ApiFailure(400, 'invalid_event')} />);
    expect(screen.getByRole('alert')).toHaveTextContent("Demande refusée : une information manque ou n'est pas valide.");
    expect(screen.getByRole('alert').textContent).not.toMatch(/déjà été enregistrée/);
    unmount();
    render(<Refusal error={new ApiFailure(400, 'invalid_event')} keys={{ invalid_event: 'marches:errors.invalid_event_contract' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent("choisissez le client maître d'ouvrage");
  });

  it('a caution with a future issue date: said as such, and the bank typed stays', async () => {
    const mp = marchesServer({ codes: OWNER });
    const g = mp.guarantees.find((x) => x.status === 'a_constituer')!;
    const { user, calls } = renderAt(`/a/marches/cautions/${g.id}`, { mp });
    await user.type(await screen.findByLabelText('Banque'), 'Banque Démo');
    await user.type(screen.getByLabelText('Référence'), 'CP-2026-0099');
    await user.type(screen.getByLabelText("Date d'émission"), '15/12/2026');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('guarantees.save')).toHaveLength(1));
    expect(await screen.findByText("La date d'émission ne peut pas être dans le futur.")).toBeInTheDocument();
    expect(screen.queryByText('Une erreur est survenue. Réessayez.')).toBeNull();
    expect(screen.getByLabelText('Banque')).toHaveValue('Banque Démo');
    expect(screen.getByLabelText('Référence')).toHaveValue('CP-2026-0099');
  });
});

describe('S2-1 / S2-6 papers', () => {
  it('a typed type is folded to a code (accents too); a vault code stays itself', () => {
    expect(docTypeCode('Références')).toBe('references');
    expect(docTypeCode('  Registre de commerce ')).toBe('registre_de_commerce');
    expect(docTypeCode('Attestation   CNSS!')).toBe('attestation_cnss');
    expect(docTypeCode('Œuvre')).toBe('oeuvre');
    expect(docTypeValue('registre_commerce')).toEqual({ pick: 'registre_commerce', free: '' });
    expect(docTypeValue('plan_masse')).toEqual({ pick: OTHER_DOC_TYPE, free: 'plan_masse' });
    expect(docTypeOf({ pick: '', free: '' })).toBeNull();
    expect(docTypeOf({ pick: OTHER_DOC_TYPE, free: 'Références client' })).toBe('references_client');
    expect(docTypeOf({ pick: OTHER_DOC_TYPE, free: '2026' })).toBe('invalid');
    expect(docTypeOf({ pick: OTHER_DOC_TYPE, free: '' })).toBe('invalid');
  });

  it('"Ajouter une pièce" takes a type (the vault type names the paper); "Appliquer le modèle" with nothing added says so', async () => {
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(1)}`);
    await user.click(await screen.findByRole('tab', { name: 'Dossier' }));
    await user.click(await screen.findByRole('button', { name: 'Appliquer le modèle' }));
    expect(await screen.findByText('Aucune pièce ajoutée : le modèle est déjà appliqué (ou vide pour cette nature).')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ajouter une pièce' }));
    const d = await screen.findByRole('dialog', { name: 'Ajouter une pièce' });
    await user.selectOptions(within(d).getByLabelText('Type de pièce'), 'registre_commerce');
    expect(within(d).getByLabelText('Pièce')).toHaveValue('Registre de commerce');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('tender_requirements.save')).toHaveLength(1));
    expect(calls('tender_requirements.save')[0]!.input).toMatchObject({ tenderId: tenderId(1), fields: { label: 'Registre de commerce', docType: 'registre_commerce' } });
    noRawKeys();
  });

  it('a supplies tender gets its papers from the template', async () => {
    const mp = marchesServer({ codes: OWNER });
    const id = mp.addTender({ reference: 'AO 40/2026', object: 'Fournitures de bureau', nature: 'fournitures' });
    expect(mp.reqs.filter((r) => r.tenderId === id).map((r) => r.docType)).toContain('attestation_cnss');
  });
});

describe('Échéances: dead tenders drop out', () => {
  it('a won or cancelled tender has no dates; a filed one keeps its opening', async () => {
    const mp = marchesServer({ codes: OWNER });
    Object.assign(mp.tenders.find((x) => x.id === tenderId(1))!, { stage: 'annule' });
    Object.assign(mp.tenders.find((x) => x.id === tenderId(4))!, { openingLocal: '2026-12-10T10:00', openingAt: '2026-12-10T10:00:00.000Z' });
    const out = mp.entries.find((e) => e.op.name === 'tenders.calendar')!.answer({ from: '2026-11-01', to: '2026-12-31' }).body as { data: { tenderId: string; kind: string }[] };
    expect(out.data.some((r) => r.tenderId === tenderId(1))).toBe(false);
    expect(out.data.filter((r) => r.tenderId === tenderId(4)).map((r) => r.kind)).toEqual(['opening']);
  });
});

describe('0506 notice → tender: the notice-only facts, lot qualification and agréments, caution "somme des lots"', () => {
  const fromNotice = (mp: MarchesServer) =>
    mp.addTender(
      {
        reference: 'AO 54/2026',
        object: 'Aménagement de cinq agences',
        buyerName: 'Poste Maroc',
        cautionCentimes: null,
        publishedLocal: '2026-11-04T09:15',
        noticeType: 'Annonce de consultation',
        activityDomains: 'Travaux / Bâtiment ; Travaux / Aménagement',
        plansPriceCentimes: 25_000,
      },
      [
        { lotNo: 1, object: 'Agence Rabat', estimateCentimes: 30_000_000, cautionCentimes: 300_000, qualificationText: 'Secteur A, qualification A.2, classe 4', agrements: null },
        { lotNo: 2, object: 'Agence Salé', estimateCentimes: 18_000_000, cautionCentimes: 200_000, qualificationText: null, agrements: 'D14 ; D15' },
      ],
    );

  it('cautionCell: the amount, "(somme des lots)" when it is the lots\' sum, nothing without a caution', () => {
    expect(cautionCell({ cautionCentimes: null, cautionFromLots: false }).trim()).toBe('');
    expect(cautionCell({ cautionCentimes: 3_000_000, cautionFromLots: false }).replace(/\s/g, ' ')).toBe('30 000,00 DH');
    expect(cautionCell({ cautionCentimes: 500_000, cautionFromLots: true }).replace(/\s/g, ' ')).toBe('5 000,00 DH (somme des lots)');
  });

  it('the form shows the published date, notice type, business areas and plans price read-only; the lots their qualification and agréments', async () => {
    const mp = marchesServer({ codes: OWNER });
    const id = fromNotice(mp);
    const { user } = renderAt(`/a/marches/appels-offres/${id}`, { mp });
    await user.click(await screen.findByRole('tab', { name: 'Dates et lieu' }));
    // read-only: the value is text next to its label, never an input
    const value = (name: string) => {
      const l = screen.getByText(name, { selector: 'label' });
      const el = document.getElementById(l.getAttribute('for') ?? '')!;
      expect(el.tagName, name).not.toMatch(/INPUT|TEXTAREA|SELECT/);
      return (el.textContent ?? '').replace(/\s/g, ' ');
    };
    await screen.findByText('Date de mise en ligne', { selector: 'label' });
    expect(value('Date de mise en ligne')).toBe('04/11/2026 09:15');
    expect(value('Type d’annonce')).toBe('Annonce de consultation');
    expect(value('Domaines d’activité')).toBe('Travaux / Bâtiment ; Travaux / Aménagement');
    expect(value('Prix des plans')).toContain('250,00');
    await user.click(screen.getByRole('tab', { name: 'Lots' }));
    const table = await screen.findByRole('table', { name: 'Lots' });
    expect(within(table).getByRole('columnheader', { name: 'Qualification' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Agréments' })).toBeInTheDocument();
    expect(within(table).getByText('Secteur A, qualification A.2, classe 4')).toBeInTheDocument();
    expect(within(table).getByText('D14 ; D15')).toBeInTheDocument();
  });

  it('a tender without notice facts shows none of those fields; a lot table without them has no such columns', async () => {
    const { user } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`);
    await user.click(await screen.findByRole('tab', { name: 'Dates et lieu' }));
    await screen.findByLabelText("Lieu d'ouverture des plis");
    expect(screen.queryByText('Date de mise en ligne')).toBeNull();
    expect(screen.queryByText('Prix des plans')).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Lots' }));
    const table = await screen.findByRole('table', { name: 'Lots' });
    expect(within(table).queryByRole('columnheader', { name: 'Agréments' })).toBeNull();
  });

  it('list and board: the caution is the lots\' sum with "(somme des lots)" when the tender has none of its own', async () => {
    const mp = marchesServer({ codes: OWNER });
    fromNotice(mp);
    renderAt('/a/marches/appels-offres?view=list', { mp });
    const row = (await screen.findByText('AO 54/2026')).closest('tr')!;
    expect(row.textContent?.replace(/\s/g, ' ')).toContain('5 000,00 DH (somme des lots)');
    // tender 1 has its own caution: no mark
    expect(screen.getByText('AO 21/2026').closest('tr')!.textContent?.replace(/\s/g, ' ')).toMatch(/30 000,00 DH(?! \(somme)/);
    cleanup();
    renderAt('/a/marches/appels-offres', { mp });
    const card = await screen.findByRole('article', { name: 'AO 54/2026' });
    expect(card.textContent?.replace(/\s/g, ' ')).toContain('5 000,00 DH (somme des lots)');
  });
});
