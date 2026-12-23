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
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.useRealTimers(); });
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
import { grants } from '../../permissions';
import { tenderActions } from '../tenders';
import { contentKey, TenderEvent, withTenderEvent } from '../events';
import { guaranteeId, lotId, marchesServer, ROLE_CODES, tenderId, type MarchesOptions, type MarchesServer } from '../fixtures';
import { allReady, byDay, cautionsAsked, checkWordKey, chipWords, deadlinePassed, dropRefusal, guaranteeButtons, guaranteeFields, importFields, localText, monthRange, noteOk, parseLocalText, parseMonth, parsePasted, parsePercentBp, parseWhole, readiness, readyKey, shiftMonth, tenderButtons, vaultTone, type Guarantee } from '../logic';
import { tenderCautionsPath } from '../tenders';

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
    [`POST /v1/documents/tender/${tenderId(3)}/pdf`]: { status: 200, body: { fileId: TENDER_PDF, bytes: 4200 } },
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

const TENDER_PDF = '00000000-0000-4000-8000-00000000b0de';
const noRawKeys = () => expect(document.body.textContent ?? '').not.toMatch(/marches:/);

describe('Marchés app by right', () => {
  it('tenders.view opens the tile (ventes, Checker); achats has none; stubs only in the replica build', () => {
    expect(visibleApps([MARCHES], new Set(ROLE_CODES.ventes))).toHaveLength(1);
    expect(visibleApps([MARCHES], new Set(ROLE_CODES.checker))).toHaveLength(1);
    expect(visibleApps([MARCHES], new Set(ROLE_CODES.achats))).toHaveLength(0);
    const owner = JSON.stringify(visibleMenu(MARCHES, new Set(ROLE_CODES.owner)));
    for (const live of ['"appels-offres"', '"recommandes"', '"avis"', '"cautions"', '"echeances"', '"analyse"', '"configuration"']) expect(owner).toContain(live);
    // MP3: Marchés / Décomptes / Paiements need contracts.view (contracts.test.tsx)
    for (const stub of ['"contrats"', '"decomptes"', '"paiements"']) expect(owner).not.toContain(stub);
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

  it('MP1b checkRedo: "à refaire" only for state none after an approval; the gate says it when every unchecked caution is one', () => {
    expect(checkWordKey({ checkState: 'none', checkRedo: true })).toBe('checkState.redo');
    expect(checkWordKey({ checkState: 'none', checkRedo: false })).toBe('checkState.none');
    expect(checkWordKey({ checkState: 'rejected', checkRedo: false })).toBe('checkState.rejected');
    const mp = marchesServer();
    const get = (id: string) => (mp.entries.find((e) => e.op.name === 'tenders.get')!.answer({ tenderId: id }).body as { data: never }).data;
    const t = get(tenderId(3)) as Parameters<typeof readiness>[0];
    const redo = readiness({ ...t, checkRedo: true }, null, cautionsAsked(t, [{ id: guaranteeId(1), lotId: lotId(1), status: 'active', checkState: 'none', checkRedo: true }]));
    expect(redo.filter((i) => i.redo).map(readyKey)).toEqual(['ready.cautionChecked.redo', 'ready.bidChecked.redo']);
    const never = readiness(t, null, cautionsAsked(t, [{ id: guaranteeId(1), lotId: lotId(1), status: 'active', checkState: 'waiting', checkRedo: false }]));
    expect(never.filter((i) => !i.ok && (i.id === 'cautionChecked' || i.id === 'bidChecked')).map(readyKey)).toEqual(['ready.cautionChecked.ko', 'ready.bidChecked.ko']);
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

describe('Imprimer le bordereau by right', () => {
  it('needs tenders.view: dropped from the form without it, kept with it (and the Checker, who only reads, keeps it)', () => {
    const mp = marchesServer();
    const t = (mp.entries.find((e) => e.op.name === 'tenders.get')!.answer({ tenderId: tenderId(3) }).body as { data: never }).data as Parameters<typeof tenderActions>[0];
    const shown = (codes: readonly string[]) => tenderActions(t).filter((a) => grants(new Set(codes), a.needs ?? [])).map((a) => a.id);
    expect(tenderActions(t).find((a) => a.id === 'printBordereau')?.needs).toEqual(['tenders.view']);
    expect(shown(ROLE_CODES.achats)).not.toContain('printBordereau');
    expect(shown(ROLE_CODES.ventes.filter((c) => c !== 'tenders.view'))).not.toContain('printBordereau');
    expect(shown(ROLE_CODES.ventes)).toContain('printBordereau');
    expect(shown(ROLE_CODES.checker)).toContain('printBordereau');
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

  it('content-keyed writes (0114): same content keeps the event, changed content gets its own, an old one expires', async () => {
    const seen: string[] = [];
    const net = new ApiFailure(0, 'network');
    const run = (fields: object, err?: ApiFailure, maxAge = 60_000) =>
      withTenderEvent(contentKey('guarantee', 'g-1', fields), async (id) => {
        seen.push(id);
        if (err) throw err;
        return 'ok';
      }, maxAge);
    await expect(run({ reference: 'X' }, net)).rejects.toThrow();
    // the person changed the field after the lost answer: another write, another event (no invalid_event lock)
    await run({ reference: 'Y' });
    expect(seen[1]).not.toBe(seen[0]);
    // the same content again within the time: the first event (the server replays the first answer)
    await run({ reference: 'X' });
    expect(seen[2]).toBe(seen[0]);
    // a pending event older than maxAge is not reused
    await expect(run({ reference: 'Z' }, net)).rejects.toThrow();
    await run({ reference: 'Z' }, undefined, -1);
    expect(seen[4]).not.toBe(seen[3]);
    expect(contentKey('guarantee', 'g-1', { a: 1 })).not.toBe(contentKey('guarantee', 'g-2', { a: 1 }));
  });
});

describe('M-MP-01 board', () => {
  it('one column per stage (tenders.list with its groupKey), cards with the J-n chip, papers ring and estimate', async () => {
    // The fixture's reference day for tender and document countdowns.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-18T11:00:00Z'));
    const { calls } = renderAt('/a/marches/appels-offres');
    const repere = await screen.findByRole('region', { name: 'Repéré' });
    const card = await within(repere).findByRole('article', { name: 'AO 21/2026' });
    expect(within(card).getByText('Dans 28 jours')).toHaveAttribute('data-tone', 'green');
    expect(within(card).getByText('Réfection de la voirie du quartier Démo')).toBeInTheDocument();
    expect(flat(card.textContent)).toContain(flat(formatMoney(245_000_000)));
    expect(within(card).getByRole('img', { name: 'Pièces prêtes : 0 sur 5' })).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Avis officiel' })).toHaveAttribute('target', '_blank');
    const keys = calls('tenders.list').map((c) => (c.input as OpInput<typeof tendersList>).groupKey?.value);
    expect(keys).toEqual(expect.arrayContaining(['repere', 'etude', 'preparation', 'depose', 'gagne', 'perdu']));
    expect(within(screen.getByRole('region', { name: 'Étude' })).getByText('Dans 7 jours')).toHaveAttribute('data-tone', 'orange');
    noRawKeys();
  });

  it('MP1b list fields on the cards: activity clock (activityState), site visit (server text), late-filing mark', async () => {
    const mp = marchesServer();
    mp.tenders.find((t) => t.id === tenderId(4))!.submittedLateEntry = true;
    renderAt('/a/marches/appels-offres', { mp });
    const etude = await screen.findByRole('region', { name: 'Étude' });
    const card = await within(etude).findByRole('article', { name: 'AO 18/2026' });
    expect(within(card).getByRole('img', { name: "Activité aujourd'hui" })).toHaveAttribute('data-state', 'today');
    expect(card).toHaveTextContent('Visite21/11/2026 10:00');
    const filed = await within(screen.getByRole('region', { name: 'Déposé' })).findByRole('article', { name: 'AO 09/2026' });
    expect(within(filed).getByText('Dépôt saisi en retard')).toBeInTheDocument();
    expect(within(card).queryByText('Dépôt saisi en retard')).toBeNull();
  });

  it('MP1b list: the activity column, the late filing on the stage badge', async () => {
    const mp = marchesServer();
    mp.tenders.find((t) => t.id === tenderId(4))!.submittedLateEntry = true;
    renderAt('/a/marches/appels-offres?view=list', { mp });
    expect(await screen.findByText('Déposé (saisi en retard)')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Activités' })).toBeInTheDocument();
  });

  it('list: a state has its own colour and shape, so won and lost are told apart (DESIGN 3.2)', async () => {
    const mp = marchesServer();
    mp.tenders[0]!.stage = 'gagne';
    mp.tenders[1]!.stage = 'perdu';
    mp.tenders[2]!.stage = 'repere';
    renderAt('/a/marches/appels-offres?view=list&f=', { mp });
    await screen.findByRole('cell', { name: mp.tenders[0]!.reference! });
    const shapeOf = (word: string) => [...new Set(screen.queryAllByText(word).map((e) => e.closest('[data-s]')?.getAttribute('data-s')).filter(Boolean))];
    expect(shapeOf('Gagné')).toEqual(['ok']);
    expect(shapeOf('Perdu')).toEqual(['danger']);
    expect(shapeOf('Repéré')).toEqual(['info']);
  });

  it('D18 list: an offer not priced yet is left empty, not 0,00 DH', async () => {
    renderAt('/a/marches/appels-offres?view=list');
    const row = (await screen.findByRole('cell', { name: 'AO 21/2026' })).closest('tr')!;
    expect(within(row).getAllByRole('cell').map((c) => flat(c.textContent))).not.toContain(flat(formatMoney(0)));
  });
  it('Nouveau: the create dialog (pasted portal link checked here, one event id) opens the new tender', async () => {
    const { user, calls, router } = renderAt('/a/marches/appels-offres?new=1');
    const dialog = await screen.findByRole('dialog', { name: "Nouvel appel d'offres" });
    await user.type(within(dialog).getByLabelText("Lien de l'avis"), 'https://example.com/ao');
    await user.type(within(dialog).getByLabelText('Référence'), 'AO 30/2026');
    await user.type(within(dialog).getByLabelText("Maître d'ouvrage"), 'Commune Démo');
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
    await within(gate).findByText('1 caution pas encore vérifiée');
    expect(within(gate).getByText('Caution provisoire active')).toBeInTheDocument();
    expect(within(gate).getByText('Offre pas encore vérifiée')).toBeInTheDocument();
    expect(screen.getByText('Pas encore demandée')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Marquer comme déposé' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Bordereau des prix' }));
    const table = await screen.findByRole('table', { name: 'Bordereau des prix' });
    const text = flat(table.textContent);
    expect(text).toContain(`Total HT${flat(formatMoney(7084))}`);
    expect(text).toContain(`TVA 20 %${flat(formatMoney(1417))}`);
    expect(text).toContain(`Total TTC${flat(formatMoney(8501))}`);
    expect(within(table).getByRole('columnheader', { name: 'Coût estimé de la ligne (HT)' })).toBeInTheDocument();
    noRawKeys();
  });

  it('BTP-009: the cost is typed PER UNIT; the line cost and "Coût estimé total" are quantity x unit cost (computed by the server)', async () => {
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`);
    await screen.findByRole('list', { name: 'Prêt à déposer ?' });
    await user.click(screen.getByRole('tab', { name: 'Bordereau des prix' }));
    const table = await screen.findByRole('table', { name: 'Bordereau des prix' });
    // 7 lines of 1 x 7,00 DH (unit cost) -> 49,00 DH
    expect(flat(table.textContent)).toContain(`Coût estimé total${flat(formatMoney(4900))}`);
    await user.click(within(table).getByRole('button', { name: 'Modifier : Prise électrique type 1' }));
    const dialog = screen.getByRole('dialog', { name: 'Modifier la ligne' });
    const unit = within(dialog).getByLabelText('Coût unitaire estimé (HT)');
    expect(unit).toHaveValue('7,00');
    expect(within(dialog).getByText('Par unité. Le coût de la ligne = quantité × coût unitaire.')).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText('Quantité'));
    await user.type(within(dialog).getByLabelText('Quantité'), '3');
    await user.clear(unit);
    await user.type(unit, '8');
    await user.click(within(dialog).getByRole('button', { name: /^Enregistrer/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const sent = calls('tender_lines.save').at(-1)!.input as { fields: Record<string, unknown> };
    expect(sent.fields).toMatchObject({ quantity: 3, estimatedUnitCostCentimes: 800 });
    expect(sent.fields).not.toHaveProperty('estimatedCostCentimes');
    // 3 x 8,00 + 6 x 7,00 = 66,00 DH
    await waitFor(() => expect(flat(screen.getByRole('table', { name: 'Bordereau des prix' }).textContent)).toContain(`Coût estimé total${flat(formatMoney(6600))}`));
  });

  it('BTP-009: a line saved without touching its cost sends no cost (an older total is kept)', async () => {
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`);
    await screen.findByRole('list', { name: 'Prêt à déposer ?' });
    await user.click(screen.getByRole('tab', { name: 'Bordereau des prix' }));
    const table = await screen.findByRole('table', { name: 'Bordereau des prix' });
    await user.click(within(table).getByRole('button', { name: 'Modifier : Prise électrique type 2' }));
    const dialog = screen.getByRole('dialog', { name: 'Modifier la ligne' });
    await user.click(within(dialog).getByRole('button', { name: /^Enregistrer/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const sent = calls('tender_lines.save').at(-1)!.input as { fields: Record<string, unknown> };
    expect(sent.fields).not.toHaveProperty('estimatedUnitCostCentimes');
    expect(sent.fields).not.toHaveProperty('estimatedCostCentimes');
  });

  it('L11: the Caution button opens the cautions of this tender only (search facet on its reference)', async () => {
    const { user, router, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`);
    await screen.findByRole('list', { name: 'Prêt à déposer ?' });
    expect(tenderCautionsPath('AO 14/2026')).toBe('/a/marches/cautions?q=tender%3AAO%2014%2F2026');
    const button = screen.getAllByRole('link').find((a) => a.getAttribute('href')?.startsWith('/a/marches/cautions?'));
    expect(button).toHaveAttribute('href', tenderCautionsPath('AO 14/2026'));
    await user.click(button!);
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/marches/cautions'));
    expect(new URLSearchParams(router.state.location.search).getAll('q')).toEqual(['tender:AO 14/2026']);
    await waitFor(() => expect(calls('guarantees.list').some((c) => (c.input as { search: { field: string; text: string } | null }).search?.text === 'AO 14/2026')).toBe(true));
    const rows = await screen.findAllByRole('row', { name: /AO 14\/2026/ });
    expect(rows.length).toBeGreaterThan(0);
    expect(screen.queryByRole('row', { name: /AO 09\/2026|AO 21\/2026/ })).toBeNull();
  });

  it('ventes: no Go, no Marquer déposé, no cost column, no estimate request; can ask the check', async () => {
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(2)}`, { role: 'ventes' });
    await screen.findByRole('button', { name: 'Demander la vérification' });
    expect(screen.queryByRole('button', { name: "Répondre à l'appel d'offres" })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Marquer comme déposé' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Bordereau des prix' }));
    await screen.findByText(/Aucune ligne/);
    expect(screen.queryByRole('columnheader', { name: /Coût estimé/ })).toBeNull();
    expect(calls('tender_lines.price_from_estimate')).toHaveLength(0);
  });

  it('Imprimer le bordereau (MP1b): the server PDF of kind tender, opened in a tab; the Checker may print too', async () => {
    const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`, { role: 'checker' });
    await user.click(await screen.findByRole('button', { name: 'Imprimer le bordereau' }));
    await waitFor(() => expect(tab.location.href).toBe(`/v1/files/${TENDER_PDF}`));
    expect(calls(`POST /v1/documents/tender/${tenderId(3)}/pdf`)).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it('the Checker reads, edits nothing (no buttons, no line actions)', async () => {
    const { user } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`, { role: 'checker' });
    await screen.findByRole('list', { name: 'Prêt à déposer ?' });
    for (const b of ["Répondre à l'appel d'offres", 'Demander la vérification', 'Marquer comme déposé', "Annuler l'appel d'offres"]) expect(screen.queryByRole('button', { name: b })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Bordereau des prix' }));
    await screen.findByRole('table', { name: 'Bordereau des prix' });
    expect(screen.queryByRole('button', { name: 'Ajouter une ligne' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Modifier :/ })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /Coût estimé/ })).toBeNull();
  });

  it('lines pasted from a spreadsheet: preview, then tender_lines.import with every line at once', async () => {
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(2)}`);
    await user.click(await screen.findByRole('tab', { name: 'Bordereau des prix' }));
    await user.click(await screen.findByRole('button', { name: 'Coller depuis un tableur' }));
    const dialog = await screen.findByRole('dialog', { name: 'Coller des lignes' });
    // 2026-12-18 info sweep: the columns and "all or nothing" stay written; the section rule is behind the "i"
    expect(within(dialog).getByText(/Colonnes : N° prix, Désignation, Unité, Quantité, Prix unitaire HT, TVA %. Tout est ajouté, ou rien./)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Lignes collées' }));
    expect(within(dialog).getByText(/seulement une désignation devient une section/)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Lignes collées' }));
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
    await user.click(await screen.findByRole('button', { name: 'Marquer comme déposé' }));
    const dialog = await screen.findByRole('dialog', { name: "Marquer l'offre déposée" });
    await within(dialog).findByText(/Tant qu'une ligne est rouge/);
    expect(within(dialog).getByRole('button', { name: 'Marquer comme déposé' })).toBeDisabled();
    expect(calls(tendersMarkSubmitted.name)).toHaveLength(0);
  });

  it('both checks approved: filed without a PIN (2026-12-04 PIN reduction), one call; the form turns read-only', async () => {
    const mp = marchesServer();
    mp.approveBid(tenderId(3));
    mp.approveCaution(mp.guarantees.find((g) => g.lotId === lotId(1))!.id);
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`, { mp });
    await user.click(await screen.findByRole('button', { name: 'Marquer comme déposé' }));
    const dialog = await screen.findByRole('dialog', { name: "Marquer l'offre déposée" });
    await within(dialog).findByText('Caution vérifiée par le Vérificateur');
    expect(within(dialog).queryByText(/code PIN/)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Marquer comme déposé' }));
    await screen.findByText('Offre déposée : elle ne peut plus être modifiée.');
    expect(screen.queryByLabelText(/^Code PIN/)).toBeNull();
    const sent = calls(tendersMarkSubmitted.name).map((c) => c.input as OpInput<typeof tendersMarkSubmitted>);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), tenderId: tenderId(3), submittedAtLocal: null, note: null, receiptDocumentId: null });
    expect(screen.queryByRole('button', { name: 'Marquer comme déposé' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Gagné' })).toBeInTheDocument();
  });

  it('"Marquer déposé" whose answer is lost (5xx): the retry carries the same event, the server answers the first filing', async () => {
    const mp = marchesServer();
    mp.approveBid(tenderId(3));
    mp.approveCaution(mp.guarantees.find((g) => g.lotId === lotId(1))!.id);
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`, { mp, first: [failure(tendersMarkSubmitted, 503, 'unavailable')] });
    await user.click(await screen.findByRole('button', { name: 'Marquer comme déposé' }));
    const dialog = await screen.findByRole('dialog', { name: "Marquer l'offre déposée" });
    await within(dialog).findByText('Caution vérifiée par le Vérificateur');
    await user.click(within(dialog).getByRole('button', { name: 'Marquer comme déposé' }));
    await waitFor(() => expect(calls(tendersMarkSubmitted.name)).toHaveLength(1));
    await user.click(within(dialog).getByRole('button', { name: 'Marquer comme déposé' }));
    await screen.findByText('Offre déposée : elle ne peut plus être modifiée.');
    const sent = calls(tendersMarkSubmitted.name).map((c) => c.input as OpInput<typeof tendersMarkSubmitted>);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.clientEventId).toBe(sent[0]!.clientEventId);
  });

  it('after the deadline: "Dépôt déjà fait sur le portail ?" needs the time, a 10..500 note and the receipt', async () => {
    const mp = marchesServer({ now: '2026-11-20T15:00' });
    mp.approveBid(tenderId(3));
    mp.approveCaution(mp.guarantees.find((g) => g.lotId === lotId(1))!.id);
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`, { mp, first: [failure(tendersMarkSubmitted, 401, 'pin_required')] });
    await screen.findByText(/Date limite passée. Offre déposée à temps/);
    await user.click(screen.getByRole('button', { name: 'Marquer comme déposé' }));
    const dialog = await screen.findByRole('dialog', { name: 'Dépôt déjà fait sur le portail ?' });
    await within(dialog).findByText('Offre vérifiée par le Vérificateur');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le dépôt' }));
    expect(within(dialog).getByText(/Saisissez l'heure du dépôt/)).toBeInTheDocument();
    expect(within(dialog).getByText('La note doit contenir de 10 à 500 caractères.')).toBeInTheDocument();
    expect(within(dialog).getByText('Joignez le reçu de dépôt du portail.')).toBeInTheDocument();
    expect(calls(tendersMarkSubmitted.name)).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Heure du dépôt sur le portail'), '20/11/2026 09:50');
    await user.type(within(dialog).getByLabelText('Motif de la saisie tardive'), 'Déposé le matin, saisi au bureau.');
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
    // in the tender's folder, linked to the tender (MP1b: 0103 lets a Drive document link to a tender)
    expect(calls('drive_documents.create')[0]!.input).toMatchObject({ folderId: expect.stringMatching(/^[0-9a-f-]{36}$/), linked: { recordType: 'tender', recordId: tenderId(3) } });
  });

  it('a filing in time may join the portal receipt (optional), linked to the tender', async () => {
    const mp = marchesServer();
    mp.approveBid(tenderId(3));
    mp.approveCaution(mp.guarantees.find((g) => g.lotId === lotId(1))!.id);
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(3)}`, { mp });
    await user.click(await screen.findByRole('button', { name: 'Marquer comme déposé' }));
    const dialog = await screen.findByRole('dialog', { name: "Marquer l'offre déposée" });
    await within(dialog).findByText('Offre vérifiée par le Vérificateur');
    await user.upload(within(dialog).getByLabelText('Reçu du portail (facultatif)'), new File(['%PDF'], 'recu.pdf', { type: 'application/pdf' }));
    await user.click(within(dialog).getByRole('button', { name: 'Marquer comme déposé' }));
    await screen.findByText('Offre déposée : elle ne peut plus être modifiée.');
    expect(calls('drive_documents.create')[0]!.input).toMatchObject({ linked: { recordType: 'tender', recordId: tenderId(3) } });
    const sent = calls(tendersMarkSubmitted.name)[0]!.input as OpInput<typeof tendersMarkSubmitted>;
    expect(sent.receiptDocumentId).toMatch(/^[0-9a-f-]{36}$/);
    // Résultat: the filing time is the server's text, the receipt opens in Documents
    await user.click(screen.getByRole('tab', { name: 'Résultat' }));
    expect(await screen.findByText('Déposée le')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ouvrir dans Documents' })).toHaveAttribute('href', `/a/documents/documents?doc=${sent.receiptDocumentId}`);
  });

  it('Résultat: the filing time is submittedAtLocal as the server wrote it (no conversion)', async () => {
    const { user } = renderAt(`/a/marches/appels-offres/${tenderId(4)}`);
    await user.click(await screen.findByRole('tab', { name: 'Résultat' }));
    const row = (await screen.findByText('Déposée le')).closest('div')!;
    // the fixture's server text is '2026-11-09T15:00': re-written for the eye only
    expect(row).toHaveTextContent('09/11/2026 15:00');
  });

  it('an approved bid edited since: "Vérification à refaire", not "Pas encore demandée" (0103 checkRedo)', async () => {
    const mp = marchesServer();
    mp.approveBid(tenderId(3));
    mp.tenders.find((t) => t.id === tenderId(3))!.bidRev += 1;
    renderAt(`/a/marches/appels-offres/${tenderId(3)}`, { mp });
    const gate = await screen.findByRole('list', { name: 'Prêt à déposer ?' });
    expect(within(gate).getByText('Offre modifiée depuis son approbation : vérification à refaire')).toBeInTheDocument();
    expect(screen.getByText("Vérification à refaire (modifiée depuis l'approbation)")).toBeInTheDocument();
    expect(screen.getByText(/L'offre a été modifiée depuis son approbation/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Demander la vérification' })).toBeInTheDocument();
  });

  it('Perdu (M-MP-11): winner, amount, rank, reason; the caution goes "à libérer"', async () => {
    const mp = marchesServer();
    const { user, calls } = renderAt(`/a/marches/appels-offres/${tenderId(4)}`, { mp });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Perdu' }));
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

describe('D38: phone board shortcuts', () => {
  it('puts the shortcut filters and the two pages in one menu; a filter still toggles', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('48em'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      const { user } = renderAt('/a/marches/appels-offres');
      await user.click(await screen.findByRole('button', { name: 'Raccourcis' }, { timeout: 5000 }));
      expect(screen.getByRole('menuitem', { name: 'Échéances' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'Recommandés' })).toBeInTheDocument();
      await user.click(screen.getByRole('menuitemcheckbox', { name: 'Date limite dans 7 jours' }));
      await user.click(screen.getByRole('button', { name: 'Raccourcis' }));
      expect(screen.getByRole('menuitemcheckbox', { name: 'Date limite dans 7 jours' })).toHaveAttribute('aria-checked', 'true');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ---- W10b: cautions, Échéances, Pièces à renouveler, Configuration -----------------------------------------

describe('W10b rules (pure)', () => {
  it('caution buttons by status, check state and right', () => {
    const g = (status: Guarantee['status'], checkState: Guarantee['checkState'] = 'none', canManage = true) => guaranteeButtons({ status, checkState, canManage });
    expect(g('a_constituer')).toEqual(['activate']);
    expect(g('active')).toEqual(['requestCheck', 'requestRelease', 'released', 'called']);
    expect(g('active', 'waiting')).toEqual(['requestRelease', 'released', 'called']);
    expect(g('active', 'rejected')).toContain('requestCheck');
    expect(g('mainlevee_demandee')).toEqual(['released', 'called']);
    expect(g('liberee')).toEqual([]);
    expect(g('active', 'none', false)).toEqual([]);
  });

  it('typed numbers: whole numbers and percentages from their digits (no Number() on free text)', () => {
    expect(parseWhole(' 2 ', 1, 1000)).toBe(2);
    expect(parseWhole('2,5', 1, 1000)).toBeNull();
    expect(parseWhole('0', 1, 1000)).toBeNull();
    expect(parseWhole('1e3', 1, 10_000)).toBeNull();
    expect(parsePercentBp('12,5 %')).toBe(1250);
    expect(parsePercentBp('15')).toBe(1500);
    expect(parsePercentBp('abc')).toBeNull();
  });

  it('month range and steps (calendar days only), events by day, paper colour from the server days', () => {
    expect(monthRange(2026, 2)).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(monthRange(2028, 2).to).toBe('2028-02-29');
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
    expect(parseMonth('2026-12')).toEqual({ year: 2026, month: 12 });
    expect(parseMonth('2026-13')).toBeNull();
    expect(
      byDay([
        { day: '2026-12-16', n: 1 },
        { day: '2026-12-02', n: 2 },
        { day: '2026-12-16', n: 3 },
      ]).map((d) => [d.day, d.rows.map((r) => r.n)]),
    ).toEqual([
      ['2026-12-02', [2]],
      ['2026-12-16', [1, 3]],
    ]);
    expect(vaultTone({ daysLeft: -3, expired: true })).toBe('red');
    expect(vaultTone({ daysLeft: 13, expired: false })).toBe('orange');
    expect(vaultTone({ daysLeft: 48, expired: false })).toBe('green');
  });

  it('caution fields: only what changed, empty text = null', () => {
    const mp = marchesServer();
    const rec = mp.entries.find((e) => e.op.name === 'guarantees.get')!.answer({ guaranteeId: mp.guarantees[0]!.id }).body as { data: Guarantee };
    const d = { form: 'caution_bancaire', bank: ' Banque Démo ', reference: 'CP-1', amount: '30 000,00', amountReason: '', issuedOn: '2026-11-15', expectedReleaseOn: null };
    expect(guaranteeFields(d, rec.data)).toEqual({ bank: 'Banque Démo', reference: 'CP-1', issuedOn: '2026-11-15' });
  });
});

describe('M-MP-40 Cautions', () => {
  it('"Argent bloqué en banque" is the server figure (tenders.aggregate), with the count and what is still to set up', async () => {
    const { mp } = renderAt('/a/marches/cautions');
    const agg = (mp.entries.find((e) => e.op.name === 'tenders.aggregate')!.answer({}).body as { data: { blockedCentimes: number; toSetUpCentimes: number } }).data;
    const box = await screen.findByRole('region', { name: 'Argent bloqué en banque' });
    expect(flat(within(box).getByTestId('blocked-amount').textContent)).toBe(flat(formatMoney(agg.blockedCentimes)));
    expect(box).toHaveTextContent('2 cautions');
    expect(flat(box.textContent)).toContain(flat(formatMoney(agg.toSetUpCentimes)));
    noRawKeys();
  });

  it('the form: bank, reference, date; Activer; Demander la vérification on the active caution', async () => {
    const mp = marchesServer();
    const g = mp.guarantees.find((x) => x.status === 'a_constituer')!;
    const { user, calls } = renderAt(`/a/marches/cautions/${g.id}`, { mp });
    await screen.findByLabelText('Banque');
    // the amount is grouped like every other amount, in the box and in the notice's figure; one "DH" each
    expect((screen.getByLabelText(/^Montant\b/, { selector: 'input' }) as HTMLInputElement).value).toMatch(/^\d{1,3}(\s\d{3})+,\d{2}$/);
    expect(screen.getByText("Montant demandé par l'avis").closest('.o-field')!.querySelector('.mo-money')!.textContent).toMatch(/^\d{1,3}(\s\d{3})+,\d{2}\sDH$/);
    await user.type(await screen.findByLabelText('Banque'), 'Banque Démo');
    await user.type(screen.getByLabelText('Référence'), 'CP-2026-0077');
    await user.type(screen.getByLabelText("Date d'émission"), '15/11/2026');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('guarantees.save')).toHaveLength(1));
    expect(calls('guarantees.save')[0]!.input).toEqual({ clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), guaranteeId: g.id, fields: { bank: 'Banque Démo', reference: 'CP-2026-0077', issuedOn: '2026-11-15' } });
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls('guarantees.save')).toHaveLength(2));
    expect(calls('guarantees.save')[1]!.input).toEqual({ clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), guaranteeId: g.id, fields: { status: 'active' } });
    // two different writes: two events
    expect((calls('guarantees.save')[1]!.input as { clientEventId: string }).clientEventId).not.toBe((calls('guarantees.save')[0]!.input as { clientEventId: string }).clientEventId);
    expect(await screen.findByText(/Caution pas encore vérifiée/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Demander la vérification' }));
    await waitFor(() => expect(calls('guarantees.request_check')).toHaveLength(1));
    expect(await screen.findByText('En attente du Vérificateur.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Demander la vérification' })).toBeNull();
    noRawKeys();
  });

  it('the bank paper (MP1b): uploaded into the tender folder, linked to the caution, set on it; opened from the form', async () => {
    const mp = marchesServer();
    const g = mp.guarantees.find((x) => x.lotId === lotId(1))!;
    const { user, calls } = renderAt(`/a/marches/cautions/${g.id}`, { mp });
    await user.click(await screen.findByRole('button', { name: 'Joindre le document de la banque' }));
    const dialog = await screen.findByRole('dialog', { name: 'Document de la banque' });
    // 2026-12-18 info sweep: where the document is filed is behind the "i" of the file field
    await user.click(await within(dialog).findByRole('button', { name: 'Information : Fichier (PDF ou photo)' }));
    expect(within(dialog).getByText(/Rangé dans le dossier Documents de l'appel d'offres/)).toBeVisible();
    await user.click(await within(dialog).findByRole('button', { name: 'Joindre' }));
    expect(within(dialog).getByText('Choisissez le fichier du document de la banque.')).toBeInTheDocument();
    await user.upload(within(dialog).getByLabelText('Fichier (PDF ou photo)'), new File(['%PDF'], 'caution.pdf', { type: 'application/pdf' }));
    await user.click(within(dialog).getByRole('button', { name: 'Joindre' }));
    await waitFor(() => expect(calls('guarantees.save')).toHaveLength(1));
    const folder = mp.tenders.find((t) => t.id === tenderId(3))!.driveFolderId;
    expect(calls('drive_documents.create')[0]!.input).toMatchObject({ folderId: folder, name: 'caution.pdf', linked: { recordType: 'guarantee', recordId: g.id } });
    const docId = g.documentId!;
    expect(calls('guarantees.save')[0]!.input).toEqual({ clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), guaranteeId: g.id, fields: { documentId: docId } });
    expect(await screen.findByRole('link', { name: /Document de la banque/ })).toHaveAttribute('href', `/a/documents/documents?doc=${docId}`);
    expect(screen.getByRole('button', { name: 'Remplacer le document de la banque' })).toBeInTheDocument();
  });

  it('an approved caution edited since: "vérification à refaire" on the banner (0103 checkRedo)', async () => {
    const mp = marchesServer();
    const g = mp.guarantees.find((x) => x.lotId === lotId(1))!;
    mp.approveCaution(g.id);
    mp.editCaution(g.id, g.amountCentimes);
    renderAt(`/a/marches/cautions/${g.id}`, { mp });
    expect(await screen.findByText(/La caution a été modifiée depuis son approbation/)).toBeInTheDocument();
  });

  it('the Checker reads a caution and writes nothing', async () => {
    const mp = marchesServer({ codes: ROLE_CODES.checker });
    renderAt(`/a/marches/cautions/${mp.guarantees[1]!.id}`, { mp, role: 'checker' });
    expect(await screen.findByText('CP-2026-0042')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Demander la vérification' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Demander la mainlevée' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Joindre le document de la banque' })).toBeNull();
  });
});

describe('M-MP-03 Échéances and Pièces à renouveler', () => {
  it('one month from tenders.calendar, by the server day, hours as the server wrote them', async () => {
    const { user, calls } = renderAt('/a/marches/echeances?m=2026-12');
    const day = await screen.findByRole('region', { name: '16/12/2026' });
    expect(calls('tenders.calendar')[0]!.input).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(day).toHaveTextContent('Date limite de dépôt');
    expect(day).toHaveTextContent('10:00');
    expect(day).toHaveTextContent('Ouverture des plis');
    expect(within(day).getAllByRole('link', { name: 'AO 21/2026' })[0]).toHaveAttribute('href', `/a/marches/appels-offres/${tenderId(1)}`);
    await user.click(screen.getByRole('button', { name: 'Mois précédent' }));
    expect(await screen.findByRole('region', { name: '25/11/2026' })).toBeInTheDocument();
    expect(calls('tenders.calendar').at(-1)!.input).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    noRawKeys();
  });

  it('an empty month says so', async () => {
    renderAt('/a/marches/echeances?m=2027-06');
    expect(await screen.findByText('Aucune échéance ce mois-ci')).toBeInTheDocument();
  });

  it('papers expired or expiring: red / orange / green, each opens Documents', async () => {
    // The fixture's reference day for tender and document countdowns.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-18T11:00:00Z'));
    renderAt('/a/marches/pieces');
    const link = await screen.findByRole('link', { name: 'Attestation CNSS octobre.pdf' });
    expect(link.getAttribute('href')).toMatch(/^\/a\/documents\/documents\?ws=.+&doc=.+/);
    expect(link.closest('tr')).toHaveAttribute('data-tone', 'red');
    expect(link.closest('tr')).toHaveTextContent('Expirée depuis 8 jours');
    expect(screen.getByRole('link', { name: 'Attestation fiscale 2026.pdf' }).closest('tr')).toHaveAttribute('data-tone', 'orange');
    expect(screen.getByRole('link', { name: 'Assurance chantier 2026.pdf' }).closest('tr')).toHaveAttribute('data-tone', 'green');
    noRawKeys();
  });
});

describe('M-MP-90 Configuration', () => {
  it('keeps issue and expiry dates on the certificate and filters the template list in one click', async () => {
    const { user, calls } = renderAt('/a/marches/configuration');
    const certificate = (await screen.findByText('QC-2025-1183')).closest('tr')!;
    expect(within(certificate).getByText('01/03/2025')).toBeVisible();
    expect(within(certificate).getByText('28/02/2028')).toBeVisible();
    const templates = within(await screen.findByRole('region', { name: 'Modèles de pièces' }));
    // 2026-12-18 info sweep: the instruction stays written, what a template does is behind the "i" of the title
    expect(templates.getByText('Comparez les modèles « À vérifier » au règlement de consultation.')).toBeVisible();
    await user.click(templates.getByRole('button', { name: 'Information : Modèles de pièces' }));
    expect(templates.getByText('Chaque nouvel appel d’offres reprend les pièces de sa catégorie.')).toBeVisible();
    await user.click(templates.getByRole('button', { name: 'Information : Modèles de pièces' }));
    const filters = within(templates.getByRole('group', { name: 'Nature' }));
    expect(filters.getByRole('button', { name: 'Toutes les natures' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(filters.getByRole('button', { name: 'Services' }));
    expect(await templates.findByText('Aucune pièce dans ce modèle.')).toBeVisible();
    expect(calls('tender_templates.list').at(-1)?.input).toEqual({ nature: 'services' });
    expect(filters.getByRole('button', { name: 'Services' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(filters.getByRole('button', { name: 'Travaux' }));
    expect(await templates.findByRole('button', { name: 'Modifier : Acte d’engagement' })).toBeVisible();
    expect(calls('tender_templates.list').at(-1)?.input).toEqual({ nature: 'travaux' });
    expect(calls('tender_templates.save')).toHaveLength(0);
  });

  it('focuses the missing sector or invalid certificate date and keeps the draft without saving', async () => {
    const { user, calls } = renderAt('/a/marches/configuration');
    await user.click(await screen.findByRole('button', { name: 'Ajouter une qualification' }));
    const editor = within(await screen.findByRole('dialog', { name: 'Ajouter une qualification' }));
    const sector = editor.getByLabelText('Code du secteur');
    const expiry = editor.getByLabelText("Valable jusqu'au");
    const save = editor.getByRole('button', { name: 'Enregistrer' });
    await user.click(save);
    expect(sector).toHaveFocus();
    expect(sector).toHaveAttribute('aria-invalid', 'true');
    await user.type(sector, 'B');
    await user.type(expiry, '35/12/2027');
    await user.click(save);
    expect(expiry).toHaveFocus();
    expect(expiry).toHaveAccessibleDescription(/31\/12\/2027/);
    expect(expiry).toHaveValue('35/12/2027');
    expect(sector).toHaveValue('B');
    expect(calls('company_qualifications.save')).toHaveLength(0);
  });

  it('qualifications: add (dates typed as text), ask the check; templates with the "à vérifier" mark', async () => {
    const { user, calls } = renderAt('/a/marches/configuration');
    expect(await screen.findByText('QC-2025-1183')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ajouter une qualification' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ajouter une qualification' });
    await user.type(within(dialog).getByLabelText('Code du secteur'), 'B');
    await user.type(within(dialog).getByLabelText('Classe'), '3');
    await user.type(within(dialog).getByLabelText("Valable jusqu'au"), '31/12/2027');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('company_qualifications.save')).toHaveLength(1));
    expect(calls('company_qualifications.save')[0]!.input).toEqual({ fields: { sectorCode: 'B', class: '3', expiresOn: '2027-12-31' } });
    const row = (await screen.findByText('QC-2025-1183')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'Demander la vérification' }));
    await waitFor(() => expect(calls('company_qualifications.request_check')).toHaveLength(1));
    const templates = screen.getByRole('table', { name: 'Modèles de pièces' });
    expect(within(templates).getAllByText('À vérifier').length).toBeGreaterThan(0);
    noRawKeys();
  });

  it('a template edited: tender_templates.save', async () => {
    const { user, calls } = renderAt('/a/marches/configuration');
    await user.click(await screen.findByRole('button', { name: 'Modifier : Acte d’engagement' }));
    const dialog = await screen.findByRole('dialog', { name: 'Modifier la pièce du modèle' });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('tender_templates.save')).toHaveLength(1));
    expect((calls('tender_templates.save')[0]!.input as { fields: { label: string } }).fields.label).toBe('Acte d’engagement');
  });
});

describe('Marchés Bureau board shortcuts', () => {
  it('renders the Bureau pipeline shell and toggles the quick filter chips in URL state', async () => {
    const { user, router, calls } = renderAt('/a/marches/appels-offres');
    const board = (await screen.findByRole('article', { name: 'AO 21/2026' })).closest('[data-bureau]');
    expect(board).toHaveAttribute('data-bureau', 'pipeline');
    const dueChip = screen.getByRole('button', { name: 'Date limite dans 7 jours' });
    expect(dueChip).toHaveAttribute('aria-pressed', 'false');
    await user.click(dueChip);
    await waitFor(() => expect(dueChip).toHaveAttribute('aria-pressed', 'true'));
    expect(router.state.location.search).toContain('f=due_week');
    await waitFor(() => expect(calls('tenders.list').some((c) => ((c.input as { filters?: string[] }).filters ?? []).includes('due_week'))).toBe(true));
    noRawKeys();
  });
});
