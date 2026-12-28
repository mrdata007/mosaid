// MP3 (contracts and décomptes, spec 2026-11-19 "Web"): the menus by contracts.view, the worked example on screen
// (D2's retenue capped at 2 436 000 c, "plafond atteint"), gap rows marked from the server's flag, the private
// contract's words ("Situation n°", "Client", no payment clock), "Créer le marché" on a won tender, "Créer la
// facture" with the PIN (the same clientEventId after the step-up), the payments list (interest, or "Taux du
// trimestre manquant"), and no money computed in the page (an answer whose net is not ttc - retenue shows as given).
import { contractsHoldbackRelease, decomptesCreateInvoice, decomptesGet, decomptesPropose, mePermissions, type OpInput, type OpOutput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS, visibleMenu } from '../../registry';
import { MARCHES } from '../app';
import { CONTRACT_CODES, contractId, contractsServer, decompteId, WON_TENDER_ID, type ContractsOptions, type ContractsServer } from '../contract-fixtures';
import { attachementButtons, contractButtons, decompteButtons, decompteNoKey, interestCell, parseBp, parseLineQty, parsePerMille, partyKey, paymentState, qtyCum, qtyText, termsChanges, termsDraft } from '../contract-logic';
import { CCAG_T } from '../contract-fixtures';
import { ContractGuaranteesPanel } from '../contract-panels';
import type { Contract } from '../contract-logic';
import { marchesServer, type MarchesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
type Role = keyof typeof CONTRACT_CODES;
const flat = (s: string | null | undefined) => (s ?? '').replace(/\s/g, ' ');
const money = (c: number) => flat(formatMoney(c));
const noRawKeys = () => expect(document.body.textContent ?? '').not.toMatch(/marches:/);

function renderAt(path: string, opts: { role?: Role; first?: FixtureEntry[]; server?: ContractsOptions; mp?: MarchesServer; cs?: ContractsServer } = {}) {
  const codes = CONTRACT_CODES[opts.role ?? 'owner'];
  const mp = opts.mp ?? marchesServer({ codes });
  const cs = opts.cs ?? contractsServer(mp, { codes, ...opts.server });
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...mp.entries, ...cs.entries, ...chatterServer().entries], {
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

describe('menus by right', () => {
  it('Marchés, Décomptes, Paiements are live with contracts.view; hidden without it', () => {
    const withCodes = JSON.stringify(visibleMenu(MARCHES, new Set(CONTRACT_CODES.owner)));
    for (const live of ['"contrats"', '"decomptes"', '"paiements"']) expect(withCodes).toContain(live);
    const checker = JSON.stringify(visibleMenu(MARCHES, new Set(CONTRACT_CODES.checker)));
    expect(checker).toContain('"decomptes"');
    const without = JSON.stringify(visibleMenu(MARCHES, new Set(CONTRACT_CODES.noContracts)));
    for (const hidden of ['"contrats"', '"decomptes"', '"paiements"']) expect(without).not.toContain(hidden);
    // the attachement form has no menu entry
    expect(withCodes).not.toContain('"attachements"');
  });
});

describe('rules (pure)', () => {
  it('private contracts: "Situation n°" and "Client"; the clock only on public ones', () => {
    expect(partyKey('public')).toBe('party.public');
    expect(partyKey('private')).toBe('party.private');
    expect(decompteNoKey('private')).toBe('decompte.noPrivate');
    expect(interestCell({ clientKind: 'private', interestCentimes: 500, missingQuarters: [] })).toEqual({ kind: 'none' });
    expect(interestCell({ clientKind: 'public', interestCentimes: null, missingQuarters: ['2026-Q4'] })).toEqual({ kind: 'missing', quarters: ['2026-Q4'] });
    expect(interestCell({ clientKind: 'public', interestCentimes: 25_304, missingQuarters: [] })).toEqual({ kind: 'amount', centimes: 25_304 });
    expect(paymentState({ paidOn: null, daysLate: 3 })).toBe('late');
    expect(paymentState({ paidOn: '2026-04-19', daysLate: 30 })).toBe('paid');
  });

  it('buttons follow status and rights', () => {
    expect(contractButtons({ status: 'notifie', termsCheckState: 'none', canManage: true })).toEqual(['requestTermsCheck', 'resilie']);
    expect(contractButtons({ status: 'en_cours', termsCheckState: 'approved', canManage: true })).toEqual(['newDecompte', 'resilie']);
    expect(contractButtons({ status: 'en_cours', termsCheckState: 'none', canManage: false })).toEqual([]);
    // as the real read: canEdit only while brouillon (BTP-001: the later buttons follow canManage)
    const d = { checkState: 'none' as const, canEdit: false, canManage: true, canPost: true, clientKind: 'public' as const };
    expect(decompteButtons({ ...d, status: 'brouillon', canEdit: true })).toEqual(['propose']);
    expect(decompteButtons({ ...d, status: 'propose' })).toEqual(['recordApproved']);
    expect(decompteButtons({ ...d, status: 'approuve' })).toEqual(['recordApproved', 'requestCheck']);
    expect(decompteButtons({ ...d, status: 'approuve', checkState: 'approved' })).toEqual(['recordApproved', 'createInvoice']);
    expect(decompteButtons({ ...d, status: 'approuve', checkState: 'approved', canPost: false })).toEqual(['recordApproved']);
    expect(decompteButtons({ ...d, status: 'facture' })).toEqual(['clock']);
    expect(decompteButtons({ ...d, status: 'facture', clientKind: 'private' })).toEqual([]);
    // without contracts.manage nothing after "Proposer"
    expect(decompteButtons({ ...d, status: 'propose', canManage: false })).toEqual([]);
    expect(attachementButtons({ status: 'brouillon', canEdit: true }, true)).toEqual(['file']);
    expect(attachementButtons({ status: 'remis', canEdit: false }, true)).toEqual(['accept']);
    expect(attachementButtons({ status: 'remis', canEdit: false }, false)).toEqual([]);
  });

  it('typed rates and quantities (digits only, no money arithmetic)', () => {
    expect(parseBp('10')).toBe(1000);
    expect(parseBp('7,5 %')).toBe(750);
    expect(parseBp('')).toBeNull();
    expect(parseBp('dix')).toBe('invalid');
    expect(parsePerMille('1')).toBe(1000);
    expect(parsePerMille('0,5')).toBe(500);
    expect(parseLineQty('12,5')).toBe(12.5);
    expect(parseLineQty('')).toBe(0);
    expect(parseLineQty('', false)).toBeNull();
    expect(parseLineQty('-1')).toBe('invalid');
    expect(parseLineQty('1,2345')).toBe('invalid');
    expect(qtyCum(0.1, 0.2)).toBe(0.3);
    expect(qtyText(1000)).toBe('1000');
    expect(qtyText(12.5)).toBe('12,5');
    // the terms draft round-trips; only what changed goes to contracts.update_terms
    const d = termsDraft(CCAG_T);
    expect(d.retenueBp).toBe('10');
    expect(d.penaltyPerDay).toBe('1');
    expect(termsChanges(d, CCAG_T)).toEqual({});
    expect(termsChanges({ ...d, retenueCapBp: '6', penaltyPerDay: '' }, CCAG_T)).toEqual({ retenueCapBp: 600, penaltyPerDayMillionths: null });
  });
});

describe("BTP-014 the contract's Cautions tab", () => {
  const definitive = (mp: MarchesServer) =>
    mp.guarantees.push({ id: '00000000-0000-4000-8000-0000000b7014', tenderId: null, contractId: contractId(1), contractNumber: 'M-001', contractTenderId: null, lotId: null, kind: 'definitive', form: 'caution_bancaire', bank: 'Banque Contrat', reference: 'CD-001', amountCentimes: 1_044_000, amountReason: null, issuedOn: null, expectedReleaseOn: null, releaseAskedOn: null, releasedOn: null, calledOn: null, status: 'a_constituer', createdAt: '2026-11-19T09:00:00.000Z', documentId: null, callNote: null, rev: 1, checkRev: null, checkWaiting: false });

  it("lists the contract's own guarantees (by contractId), count and rows agree", async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    definitive(mp);
    const { user, calls } = renderAt(`/a/marches/contrats/${contractId(1)}`, { mp });
    await user.click(await screen.findByRole('tab', { name: 'Cautions' }, { timeout: 15_000 }));
    const table = await screen.findByRole('table', { name: 'Cautions' });
    expect(within(table).getByText('Banque Contrat')).toBeInTheDocument();
    expect(screen.getByText('1 caution pour ce marché.')).toBeInTheDocument();
    expect(calls('guarantees.list').at(-1)!.input).toMatchObject({ contractId: contractId(1), tenderId: null });
  });

  it('without tenders.view: nothing asked, a plain line instead of a 403 panel', async () => {
    // the Marchés app shell itself needs tenders.view today, so the tab is drawn on its own with contracts.view only
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp, { codes: CONTRACT_CODES.owner });
    const get = cs.entries.find((e) => e.op.name === 'contracts.get')!;
    const rec = (get.answer({ contractId: contractId(1) }).body as { data: Contract }).data;
    const transport = fixtureTransport([fixture(mePermissions, [...CONTRACT_CODES.contractsOnly]), ...companyServer(), ...mp.entries, ...cs.entries], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    });
    const router = createMemoryRouter([{ path: '/', element: <ContractGuaranteesPanel rec={rec} /> }], { initialEntries: ['/'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider apps={APPS} views={VIEWS}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    expect(await screen.findByText(/Le détail des cautions demande le droit de voir les appels d'offres/)).toBeInTheDocument();
    expect(transport.calls.filter((c) => c.name === 'guarantees.list')).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/caution pour ce marché/)).toBeNull();
  });
});

describe('M-MP-20 / 21 contracts', () => {
  it('list: the server amounts; the form: statusbar, smart buttons, tabs, the terms', async () => {
    const { user } = renderAt('/a/marches/contrats');
    const row = (await screen.findByRole('cell', { name: 'M-001' }, { timeout: 15_000 })).closest('tr')!;
    expect(flat(row.textContent)).toContain(money(34_800_000));
    expect(flat(row.textContent)).toContain(money(9_600_000));
    await user.click(within(row).getByRole('cell', { name: 'M-001' }));
    await screen.findByRole('tab', { name: 'Conditions' });
    for (const s of ['Notifié', 'En cours', 'Réception provisoire', 'Réception définitive', 'Soldé']) expect(screen.getAllByText(s).length).toBeGreaterThan(0);
    for (const t of ['Bordereau', 'Ordres de service', 'Attachements', 'Décomptes', 'Avenants', 'Cautions', 'Réceptions', 'Paiements']) expect(screen.getByRole('tab', { name: t })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Décomptes\s*2/ })).toHaveAttribute('href', `/a/marches/decomptes?contract=${contractId(1)}`);
    expect(screen.getByRole('link', { name: /Factures\s*1/ })).toBeInTheDocument();
    expect(within(screen.getByRole('main')).getByRole('link', { name: /Projet/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Cautions\s*1/ })).toBeInTheDocument();
    expect((screen.getByLabelText('Retenue de garantie') as HTMLInputElement).value).toBe('10');
    expect((screen.getByLabelText('Pénalité de retard') as HTMLInputElement).value).toBe('1');
    // Bordereau: planned / done / % from contract_lines.list, the initial amounts from contracts.get
    await user.click(screen.getByRole('tab', { name: 'Bordereau' }));
    const bpu = await screen.findByRole('table', { name: 'Bordereau' });
    const beton = within(bpu).getByRole('cell', { name: 'Béton' }).closest('tr')!;
    expect(flat(beton.textContent)).toContain('150');
    expect(flat(beton.textContent)).toContain('75 %');
    expect(flat(bpu.textContent)).toContain(money(29_000_000));
    noRawKeys();
  });

  it('the terms check is asked from the form; Paiements tab of a private contract has no clock', async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp);
    cs.contracts[0]!.termsCheckRev = null;
    const { user, calls } = renderAt(`/a/marches/contrats/${contractId(1)}`, { mp, cs });
    await screen.findByText(/Conditions du marché pas encore vérifiées/, undefined, { timeout: 15_000 });
    await user.click(screen.getByRole('button', { name: 'Demander la vérification' }));
    await screen.findByText('Conditions en attente du Vérificateur.');
    expect(calls('contracts.request_terms_check')[0]!.input).toEqual({ contractId: contractId(1) });
  });

  it('private contract: Situations, "Client", no payment clock', async () => {
    const { user } = renderAt(`/a/marches/contrats/${contractId(3)}`);
    expect(await screen.findByRole('link', { name: /Situations\s*1/ }, { timeout: 15_000 })).toBeInTheDocument();
    expect(screen.getByText('Privé — Client')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Paiements' }));
    await screen.findByText(/Marché privé : pas de délai légal/);
    expect(screen.queryByRole('table', { name: 'Paiements' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Décomptes' }));
    expect(await screen.findByRole('link', { name: 'Situation n° 1' })).toBeInTheDocument();
  });

  it('"Créer le marché" on a won tender: create_from_tender with one event, then the contract form', async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp, { withWonTender: true });
    const { user, router, calls } = renderAt(`/a/marches/appels-offres/${WON_TENDER_ID}`, { mp, cs });
    await user.click(await screen.findByRole('button', { name: 'Créer le marché' }, { timeout: 15_000 }));
    const d = await screen.findByRole('dialog', { name: 'Créer le marché' });
    await user.type(within(d).getByLabelText('N° du marché'), 'M-2026/14');
    await user.type(within(d).getByLabelText('Approbation notifiée le'), '05/01/2026');
    await user.type(within(d).getByLabelText("Délai d'exécution"), '90');
    await user.click(within(d).getByRole('button', { name: 'Créer le marché' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/marches\/contrats\/[0-9a-f-]{36}$/));
    expect(calls('contracts.create_from_tender')[0]!.input).toEqual({ clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), tenderId: WON_TENDER_ID, number: 'M-2026/14', approvalNotifiedOn: '2026-01-05', executionDays: 90, termSet: null });
    await screen.findByRole('tab', { name: 'Conditions' });
    // the initial amount of the frozen lines is the server's: 348 000,00 DH TTC
    expect(flat(document.body.textContent)).toContain(money(34_800_000));
    // the prepared definitive caution: 3 % rounded up to the dirham
    expect(mp.guarantees.at(-1)).toMatchObject({ kind: 'definitive', amountCentimes: 1_044_000, status: 'a_constituer' });
  });

  it('without contracts.manage there is no "Créer le marché"', async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.checker });
    contractsServer(mp, { withWonTender: true, codes: CONTRACT_CODES.checker });
    renderAt(`/a/marches/appels-offres/${WON_TENDER_ID}`, { mp, role: 'checker' });
    await screen.findAllByText('AO 03/2026', undefined, { timeout: 15_000 });
    await screen.findByRole('button', { name: 'Imprimer le bordereau' }, { timeout: 15_000 });
    expect(screen.queryByRole('button', { name: 'Créer le marché' })).toBeNull();
  });
});

describe('M-MP-31 décompte', () => {
  it('D2 of the worked example: retenue capped (plafond atteint), net cumulative and period from the server', async () => {
    renderAt(`/a/marches/decomptes/${decompteId(504)}`);
    const totals = await screen.findByRole('table', { name: 'Totaux' }, { timeout: 15_000 });
    const retenue = within(totals).getByText('Retenue de garantie (−)').closest('tr')!;
    expect(within(retenue).getByText('plafond atteint')).toBeInTheDocument();
    expect(flat(retenue.textContent)).toContain(money(2_436_000));
    expect(flat(retenue.textContent)).toContain(money(1_476_000));
    const net = within(totals).getByText('Net à payer').closest('tr')!;
    expect(flat(net.textContent)).toContain(money(25_164_000));
    expect(flat(net.textContent)).toContain(money(16_524_000));
    expect(screen.getAllByText('Maître d\'ouvrage').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Décompte n° 2 — M-001').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Créer la facture' })).toBeInTheDocument();
    noRawKeys();
  });

  it('gap rows are marked from the server flag only', async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp);
    const d2 = cs.decomptes.find((d) => d.number === 2 && d.contractId === contractId(1))!;
    const beton = [...d2.qty.keys()][1]!;
    cs.setBuyerQty(d2.id, beton, 145);
    renderAt(`/a/marches/decomptes/${d2.id}`, { mp, cs });
    const lines = await screen.findByRole('table', { name: 'Lignes du décompte' }, { timeout: 15_000 });
    const row = within(lines).getByRole('cell', { name: 'Béton' }).closest('tr')!;
    expect(row).toHaveAttribute('data-gap', 'true');
    expect(within(row).getByText('Écart')).toBeInTheDocument();
    const other = within(lines).getByRole('cell', { name: 'Terrassement' }).closest('tr')!;
    expect(other).not.toHaveAttribute('data-gap');
    // the typed net no longer matches the buyer's recorded figures (server's buyerNetMatches)
    expect(screen.getByText('Le net approuvé saisi ne correspond pas aux chiffres enregistrés.')).toBeInTheDocument();
  });

  it('no money computed in the page: an answer whose net is not TTC - retenue is shown as given', async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp);
    const real = (cs.entries.find((e) => e.op === decomptesGet)!.answer({ decompteId: decompteId(504) }).body as { data: NonNullable<OpOutput<typeof decomptesGet>> }).data;
    const odd = { ...real, ours: { ...real.ours, cumulative: { ...real.ours.cumulative, net: 123 } }, lines: real.lines.map((l, i) => (i === 0 ? { ...l, htOurs: 7, gap: false } : l)) };
    renderAt(`/a/marches/decomptes/${decompteId(504)}`, { mp, cs, first: [fixture(decomptesGet, odd)] });
    const totals = await screen.findByRole('table', { name: 'Totaux' }, { timeout: 15_000 });
    const net = within(totals).getByText('Net à payer').closest('tr')!;
    // our cumulative cell shows the answer's 1,23 DH, not TTC - retenue (251 640,00 DH stays on the buyer's side only)
    const ours = net.querySelectorAll('td')[0]!;
    expect(flat(ours.textContent)).toBe(money(123));
    const lines = screen.getByRole('table', { name: 'Lignes du décompte' });
    expect(flat(within(lines).getByRole('cell', { name: 'Terrassement' }).closest('tr')!.textContent)).toContain(money(7));
  });

  it('"Créer la facture": no PIN since the 2026-12-04 reduction (a DRAFT invoice); one call; the invoice button appears', async () => {
    const { user, calls } = renderAt(`/a/marches/decomptes/${decompteId(504)}`);
    await user.click(await screen.findByRole('button', { name: 'Créer la facture' }, { timeout: 15_000 }));
    const d = await screen.findByRole('dialog', { name: 'Créer la facture du décompte' });
    expect(within(d).getByText(/retenue de garantie \(3423\).*RAS de TVA sur attestation \(art\. 117/)).toBeInTheDocument();
    // the period figures are the server's (buyer side): 150 000,00 HT, 180 000,00 TTC
    expect(flat(d.textContent)).toContain(money(15_000_000));
    expect(flat(d.textContent)).toContain(money(18_000_000));
    expect(within(d).queryByText(/code PIN/)).toBeNull();
    await user.click(within(d).getByRole('button', { name: 'Créer la facture' }));
    await screen.findByText('Facture en brouillon créée.');
    expect(screen.queryByLabelText(/^Code PIN/)).toBeNull();
    const sent = calls(decomptesCreateInvoice.name).map((c) => c.input as OpInput<typeof decomptesCreateInvoice>);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), decompteId: decompteId(504), invoiceDate: null });
    expect(await screen.findByRole('link', { name: /Facture\s*1/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Créer la facture' })).toBeNull();
  });

  it('a refused PIN is still said plainly if a server ever asks it (the generic 401 path); nothing is written', async () => {
    const { user, calls } = renderAt(`/a/marches/decomptes/${decompteId(504)}`, { first: [failure(decomptesCreateInvoice, 401, 'pin_required')] });
    await user.click(await screen.findByRole('button', { name: 'Créer la facture' }, { timeout: 15_000 }));
    const d = await screen.findByRole('dialog', { name: 'Créer la facture du décompte' });
    await user.click(within(d).getByRole('button', { name: 'Créer la facture' }));
    await screen.findByLabelText(/^Code PIN/);
    await user.click(screen.getAllByRole('button', { name: 'Annuler' }).at(-1)!);
    await screen.findByText("Code PIN non confirmé : rien n'a été enregistré. Recommencez et saisissez le code.");
    expect(calls(decomptesCreateInvoice.name)).toHaveLength(1);
  });

  it('private: "Situation n°" and "Client" columns; the approved figures dialog speaks of the client', async () => {
    const { user } = renderAt(`/a/marches/decomptes/${decompteId(508)}`);
    expect((await screen.findAllByText('Situation n° 1 — P-001', undefined, { timeout: 15_000 })).length).toBeGreaterThan(0);
    const lines = screen.getByRole('table', { name: 'Lignes du décompte' });
    expect(within(lines).getByText('Client')).toBeInTheDocument();
    expect(within(lines).queryByText("Maître d'ouvrage")).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Saisir les chiffres approuvés' }));
    expect(await screen.findByRole('dialog', { name: 'Chiffres approuvés par le Client' })).toBeInTheDocument();
  });

  it('Proposer refused with vat_rate_retired (review of PR #61, S2): the décompte says what to do (Conditions / support)', async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp);
    const d2 = cs.decomptes.find((d) => d.id === decompteId(504))!;
    d2.status = 'brouillon';
    const { user } = renderAt(`/a/marches/decomptes/${d2.id}`, { mp, cs, first: [failure(decomptesPropose, 400, 'vat_rate_retired')] });
    await screen.findByLabelText('Notre quantité cumulée — Béton', undefined, { timeout: 15_000 });
    await user.click(await screen.findByRole('button', { name: 'Proposer' }, { timeout: 15_000 }));
    const ask = await screen.findByRole('dialog', { name: 'Proposer ce décompte ?' });
    await user.click(within(ask).getAllByRole('button').find((b) => /Proposer|Confirmer/.test(b.textContent ?? ''))!);
    expect(await screen.findByText(/changez-le dans l'onglet Conditions.*contactez le support Mosaid/)).toBeInTheDocument();
  });

  it('a brouillon: our quantities saved with decomptes.save (ours only); a lower cumulative is refused', async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp);
    // D2 back to brouillon to edit it
    const d2 = cs.decomptes.find((d) => d.id === decompteId(504))!;
    d2.status = 'brouillon';
    const { user, calls } = renderAt(`/a/marches/decomptes/${d2.id}`, { mp, cs });
    const ours = await screen.findByLabelText('Notre quantité cumulée — Béton', undefined, { timeout: 15_000 });
    await user.clear(ours);
    await user.type(ours, '40');
    await user.click(screen.getByRole('button', { name: 'Enregistrer les quantités' }));
    await screen.findByText('Une quantité cumulée est inférieure à celle du décompte précédent.');
    await user.clear(screen.getByLabelText('Notre quantité cumulée — Béton'));
    await user.type(screen.getByLabelText('Notre quantité cumulée — Béton'), '160');
    expect(screen.queryByLabelText("Quantité cumulée (Maître d'ouvrage) — Béton")).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Enregistrer les quantités' }));
    await waitFor(() => expect(calls('decomptes.save')).toHaveLength(2));
    const sent = calls('decomptes.save')[1]!.input as { lines: unknown[] };
    expect(sent.lines).toEqual([
      { priceLineId: expect.any(String), qtyCumOurs: 1000 },
      { priceLineId: expect.any(String), qtyCumOurs: 160 },
    ]);
  });

  it('"Saisir les chiffres approuvés": the buyer quantities and the printed net in one record_approved; a wrong net keeps nothing', async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp);
    const d2 = cs.decomptes.find((d) => d.id === decompteId(504))!;
    d2.status = 'propose';
    for (const [k, q] of d2.qty) d2.qty.set(k, { ours: q.ours, buyer: null });
    const { user, calls } = renderAt(`/a/marches/decomptes/${d2.id}`, { mp, cs });
    await user.click(await screen.findByRole('button', { name: 'Saisir les chiffres approuvés' }, { timeout: 15_000 }));
    const dlg = await screen.findByRole('dialog', { name: "Chiffres approuvés par le Maître d'ouvrage" });
    // 2026-12-18 info sweep: what to copy stays written; what Mosaid does with it is behind the "i"
    expect(within(dlg).getByText(/Recopiez les quantités cumulées, la date et le net cumulé du décompte approuvé/)).toBeVisible();
    await user.click(within(dlg).getByRole('button', { name: "Information : Chiffres approuvés par le Maître d'ouvrage" }));
    expect(within(dlg).getByText('Mosaid calcule les montants et compare le net.')).toBeVisible();
    await user.click(within(dlg).getByRole('button', { name: "Information : Chiffres approuvés par le Maître d'ouvrage" }));
    const beton = within(dlg).getByLabelText("Quantité cumulée (Maître d'ouvrage) — Béton");
    expect((beton as HTMLInputElement).value).toBe('150');
    await user.clear(beton);
    await user.type(beton, '145');
    await user.clear(within(dlg).getByLabelText('Approuvé le'));
    await user.type(within(dlg).getByLabelText('Approuvé le'), '12/05/2026');
    await user.type(within(dlg).getByLabelText('Net cumulé imprimé'), '251 640,00');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    // 145 m3 of concrete: the buyer's net is not 251 640,00 -> refused, nothing kept
    await within(dlg).findByText(/rien n'a été enregistré/);
    expect(cs.decomptes.find((d) => d.id === d2.id)!.status).toBe('propose');
    expect(calls('decomptes.record_approved')[0]!.input).toEqual({
      decompteId: d2.id,
      approvedOn: '2026-05-12',
      buyerNetCumCentimes: 25_164_000,
      buyerDocumentId: null,
      lines: [
        { priceLineId: expect.any(String), qtyCumBuyer: 1000 },
        { priceLineId: expect.any(String), qtyCumBuyer: 145 },
      ],
    });
    await user.clear(within(dlg).getByLabelText("Quantité cumulée (Maître d'ouvrage) — Béton"));
    await user.type(within(dlg).getByLabelText("Quantité cumulée (Maître d'ouvrage) — Béton"), '150');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Chiffres approuvés enregistrés.');
    expect(cs.decomptes.find((d) => d.id === d2.id)!.status).toBe('approuve');
  });
});

describe('M-MP-50 payments', () => {
  it('releases a holdback from Paiements with the confirmed amount and PIN, then reloads the balance', async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp);
    const holdback = cs.holdbacks[0]!;
    const { user, calls } = renderAt('/a/marches/paiements', { mp, cs, first: [
      failure(contractsHoldbackRelease, 401, 'pin_required'),
      fixture(contractsHoldbackRelease, (input) => {
        holdback.releasedOn = input.releasedOn;
        return { id: holdback.id };
      }),
    ] });
    const table = await screen.findByRole('table', { name: 'Retenues sur factures' }, { timeout: 15_000 });
    const release = within(table).getByRole('button', { name: 'Libérer' });
    await user.click(release);
    const dialog = await screen.findByRole('dialog', { name: 'Libérer la retenue de garantie' });
    expect(flat(dialog.textContent)).toContain(money(960_000));
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(calls(contractsHoldbackRelease.name)).toHaveLength(0);

    await user.click(release);
    const confirmation = await screen.findByRole('dialog', { name: 'Libérer la retenue de garantie' });
    await user.type(within(confirmation).getByLabelText('Date de libération'), '01/05/2026');
    await user.click(within(confirmation).getByRole('button', { name: 'Libérer' }));
    await user.type(await screen.findByLabelText(/^Code PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'Valider' }));

    expect(await screen.findByText('Retenue de garantie libérée.')).toBeInTheDocument();
    const sent = calls(contractsHoldbackRelease.name);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.input).toEqual({ clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), holdbackId: holdback.id, releasedOn: '2026-05-01' });
    expect(sent[1]!.input).toEqual(sent[0]!.input);
    expect(calls('holdbacks.list').length).toBeGreaterThan(1);
    const updated = screen.getByRole('table', { name: 'Retenues sur factures' });
    expect(within(updated).getByText('01/05/2026')).toBeInTheDocument();
    expect(within(updated).queryByRole('button', { name: 'Libérer' })).toBeNull();
    expect(flat(screen.getByText('Retenues non libérées :', { exact: false }).textContent)).toContain(money(0));
  });

  it.each(['owner', 'checker'] as const)('shows release only on eligible holdbacks in the contract tab for %s', async (role) => {
    const codes = CONTRACT_CODES[role];
    const mp = marchesServer({ codes });
    const cs = contractsServer(mp, { codes });
    const holdback = cs.holdbacks[0]!;
    cs.holdbacks.push(
      { ...holdback, id: crypto.randomUUID(), kind: 'penalite' },
      { ...holdback, id: crypto.randomUUID(), amountCentimes: 0 },
      { ...holdback, id: crypto.randomUUID(), releasedOn: '2026-05-01' },
      { ...holdback, id: crypto.randomUUID(), invoiceNumber: null },
    );
    const { user } = renderAt(`/a/marches/contrats/${contractId(1)}`, { mp, cs, role });
    await user.click(await screen.findByRole('tab', { name: 'Paiements' }, { timeout: 15_000 }));
    const table = await screen.findByRole('table', { name: 'Retenues sur factures' });
    expect(within(table).getAllByRole('row')).toHaveLength(6);
    expect(within(table).queryAllByRole('button', { name: 'Libérer' })).toHaveLength(role === 'owner' ? 1 : 0);
  });

  it('explains an already released holdback and reloads that row without resubmitting', async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp);
    const holdback = cs.holdbacks[0]!;
    const { user, calls } = renderAt('/a/marches/paiements', { mp, cs, first: [{
      op: contractsHoldbackRelease,
      answer: () => {
        holdback.releasedOn = '2026-05-04';
        return { status: 409, body: { code: 'already_decided' } };
      },
    }] });
    const table = await screen.findByRole('table', { name: 'Retenues sur factures' }, { timeout: 15_000 });
    await user.click(within(table).getByRole('button', { name: 'Libérer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Libérer la retenue de garantie' });
    await user.type(within(dialog).getByLabelText('Date de libération'), '01/05/2026');
    await user.click(within(dialog).getByRole('button', { name: 'Libérer' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Cette retenue a déjà été libérée.');
    expect(await within(table).findByText('04/05/2026')).toBeInTheDocument();
    expect(within(table).queryByRole('button', { name: 'Libérer' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Libérer' })).toBeDisabled();
    expect(calls(contractsHoldbackRelease.name)).toHaveLength(1);
  });

  it('interest of D1 (25 304 c) from the server; the missing quarter said in words', async () => {
    renderAt('/a/marches/paiements');
    const table = await screen.findByRole('table', { name: 'Paiements' }, { timeout: 15_000 });
    const m1 = within(table).getByRole('link', { name: 'M-001' }).closest('tr')!;
    expect(flat(m1.textContent)).toContain(money(25_304));
    expect(flat(m1.textContent)).toContain('30');
    expect(within(m1).getByText('Payé')).toBeInTheDocument();
    const m2 = within(table).getByRole('link', { name: 'M-002' }).closest('tr')!;
    expect(within(m2).getByText('Taux manquant')).toHaveAttribute('title', 'Taux du trimestre manquant : 2026-Q4');
    expect(within(m2).getByText('En retard')).toBeInTheDocument();
    // holdbacks apart: D1's retenue 9 600,00 DH
    const hb = screen.getByRole('table', { name: 'Retenues sur factures' });
    expect(flat(hb.textContent)).toContain(money(960_000));
    noRawKeys();
  });
});

describe('M-MP-30 attachement', () => {
  it('new attachement from the contract, quantities of the period, Déposer then Accepter', async () => {
    const { user, router, calls } = renderAt(`/a/marches/contrats/${contractId(2)}`);
    await user.click(await screen.findByRole('tab', { name: 'Attachements' }, { timeout: 15_000 }));
    await user.click(await screen.findByRole('button', { name: 'Nouvel attachement' }));
    const d = await screen.findByRole('dialog', { name: 'Nouvel attachement' });
    await user.type(within(d).getByLabelText('Du'), '01/08/2026');
    await user.type(within(d).getByLabelText('Au'), '31/08/2026');
    await user.click(within(d).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/marches\/attachements\/[0-9a-f-]{36}$/));
    const qty = await screen.findByLabelText('Quantité de la période — Pavés');
    await user.type(qty, '50');
    // the cumulative of the line (quantities only): 0 earlier + 50
    expect(qty.closest('tr')!.lastElementChild!.textContent).toBe('50');
    await user.click(screen.getByRole('button', { name: 'Enregistrer les quantités' }));
    await waitFor(() => expect(calls('attachements.save')).toHaveLength(2));
    expect((calls('attachements.save')[1]!.input as { lines: unknown }).lines).toEqual([{ priceLineId: expect.any(String), qtyPeriod: 50 }]);
    await user.click(screen.getByRole('button', { name: 'Déposer' }));
    await user.click(within(await screen.findByRole('dialog', { name: "Déposer l'attachement ?" })).getByRole('button', { name: 'Confirmer' }));
    await user.click(await screen.findByRole('button', { name: 'Accepter' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Attachement accepté ?' })).getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByRole('button', { name: 'Créer le décompte' })).toBeInTheDocument();
  });
});

describe('#97 avenant on non-revisable contract with null revisionVatRateBp', () => {
  it('zero-amount time-extension succeeds without a VAT rate; amount-changing avenant requires and sends chosen vatRateBp; no empty rate hint', async () => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp);
    cs.contracts[0]!.terms = { ...cs.contracts[0]!.terms, revisable: false, revisionVatRateBp: null };
    const { user, calls } = renderAt(`/a/marches/contrats/${contractId(1)}`, { mp, cs });
    await user.click(await screen.findByRole('tab', { name: 'Avenants' }, { timeout: 15_000 }));

    // 1) zero-amount time-extension avenant: no VAT rate required, no broken "()" hint.
    await user.click(await screen.findByRole('button', { name: 'Ajouter un avenant' }));
    const dlg1 = await screen.findByRole('dialog', { name: 'Ajouter un avenant' });
    expect(dlg1.textContent).not.toContain('()');
    expect(within(dlg1).getByText(/pas de taux de révision/)).toBeInTheDocument();
    await user.type(within(dlg1).getByLabelText('Objet'), 'Prolongation 30 jours');
    await user.clear(within(dlg1).getByLabelText('Variation du délai (jours)'));
    await user.type(within(dlg1).getByLabelText('Variation du délai (jours)'), '30');
    await user.click(within(dlg1).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('amendments.save')).toHaveLength(1));
    expect(calls('amendments.save')[0]!.input).toMatchObject({
      contractId: contractId(1),
      fields: { reason: 'Prolongation 30 jours', amountChangeHtCentimes: 0, daysChange: 30, status: 'projet' },
    });
    expect((calls('amendments.save')[0]!.input as { fields: Record<string, unknown> }).fields.vatRateBp).toBeUndefined();
    const tbl = await screen.findByRole('table', { name: 'Avenants' });
    expect(within(tbl).getByText('Prolongation 30 jours')).toBeInTheDocument();

    // 2) Amount-changing avenant: blocked client-side until a VAT rate is picked, then sends vatRateBp.
    await user.click(screen.getByRole('button', { name: 'Ajouter un avenant' }));
    const dlg2 = await screen.findByRole('dialog', { name: 'Ajouter un avenant' });
    await user.type(within(dlg2).getByLabelText('Objet'), 'Travaux complémentaires');
    await user.type(within(dlg2).getByLabelText('Variation HT'), '10 000');
    await user.click(within(dlg2).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dlg2).findByText(/Choisissez un taux de TVA/)).toBeInTheDocument();
    expect(calls('amendments.save')).toHaveLength(1);
    const vatSelect = within(dlg2).getByLabelText('Taux de TVA');
    await waitFor(() => expect(within(vatSelect).getByRole('option', { name: 'TVA 10 %' })).toBeInTheDocument());
    await user.selectOptions(vatSelect, '1000');
    await user.click(within(dlg2).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('amendments.save')).toHaveLength(2));
    expect(calls('amendments.save')[1]!.input).toMatchObject({
      contractId: contractId(1),
      fields: { reason: 'Travaux complémentaires', amountChangeHtCentimes: 1_000_000, vatRateBp: 1000, daysChange: 0, status: 'projet' },
    });
    expect(flat((await screen.findByRole('table', { name: 'Avenants' })).textContent)).toContain(money(1_100_000));
    noRawKeys();
  });

  it('contract with revisionVatRateBp keeps default rate (omits vatRateBp) and allows overriding it', async () => {
    const { user, calls } = renderAt(`/a/marches/contrats/${contractId(1)}`);
    await user.click(await screen.findByRole('tab', { name: 'Avenants' }, { timeout: 15_000 }));

    // Default: uses contract revision rate (20 %), omits vatRateBp.
    await user.click(await screen.findByRole('button', { name: 'Ajouter un avenant' }));
    const dlg1 = await screen.findByRole('dialog', { name: 'Ajouter un avenant' });
    expect(within(dlg1).getByText(/taux de la révision \(20 %\)/)).toBeInTheDocument();
    await user.type(within(dlg1).getByLabelText('Objet'), 'Ajout standard');
    await user.type(within(dlg1).getByLabelText('Variation HT'), '5 000');
    await user.click(within(dlg1).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('amendments.save')).toHaveLength(1));
    expect((calls('amendments.save')[0]!.input as { fields: Record<string, unknown> }).fields.vatRateBp).toBeUndefined();

    // Override: user picks TVA 10 % -> sends vatRateBp: 1000.
    await user.click(screen.getByRole('button', { name: 'Ajouter un avenant' }));
    const dlg2 = await screen.findByRole('dialog', { name: 'Ajouter un avenant' });
    await user.type(within(dlg2).getByLabelText('Objet'), 'Ajout à 10 %');
    await user.type(within(dlg2).getByLabelText('Variation HT'), '5 000');
    const vatSelect = within(dlg2).getByLabelText('Taux de TVA');
    await waitFor(() => expect(within(vatSelect).getByRole('option', { name: 'TVA 10 %' })).toBeInTheDocument());
    await user.selectOptions(vatSelect, '1000');
    await user.click(within(dlg2).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('amendments.save')).toHaveLength(2));
    expect(calls('amendments.save')[1]!.input).toMatchObject({
      fields: { reason: 'Ajout à 10 %', amountChangeHtCentimes: 500_000, vatRateBp: 1000 },
    });
    noRawKeys();
  });
});
