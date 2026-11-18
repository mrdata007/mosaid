// W10a Marchés publics (win half): the tile and menus by right, Casablanca wall-clock text (never converted), the
// J-n chip from the server, the pasted bordereau (preview, all or nothing), the "prêt à déposer ?" list from the
// reads (caution vérifiée included), the buttons per role, the event-id rule of tenders.create, the board (columns
// per stage, a drop on a closed stage goes back), the form by role (ventes: no Go / Déposé, no cost column, no
// estimate request; the Checker edits nothing), the 14,17 foot from tender_lines.list, filing with the PIN, the
// late filing (time + note + receipt all required) and the lost dialog.
import { mePermissions, tendersCreate, tendersList, tendersMarkLost, tendersMarkSubmitted, tendersSetStage, tenderLinesImport, type OpInput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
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
import { APPS, visibleApps, visibleMenu } from '../../registry';
import { MARCHES } from '../app';
import { TenderEvent, withTenderEvent } from '../events';
import { guaranteeId, lotId, marchesServer, ROLE_CODES, tenderId, type MarchesOptions, type MarchesServer } from '../fixtures';
import { allReady, cautionsAsked, chipWords, deadlinePassed, dropRefusal, importFields, localText, noteOk, parseLocalText, parsePasted, readiness, tenderButtons } from '../logic';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

type Role = keyof typeof ROLE_CODES;
const flat = (s: string | null | undefined) => (s ?? '').replace(/\s/g, ' ');

function renderAt(path: string, opts: { role?: Role; first?: FixtureEntry[]; server?: MarchesOptions; mp?: MarchesServer } = {}) {
  const codes = ROLE_CODES[opts.role ?? 'owner'];
  const mp = opts.mp ?? marchesServer({ codes, ...opts.server });
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...mp.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
    'POST /v1/files': (body: unknown) => {
      const q = new URLSearchParams((body as { query: string }).query);
      return { status: 200, body: { id: q.get('id'), mime: 'application/pdf', bytes: (body as { bytes: number }).bytes } };
    },
  });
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

const noRawKeys = () => expect(document.body.textContent ?? '').not.toMatch(/marches:/);

describe('Marchés app by right', () => {
  it('tenders.view opens the tile (ventes, Checker); achats has none; stubs only in the replica build', () => {
    expect(visibleApps([MARCHES], new Set(ROLE_CODES.ventes))).toHaveLength(1);
    expect(visibleApps([MARCHES], new Set(ROLE_CODES.checker))).toHaveLength(1);
    expect(visibleApps([MARCHES], new Set(ROLE_CODES.achats))).toHaveLength(0);
    const owner = JSON.stringify(visibleMenu(MARCHES, new Set(ROLE_CODES.owner)));
    for (const live of ['"appels-offres"', '"cautions"', '"echeances"', '"configuration"']) expect(owner).toContain(live);
    for (const stub of ['"avis"', '"contrats"', '"decomptes"', '"paiements"', '"analyse"']) expect(owner).not.toContain(stub);
    expect(JSON.stringify(visibleMenu(MARCHES, new Set(ROLE_CODES.owner), true))).toContain('"decomptes"');
    expect(JSON.stringify(visibleMenu(MARCHES, new Set(ROLE_CODES.checker)))).not.toContain('"configuration"');
  });
});

describe('times, chip, paste, gate (pure)', () => {
  it('Casablanca wall-clock text both ways, never converted', () => {
    expect(localText('2026-12-16T10:00')).toBe('16/12/2026 10:00');
    expect(localText(null)).toBe('');
    expect(parseLocalText('16/12/2026 10:00')).toBe('2026-12-16T10:00');
    expect(parseLocalText('1/2/2027 9h30')).toBe('2027-02-01T09:30');
    expect(parseLocalText('5-3-2027 8')).toBe('2027-03-05T08:00');
    expect(parseLocalText('2026-12-16T10:00')).toBe('2026-12-16T10:00');
    expect(parseLocalText('')).toBeNull();
    expect(parseLocalText('31/02/2027 10:00')).toBe('invalid');
    expect(parseLocalText('16/12/2026 24:00')).toBe('invalid');
    expect(parseLocalText('demain')).toBe('invalid');
  });

  it('J-n words come from the server number and colour; grey on an open bid = deadline passed', () => {
    expect(chipWords(12, 'green')).toEqual({ key: 'days', n: 12 });
    expect(chipWords(0, 'red')).toEqual({ key: 'today', n: 0 });
    expect(chipWords(-3, 'grey')).toEqual({ key: 'closed', n: 0 });
    expect(chipWords(null, null)).toBeNull();
    expect(deadlinePassed({ stage: 'preparation', deadlineChip: 'grey', submissionDeadline: '2026-11-18T09:00:00Z' })).toBe(true);
    expect(deadlinePassed({ stage: 'depose', deadlineChip: 'grey', submissionDeadline: '2026-11-18T09:00:00Z' })).toBe(false);
    expect(deadlinePassed({ stage: 'etude', deadlineChip: 'red', submissionDeadline: '2026-11-18T09:00:00Z' })).toBe(false);
    expect(noteOk('trop court')).toBe(true);
    expect(noteOk('court')).toBe(false);
    expect(noteOk('x'.repeat(501))).toBe(false);
  });

  it('drag only between the three open stages', () => {
    expect(dropRefusal('repere', 'preparation')).toBeNull();
    expect(dropRefusal('etude', 'depose')).toBe('closed_stage');
    expect(dropRefusal('depose', 'etude')).toBe('closed_stage');
  });

  it('pasted rows: header skipped, a section, French numbers, the default rate, a row rate; one bad row = no import', () => {
    const text = ['N°\tDésignation\tUnité\tQuantité\tPrix unitaire HT', '\tSérie 100 — Menuiserie', '101\tPorte isoplane\tU\t12\t1 250,50', '102\tPeinture\tm²\t3,5\t45\t10'].join('\n');
    const r = parsePasted(text, 2000);
    expect(r.errors).toEqual([]);
    expect(r.lines.map((l) => l.kind)).toEqual(['section', 'prix', 'prix']);
    expect(r.lines[1]).toMatchObject({ priceNo: '101', designation: 'Porte isoplane', unit: 'U', quantity: 12, unitPriceCentimes: 125050, vatRateBp: 2000 });
    expect(r.lines[2]).toMatchObject({ quantity: 3.5, unitPriceCentimes: 4500, vatRateBp: 1000 });
    expect(importFields(r.lines[0]!)).toEqual({ kind: 'section', designation: 'Série 100 — Menuiserie' });
    const bad = parsePasted('1\tPorte\tU\tdouze\t10\n2\t\tU\t1\t1', 2000);
    expect(bad.errors).toEqual([
      { row: 1, reason: 'quantity' },
      { row: 2, reason: 'designation' },
    ]);
  });

  it('"prêt à déposer ?" follows the reads: caution active AND vérifiée, bid vérifiée, each bid lot with lines', () => {
    const mp = marchesServer();
    const get = (id: string) => (mp.entries.find((e) => e.op.name === 'tenders.get')!.answer({ tenderId: id }).body as { data: never }).data;
    const lines = (id: string) => (mp.entries.find((e) => e.op.name === 'tender_lines.list')!.answer({ tenderId: id }).body as { data: never }).data;
    const t = get(tenderId(3)) as Parameters<typeof readiness>[0];
    const asked = cautionsAsked(t, [{ id: guaranteeId(1), lotId: lotId(1), status: 'active', checkState: 'none' }]);
    const items = readiness(t, lines(tenderId(3)), asked);
    const state = Object.fromEntries(items.map((i) => [i.id, i.ok]));
    expect(state).toEqual({ go: true, papers: true, lines: true, lotWithoutLine: true, lineWithoutLot: true, cautionActive: true, cautionChecked: false, bidChecked: false });
    expect(allReady(items)).toBe(false);
    const approved = readiness({ ...t, checkState: 'approved' }, lines(tenderId(3)), cautionsAsked(t, [{ id: guaranteeId(1), lotId: lotId(1), status: 'active', checkState: 'approved' }]));
    expect(allReady(approved)).toBe(true);
    // no provisoire at all for the lot's caution: not active, not checked
    expect(readiness(t, lines(tenderId(3)), cautionsAsked(t, [])).filter((i) => !i.ok).map((i) => i.id)).toEqual(['cautionActive', 'cautionChecked', 'bidChecked']);
  });

  it('buttons by right and stage: ventes prepares (no go / file), the Checker writes nothing', () => {
    const base = { goDecision: null, checkState: 'none' as const };
    expect(tenderButtons({ ...base, stage: 'etude', canManage: true, canSubmit: true })).toEqual(['go', 'nogo', 'requestCheck', 'cancel']);
    expect(tenderButtons({ ...base, stage: 'preparation', goDecision: 'go', canManage: true, canSubmit: false })).toEqual(['requestCheck', 'cancel']);
    expect(tenderButtons({ ...base, stage: 'preparation', goDecision: 'go', checkState: 'waiting', canManage: true, canSubmit: true })).toEqual(['file', 'cancel']);
    expect(tenderButtons({ ...base, stage: 'depose', canManage: true, canSubmit: true })).toEqual(['won', 'lost', 'cancel']);
    expect(tenderButtons({ ...base, stage: 'etude', canManage: false, canSubmit: false })).toEqual([]);
    expect(tenderButtons({ ...base, stage: 'gagne', canManage: true, canSubmit: true })).toEqual([]);
  });
});

describe('event id of tenders.create (rule of money.tsx)', () => {
  it('kept after network / invalid_event / unknown, renewed after a refusal that wrote nothing', () => {
    let n = 0;
    const e = new TenderEvent(() => `id-${++n}`);
    for (const r of ['network', 'invalid_event', 'other', 'pin']) {
      e.afterFailure(r);
      expect(e.current).toBe('id-1');
    }
    for (const r of ['duplicate_document', 'invalid_date', 'forbidden']) {
      const before = e.current;
      e.afterFailure(r);
      expect(e.current).not.toBe(before);
    }
  });

  it('the same id on a retry after a network failure, a new one after a success', async () => {
    const seen: string[] = [];
    const run = (err?: ApiFailure) =>
      withTenderEvent('mp-test', async (id) => {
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

describe('M-MP-01 board', () => {
  it('one column per stage (tenders.list with its groupKey), cards with the J-n chip, papers ring and estimate', async () => {
    const { calls } = renderAt('/a/marches/appels-offres');
    const repere = await screen.findByRole('region', { name: 'Repéré' });
    const card = await within(repere).findByRole('article', { name: 'AO 21/2026' });
    expect(within(card).getByText('J-28')).toHaveAttribute('data-tone', 'green');
    expect(within(card).getByText('Réfection de la voirie du quartier Démo')).toBeInTheDocument();
    expect(flat(card.textContent)).toContain(flat(formatMoney(245_000_000)));
    expect(within(card).getByRole('img', { name: 'Pièces prêtes : 0 sur 5' })).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Avis officiel' })).toHaveAttribute('target', '_blank');
    const keys = calls('tenders.list').map((c) => (c.input as OpInput<typeof tendersList>).groupKey?.value);
    expect(keys).toEqual(expect.arrayContaining(['repere', 'etude', 'preparation', 'depose', 'gagne', 'perdu']));
    expect(within(screen.getByRole('region', { name: 'Étude' })).getByText('J-7')).toHaveAttribute('data-tone', 'orange');
    noRawKeys();
  });

  it('Nouveau: the create dialog (pasted portal link checked here, one event id) opens the new tender', async () => {
    const { user, calls, router } = renderAt('/a/marches/appels-offres?new=1');
    const dialog = await screen.findByRole('dialog', { name: "Nouvel appel d'offres" });
    await user.type(within(dialog).getByLabelText("Lien de l'avis"), 'https://example.com/ao');
    await user.type(within(dialog).getByLabelText('Référence'), 'AO 30/2026');
    await user.type(within(dialog).getByLabelText('Acheteur'), 'Commune Démo');
    await user.type(within(dialog).getByLabelText('Objet'), 'Éclairage public');
    await user.type(within(dialog).getByLabelText('Date limite de dépôt'), '20/12/2026 10:00');
    await user.type(within(dialog).getByLabelText('Caution provisoire'), '5 000');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect(await within(dialog).findByText(/pas un lien du portail/)).toBeInTheDocument();
    expect(calls(tendersCreate.name)).toHaveLength(0);
    await user.clear(within(dialog).getByLabelText("Lien de l'avis"));
    await user.type(within(dialog).getByLabelText("Lien de l'avis"), 'https://www.marchespublics.gov.ma/index.php?ref=777');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/marches\/appels-offres\/[0-9a-f-]{36}$/));
    const sent = calls(tendersCreate.name)[0]!.input as OpInput<typeof tendersCreate>;
    expect(sent).toMatchObject({ reference: 'AO 30/2026', buyerName: 'Commune Démo', submissionDeadline: '2026-12-20T10:00', cautionCentimes: 500_000, nature: 'travaux' });
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('M-MP-10 form', () => {
  it('owner: Résumé lists what is missing before filing (caution vérifiée, offre vérifiée); bordereau foot = tender_lines.list (14,17)', async () => {
    const { user } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`);
    const gate = await screen.findByRole('list', { name: 'Prêt à déposer ?' });
    await within(gate).findByText('1 caution pas encore vérifiée (ou modifiée depuis : vérification à refaire)');
    expect(within(gate).getByText('Caution provisoire active')).toBeInTheDocument();
    expect(within(gate).getByText('Offre pas encore vérifiée (ou modifiée depuis : vérification à refaire)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Marquer déposé' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Bordereau des prix' }));
    const table = await screen.findByRole('table', { name: 'Bordereau des prix' });
    const text = flat(table.textContent);
    expect(text).toContain(`Total HT${flat(formatMoney(7084))}`);
    expect(text).toContain(`TVA 20 %${flat(formatMoney(1417))}`);
    expect(text).toContain(`Total TTC${flat(formatMoney(8501))}`);
    expect(within(table).getByRole('columnheader', { name: 'Coût estimé' })).toBeInTheDocument();
    noRawKeys();
  });

  it('ventes: no Go, no Marquer déposé, no cost column, no estimate request; can ask the check', async () => {
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(2)}`, { role: 'ventes' });
    await screen.findByRole('button', { name: 'Demander la vérification' });
    expect(screen.queryByRole('button', { name: 'Go' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Marquer déposé' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Bordereau des prix' }));
    await screen.findByText(/Aucune ligne/);
    expect(screen.queryByRole('columnheader', { name: 'Coût estimé' })).toBeNull();
    expect(calls('tender_lines.price_from_estimate')).toHaveLength(0);
  });

  it('the Checker reads, edits nothing (no buttons, no line actions)', async () => {
    const { user } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`, { role: 'checker' });
    await screen.findByRole('list', { name: 'Prêt à déposer ?' });
    for (const b of ['Go', 'Demander la vérification', 'Marquer déposé', "Annuler l'appel d'offres"]) expect(screen.queryByRole('button', { name: b })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Bordereau des prix' }));
    await screen.findByRole('table', { name: 'Bordereau des prix' });
    expect(screen.queryByRole('button', { name: 'Ajouter une ligne' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Modifier :/ })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Coût estimé' })).toBeNull();
  });

  it('lines pasted from a spreadsheet: preview, then tender_lines.import with every line at once', async () => {
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(2)}`);
    await user.click(await screen.findByRole('tab', { name: 'Bordereau des prix' }));
    await user.click(await screen.findByRole('button', { name: 'Coller depuis un tableur' }));
    const dialog = await screen.findByRole('dialog', { name: 'Coller des lignes' });
    const area = within(dialog).getByLabelText('Lignes collées');
    await user.click(area);
    await user.paste('1\tBéton de propreté\tm³\t12\t850\n2\tMaçonnerie\tm²\t40,5\t1 200,00');
    expect(within(dialog).getByRole('table', { name: 'Aperçu' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter 2 lignes' }));
    await screen.findByRole('table', { name: 'Bordereau des prix' });
    const sent = calls(tenderLinesImport.name)[0]!.input as OpInput<typeof tenderLinesImport>;
    expect(sent.lines).toEqual([
      { kind: 'prix', designation: 'Béton de propreté', priceNo: '1', unit: 'm³', quantity: 12, unitPriceCentimes: 85_000, vatRateBp: 2000 },
      { kind: 'prix', designation: 'Maçonnerie', priceNo: '2', unit: 'm²', quantity: 40.5, unitPriceCentimes: 120_000, vatRateBp: 2000 },
    ]);
  });

  it('Marquer déposé: blocked while anything is red (no request sent)', async () => {
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`);
    await user.click(await screen.findByRole('button', { name: 'Marquer déposé' }));
    const dialog = await screen.findByRole('dialog', { name: "Marquer l'offre déposée" });
    await within(dialog).findByText(/Tant qu'une ligne est rouge/);
    expect(within(dialog).getByRole('button', { name: 'Marquer déposé' })).toBeDisabled();
    expect(calls(tendersMarkSubmitted.name)).toHaveLength(0);
  });

  it('both checks approved: filed with the PIN (pin_required, PIN, the same call again); the form turns read-only', async () => {
    const mp = marchesServer();
    mp.approveBid(tenderId(3));
    mp.approveCaution(mp.guarantees.find((g) => g.lotId === lotId(1))!.id);
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`, { mp, first: [failure(tendersMarkSubmitted, 401, 'pin_required')] });
    await user.click(await screen.findByRole('button', { name: 'Marquer déposé' }));
    const dialog = await screen.findByRole('dialog', { name: "Marquer l'offre déposée" });
    await within(dialog).findByText('Caution vérifiée par le vérificateur');
    await user.click(within(dialog).getByRole('button', { name: 'Marquer déposé' }));
    await user.type(await screen.findByLabelText(/^Code PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    await screen.findByText('Offre déposée : elle ne peut plus être modifiée.');
    const sent = calls(tendersMarkSubmitted.name).map((c) => c.input as OpInput<typeof tendersMarkSubmitted>);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ tenderId: tenderId(3), submittedAtLocal: null, note: null, receiptDocumentId: null });
    expect(screen.queryByRole('button', { name: 'Marquer déposé' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Gagné' })).toBeInTheDocument();
  });

  it('after the deadline: "Dépôt déjà fait sur le portail ?" needs the time, a 10..500 note and the receipt', async () => {
    const mp = marchesServer({ now: '2026-11-20T15:00' });
    mp.approveBid(tenderId(3));
    mp.approveCaution(mp.guarantees.find((g) => g.lotId === lotId(1))!.id);
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`, { mp, first: [failure(tendersMarkSubmitted, 401, 'pin_required')] });
    await screen.findByText(/La date limite est passée/);
    await user.click(screen.getByRole('button', { name: 'Marquer déposé' }));
    const dialog = await screen.findByRole('dialog', { name: 'Dépôt déjà fait sur le portail ?' });
    await within(dialog).findByText('Offre vérifiée par le vérificateur');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le dépôt' }));
    expect(within(dialog).getByText(/Tapez l'heure du dépôt/)).toBeInTheDocument();
    expect(within(dialog).getByText('La note doit faire de 10 à 500 caractères.')).toBeInTheDocument();
    expect(within(dialog).getByText('Joignez le reçu de dépôt du portail.')).toBeInTheDocument();
    expect(calls(tendersMarkSubmitted.name)).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Heure du dépôt sur le portail'), '20/11/2026 09:50');
    await user.type(within(dialog).getByLabelText('Pourquoi le dépôt est saisi maintenant'), 'Déposé le matin, saisi au bureau.');
    await user.upload(within(dialog).getByLabelText('Reçu du portail'), new File(['%PDF'], 'recu.pdf', { type: 'application/pdf' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le dépôt' }));
    await user.type(await screen.findByLabelText(/^Code PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    await screen.findByText(/Dépôt saisi après la date limite : Déposé le matin/);
    const sent = calls(tendersMarkSubmitted.name).at(-1)!.input as OpInput<typeof tendersMarkSubmitted>;
    expect(sent).toMatchObject({ tenderId: tenderId(3), submittedAtLocal: '2026-11-20T09:50', note: 'Déposé le matin, saisi au bureau.' });
    expect(sent.receiptDocumentId).toMatch(/^[0-9a-f-]{36}$/);
    // one receipt document, even though mark_submitted went twice (PIN)
    expect(calls('drive_documents.create')).toHaveLength(1);
    // in the tender's folder, not linked (0064 refuses a link to a tender)
    expect(calls('drive_documents.create')[0]!.input).toMatchObject({ folderId: expect.stringMatching(/^[0-9a-f-]{36}$/), linked: null });
  });

  it('Perdu (M-MP-11): winner, amount, rank, reason; the caution goes "à libérer"', async () => {
    const mp = marchesServer();
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(4)}`, { mp });
    await user.click(await screen.findByRole('button', { name: 'Perdu' }));
    const dialog = await screen.findByRole('dialog', { name: 'Marché perdu' });
    await user.type(within(dialog).getByLabelText('Attributaire'), 'Société Démo SARL');
    await user.type(within(dialog).getByLabelText('Montant retenu'), '280 000,00');
    await user.type(within(dialog).getByLabelText('Notre rang'), '2');
    await user.click(within(dialog).getByRole('button', { name: 'Perdu' }));
    await waitFor(() => expect(calls(tendersMarkLost.name)).toHaveLength(1));
    expect(calls(tendersMarkLost.name)[0]!.input).toEqual({ tenderId: tenderId(4), winnerName: 'Société Démo SARL', winningAmountCentimes: 28_000_000, ourRank: 2, reason: null });
    await user.click(await screen.findByRole('tab', { name: 'Résultat' }));
    expect(await screen.findByText('Société Démo SARL')).toBeInTheDocument();
  });
});

describe('board drop rules', () => {
  it('the server stand-in refuses a stage move on a filed tender, accepts it between open stages', () => {
    const mp = marchesServer();
    const setStage = mp.entries.find((e) => e.op.name === tendersSetStage.name)!;
    expect(setStage.answer({ tenderId: tenderId(4), stage: 'etude' }).status).toBe(409);
    expect(setStage.answer({ tenderId: tenderId(1), stage: 'etude' }).status).toBe(200);
    expect(mp.tenders.find((t) => t.id === tenderId(1))!.stage).toBe('etude');
  });
});
