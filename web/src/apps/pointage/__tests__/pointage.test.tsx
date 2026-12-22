// CW2 Pointage screens over the invented server: the tile and menus by right, the roll call (site team, three
// states, overtime, save + sign, same event id after a network failure, read only once signed, nothing private
// on the site's screen), "Ajouter un journalier" (ID card first as kind=drive, face as a photo, never drawn back,
// CIN in the note, wrong type refused, shared phone refused), the office (validate, self-validation refused,
// proposal_pending, refuse with a reason), the new workers (accept with / without wages.edit, self-decision
// refused, ID card on demand), the month (gross only with wages.view, "Sans n° CNSS", CSV export).
import { chantiersList, attendanceSheetSave, mePermissions, payrollRunsList, workersPropose, workersReject, type OpOutput } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS, firstAction, visibleApps, visibleMenu } from '../../registry';
import { POINTAGE } from '../app';
import { resetPending } from '../events';
import { outboxEntries, resetOutbox } from '../outbox';
import { ID_DOCS, PEOPLE, photoUploadRoute, pointageServer, POINTAGE_NOW, PROPOSALS, SHEETS, SITES, TODAY, W, type PointageOptions } from '../fixtures';

const CHIEF = ['attendance.draft', 'sites.view'];
const SITE_PHONE = ['attendance.draft'];
const OFFICE = ['attendance.approve', 'employees.view', 'employees.edit', 'sites.view', 'sites.view_all', 'drive.view'];
const apps = [...APPS.filter((a) => a.id !== POINTAGE.id), POINTAGE];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; waitForSave?: Promise<void>; server?: PointageOptions } = {}) {
  const s = pointageServer(opts.server);
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? CHIEF), ...companyServer({ isOwner: opts.server?.isOwner ?? false }), ...s.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
    'POST /v1/files': photoUploadRoute,
  });
  if (opts.waitForSave) {
    const post = transport.post;
    transport.post = async (path, ...args) => {
      if (path.endsWith(attendanceSheetSave.name)) await opts.waitForSave;
      return post(path, ...args);
    };
  }
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { s, router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const card = (name: string) => screen.getByRole('group', { name }).closest('li') as HTMLElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(POINTAGE_NOW));
  resetPending();
  localStorage.clear();
  resetOutbox(true);
});
afterEach(() => vi.useRealTimers());

describe('Pointage app by right', () => {
  it('the site sees the roll call only; the office its three screens; nobody else sees the tile', () => {
    expect(visibleApps([POINTAGE], new Set(['sales.view', 'employees.view', 'wages.view']))).toEqual([]);
    expect(visibleMenu(POINTAGE, new Set(SITE_PHONE)).map((n) => n.id)).toEqual(['appel']);
    expect(firstAction(POINTAGE, new Set(OFFICE))).toBe('a-valider');
    expect(visibleMenu(POINTAGE, new Set(OFFICE)).map((n) => n.id)).toEqual(['a-valider', 'journaliers', 'mois']);
    expect(visibleMenu(POINTAGE, new Set([...OFFICE, 'attendance.draft'])).map((n) => n.id)).toEqual(['appel', 'a-valider', 'journaliers', 'mois']);
  });
});

describe('M-PT-01 Appel du jour', () => {
  it("the site's team from its previous sheet, the proposed worker first, the others behind a button; no CIN on screen", async () => {
    const { user } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`);
    const grid = await screen.findByRole('list', { name: 'Ouvriers' });
    const names = within(grid).getAllByRole('group').map((g) => g.getAttribute('aria-label'));
    expect(names).toEqual(['Omar Nouri', 'Ahmed Benali', 'Brahim Ouali', 'Hamid Tazi', 'Youssef Amrani']);
    expect(within(card('Omar Nouri')).getByText('Nouveau')).toBeInTheDocument();
    expect(within(card('Brahim Ouali')).getByText('Sans CNSS')).toBeInTheDocument();
    expect(screen.getByText('Pas encore fait')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/BE123456|1234567|DH/);
    await user.click(screen.getByRole('button', { name: 'Autres ouvriers (2)' }));
    expect(within(grid).getAllByRole('group')).toHaveLength(7);
  });

  it('tap the states, add overtime, sign: sheet_save then sheet_sign; the sheet becomes read only', async () => {
    const { user, calls } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`);
    await screen.findByRole('list', { name: 'Ouvriers' });
    const sign = screen.getByRole('button', { name: 'Signer' });
    expect(sign).toBeDisabled();
    await user.click(within(card('Ahmed Benali')).getByRole('button', { name: 'Présent' }));
    await user.click(within(card('Ahmed Benali')).getByRole('button', { name: "Plus d'heures sup. pour Ahmed Benali" }));
    await user.click(within(card('Ahmed Benali')).getByRole('button', { name: "Plus d'heures sup. pour Ahmed Benali" }));
    expect(within(card('Ahmed Benali')).getByText('1 h')).toBeInTheDocument();
    await user.click(within(card('Brahim Ouali')).getByRole('button', { name: '½ journée' }));
    await user.click(within(card('Hamid Tazi')).getByRole('button', { name: 'Absent' }));
    await user.click(within(card('Omar Nouri')).getByRole('button', { name: 'Présent' }));
    expect(screen.getByText(/Présents : 2 · ½ : 1 · Absents : 1/)).toBeInTheDocument();
    expect(screen.getByText('1 non pointé')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Signer' }));
    // D04: signing with a worker left without answer names him and asks first
    expect(within(screen.getByRole('dialog')).getByRole('listitem')).toBeInTheDocument();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Les pointer' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls('attendance.sheet_save')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Signer' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Signer quand même' }));
    expect(await screen.findByText(/Signée par Samir Démo \(18\/11\/2026 10:00\)/)).toBeInTheDocument();
    const saved = calls('attendance.sheet_save')[0]!.input as { days: unknown[]; workDate: string; projectId: string };
    expect(saved.workDate).toBe(TODAY);
    expect(saved.projectId).toBe(SITES.anfa.id);
    expect(saved.days).toEqual([
      { employeeId: W.ahmed, proposalId: null, state: 'present', minutes: null, overtimeMinutes: 60, lotId: null, note: '' },
      { employeeId: W.brahim, proposalId: null, state: 'demi', minutes: null, overtimeMinutes: 0, lotId: null, note: '' },
      { employeeId: W.hamid, proposalId: null, state: 'absent', minutes: null, overtimeMinutes: 0, lotId: null, note: '' },
      { employeeId: null, proposalId: PROPOSALS.omar, state: 'present', minutes: null, overtimeMinutes: 0, lotId: null, note: '' },
    ]);
    expect(calls('attendance.sheet_sign')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Signer' })).toBeNull();
    expect(within(card('Ahmed Benali')).getByRole('button', { name: 'Présent' })).toBeDisabled();
    expect(within(card('Ahmed Benali')).getByRole('button', { name: 'Présent' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('resolves the requested site on the second page and never silently opens another site', async () => {
    const sites = Object.values(SITES);
    const rows = Array.from({ length: 81 }, (_, i) => ({
      projectId: i === 80 ? SITES.anfa.id : `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      name: i === 80 ? SITES.anfa.name : 'Site ' + i, number: i + 1, year: 2026, city: sites[0]!.city, address: '',
      projectStatus: 'accepted' as const, archived: false, siteMode: 'direct' as const, siteLocationId: null,
      siteChiefEmployeeId: null, siteChiefName: null, myRole: null, memberCount: 0, plannedStart: null, plannedEnd: null,
      progressBp: null, openRequests: 0,
    }));
    const page = fixture(chantiersList, q => ({ rows: rows.slice(q.offset, q.offset + q.limit), total: 81, groups: [], totals: null }));
    const { calls } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`, { first: [page, page] });
    await screen.findByRole('list', { name: 'Ouvriers' });
    expect(calls(chantiersList.name).map(c => c.input)).toMatchObject([{ offset: 0 }, { offset: 80 }]);
    expect(calls('attendance.sheet_get')[0]!.input).toMatchObject({ projectId: SITES.anfa.id });
    cleanup();
    const missing = renderAt('/a/pointage/appel?site=missing');
    await screen.findByText("Ce chantier n'est pas accessible.", { selector: ':not(option)' });
    expect(missing.calls('attendance.sheet_get')).toHaveLength(0);
  });

  it('freezes marks and overtime while the sheet save is in flight', async () => {
    let release!: () => void;
    const waitForSave = new Promise<void>(resolve => { release = resolve; });
    const { user, calls } = renderAt('/a/pointage/appel?site=' + SITES.anfa.id, { waitForSave });
    await screen.findByRole('list', { name: 'Ouvriers' });
    const mark = within(card('Ahmed Benali')).getByRole('button', { name: 'Présent' });
    await user.click(mark);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(mark).toBeDisabled();
    for (const control of within(card('Ahmed Benali')).getAllByRole('button')) expect(control).toBeDisabled();
    await user.dblClick(mark);
    expect(mark).toHaveAttribute('aria-pressed', 'true');
    release();
    await screen.findByText('Brouillon');
    expect(calls('attendance.sheet_save')).toHaveLength(1);
    await waitFor(() => expect(mark).toBeEnabled());
  });

  it('warns about unavailable storage and allows a retry without losing the mark', async () => {
    const { user } = renderAt('/a/pointage/appel?site=' + SITES.anfa.id, { first: [failure(attendanceSheetSave, 503, 'internal')] });
    await screen.findByRole('list', { name: 'Ouvriers' });
    const mark = within(card('Ahmed Benali')).getByRole('button', { name: 'Présent' });
    await user.click(mark);
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
    try {
      await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Stockage indisponible');
      expect(screen.queryByText(/gardé sur ce téléphone/)).toBeNull();
      expect(mark).toHaveAttribute('aria-pressed', 'true');
    } finally {
      spy.mockRestore();
    }
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Brouillon');
    expect(outboxEntries()).toHaveLength(0);
  });

  it('retains local changes on a stale save and offers explicit recovery', async () => {
    const { user } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`, { first: [failure(attendanceSheetSave, 409, 'stale')] });
    await screen.findByRole('list', { name: 'Ouvriers' });
    const mark = within(card('Ahmed Benali')).getByRole('button', { name: 'Présent' });
    await user.click(mark);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('autre appareil');
    expect(mark).toHaveAttribute('aria-pressed', 'true');
    expect(mark).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Charger la version du serveur' })).toBeInTheDocument();
  });

  it('a network failure keeps the same event id and the same phone clock: "appuyez encore" sends the same save', async () => {
    const { user, calls } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`, { first: [failure(attendanceSheetSave, 503, 'internal')] });
    await screen.findByRole('list', { name: 'Ouvriers' });
    await user.click(within(card('Ahmed Benali')).getByRole('button', { name: 'Présent' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pas de réseau');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Brouillon');
    const [a, b] = calls('attendance.sheet_save').map((c) => c.input as { clientEventId: string; deviceAt: string });
    expect(a!.clientEventId).toBe(b!.clientEventId);
    expect(a!.deviceAt).toBe(b!.deviceAt);
  });

  it('FW3: the tap made with no network is kept on the phone, says so truthfully, survives a reload and goes once with the first event id', async () => {
    const down = failure(attendanceSheetSave, 503, 'internal');
    const first = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`, { first: [down] });
    await screen.findByRole('list', { name: 'Ouvriers' });
    await first.user.click(within(card('Ahmed Benali')).getByRole('button', { name: 'Présent' }));
    await first.user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    // the message is only the promise that is kept: "gardé sur ce téléphone", not the old "Rien n'est perdu"
    expect(await screen.findByRole('alert')).toHaveTextContent("L'appel est gardé sur ce téléphone");
    expect(screen.queryByText(/Rien n'est perdu/)).toBeNull();
    expect(screen.getByText("1 appel en attente d'envoi (il partira au retour du réseau).")).toBeInTheDocument();
    expect(outboxEntries()).toHaveLength(1);
    const keptId = (first.calls('attendance.sheet_save')[0]!.input as { clientEventId: string }).clientEventId;
    expect(first.calls('attendance.sheet_save')).toHaveLength(1);
    // a reload: the page is rebuilt, the in-memory ids are gone, the browser storage stays
    cleanup();
    resetPending();
    resetOutbox();
    const second = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`);
    await screen.findByRole('list', { name: 'Ouvriers' });
    // network back: it is sent by itself on opening, once, with the first event id
    await waitFor(() => expect(second.calls('attendance.sheet_save')).toHaveLength(1));
    expect((second.calls('attendance.sheet_save')[0]!.input as { clientEventId: string }).clientEventId).toBe(keptId);
    await waitFor(() => expect(outboxEntries()).toHaveLength(0));
    expect(screen.queryByText(/en attente d'envoi/)).toBeNull();
  });

  it('the shared site phone (no sites.view) drafts the roll call but cannot sign it: said in words', async () => {
    const { user, calls } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`, { permissions: SITE_PHONE, server: { shopPhone: true } });
    // no sites.view on a site phone: its sites come from attendance.my_sites (shop-safe)
    await screen.findByRole('list', { name: 'Ouvriers' });
    expect(calls('chantiers.list')).toHaveLength(0);
    expect(calls('attendance.my_sites')).toHaveLength(1);
    await user.click(within(card('Ahmed Benali')).getByRole('button', { name: 'Présent' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Brouillon');
    await user.click(screen.getByRole('button', { name: 'Signer' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Signer quand même' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pour signer, le chef de chantier doit être connecté avec son visage et son code PIN.');
  });

  it('a full day on another site the same day: refused in words', async () => {
    const { user } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`);
    await screen.findByRole('list', { name: 'Ouvriers' });
    await user.click(screen.getByRole('button', { name: 'Autres ouvriers (2)' }));
    await user.click(within(card('Mustapha Idrissi')).getByRole('button', { name: 'Présent' }));
    // Mustapha is present today at Hay Riad (signed sheet): busy
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('déjà compté une journée entière sur un autre chantier');
  });

  it('a signed sheet is read only; a refused sheet shows the reason and can be signed again', async () => {
    const { user, router } = renderAt(`/a/pointage/appel?site=${SITES.riad.id}`);
    expect(await screen.findByText(/Signée par Karim Chef \(18\/11\/2026 09:00\)/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajouter un journalier' })).toBeNull();
    await router.navigate(`/a/pointage/appel?site=${SITES.riad.id}&d=2026-11-14`);
    expect(await screen.findByText(/Refusée par le bureau : Quatre heures sup./)).toBeInTheDocument();
    expect(within(card('Mustapha Idrissi')).getByText('4 h')).toBeInTheDocument();
    await user.click(within(card('Mustapha Idrissi')).getByRole('button', { name: "Moins d'heures sup. pour Mustapha Idrissi" }));
    await user.click(screen.getByRole('button', { name: 'Signer' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Signer quand même' }));
    expect(await screen.findByText(/Signée par Samir Démo/)).toBeInTheDocument();
  });

  it('a day outside the window opens today; empty company: no sites, said plainly', async () => {
    renderAt('/a/pointage/appel?d=2026-10-01', { permissions: SITE_PHONE, server: { empty: true } });
    expect(await screen.findByText('Aucun chantier')).toBeInTheDocument();
    expect(screen.getByText(/Demandez au bureau/)).toBeInTheDocument();
  });

  it('no site yet, for who may create one: the button to the first site', async () => {
    const { user, router } = renderAt('/a/pointage/appel', { permissions: [...SITE_PHONE, 'sites.view', 'sites.manage'], first: [fixture(chantiersList, { rows: [], total: 0, groups: [], totals: null })] });
    await user.click(await screen.findByRole('button', { name: 'Créer un chantier' }));
    expect(router.state.location.pathname + router.state.location.search).toBe('/a/chantiers/chantiers?new=1');
  });
});

describe('M-PT-02 Ajouter un journalier', () => {
  const jpeg = (name: string) => new File(['photo-bytes'], name, { type: 'image/jpeg', lastModified: 7 });

  it('the CIN may be left empty: proposed with idNumber null, the office copies it from the card', async () => {
    const { user, calls } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`);
    await user.click(await screen.findByRole('button', { name: 'Ajouter un journalier' }));
    const dialog = screen.getByRole('dialog', { name: 'Ajouter un journalier' });
    await user.type(within(dialog).getByLabelText('Nom et prénom'), 'Said Amrani');
    await user.upload(within(dialog).getByLabelText('Photo du visage'), jpeg('visage.jpg'));
    await user.upload(within(dialog).getByLabelText('Photo de la carte (CIN)'), jpeg('carte.jpg'));
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer au bureau' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('workers.propose')[0]!.input).toMatchObject({ displayName: 'Said Amrani', idNumber: null });
  });

  it('ID card first (kind drive), face (kind face), then workers.propose with the CIN as idNumber (never in the note); the card is never drawn', async () => {
    const { user, calls } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`);
    await user.click(await screen.findByRole('button', { name: 'Ajouter un journalier' }));
    const dialog = screen.getByRole('dialog', { name: 'Ajouter un journalier' });
    // 2026-12-18 info sweep: the two photos asked stay written; where the card photo goes is behind the "i"
    expect(within(dialog).getByText("Deux photos sur place : son visage, puis sa carte d'identité.")).toBeVisible();
    const cardInfo = within(dialog).getByText(/La photo de la carte est envoyée au bureau/);
    expect(cardInfo).not.toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Photos' }));
    expect(cardInfo).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Photos' }));
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer au bureau' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Le nom est obligatoire.');
    await user.type(within(dialog).getByLabelText('Nom et prénom'), 'Driss Kabbaj');
    await user.type(within(dialog).getByLabelText('N° de CIN (facultatif)'), 'bk 556-677X');
    await user.selectOptions(within(dialog).getByLabelText('Métier'), 'Coffreur');
    await user.upload(within(dialog).getByLabelText('Photo du visage'), jpeg('visage.jpg'));
    await user.upload(within(dialog).getByLabelText('Photo de la carte (CIN)'), jpeg('carte.jpg'));
    expect(within(dialog).getByText('Carte prise')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer au bureau' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('N° de CIN non valide');
    await user.clear(within(dialog).getByLabelText('N° de CIN (facultatif)'));
    await user.type(within(dialog).getByLabelText('N° de CIN (facultatif)'), 'bk 556-677');
    expect(within(dialog).queryAllByRole('img')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer au bureau' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const uploads = calls('POST /v1/files').map((c) => new URLSearchParams((c.input as { query: string }).query));
    expect(uploads.map((u) => u.get('kind'))).toEqual(['drive', 'face']);
    const propose = calls('workers.propose')[0]!.input as Record<string, string>;
    expect(propose).toMatchObject({ projectId: SITES.anfa.id, displayName: 'Driss Kabbaj', trade: 'Coffreur', idFileId: uploads[0]!.get('id'), facePhotoPath: `file:${uploads[1]!.get('id')}`, note: '', idNumber: 'BK556677' });
    // the new face is on the grid, ready to tap
    expect(await screen.findByRole('group', { name: 'Driss Kabbaj' })).toBeInTheDocument();
  });

  it('BTP-013: three workers in a row with the same picture files: each proposal sends new files, no invalid_event', async () => {
    const { user, calls } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`);
    const people = [
      ['Hassan Ouahbi', 'BK100001'],
      ['Said Amzil', 'BK100002'],
      ['Brahim Lahlou', 'BK100003'],
    ] as const;
    for (const [name, cin] of people) {
      await user.click(await screen.findByRole('button', { name: 'Ajouter un journalier' }));
      const dialog = screen.getByRole('dialog', { name: 'Ajouter un journalier' });
      await user.type(within(dialog).getByLabelText('Nom et prénom'), name);
      await user.type(within(dialog).getByLabelText('N° de CIN (facultatif)'), cin);
      // the same two files every time (same name, size and date: the same pending key before the fix)
      await user.upload(within(dialog).getByLabelText('Photo du visage'), jpeg('visage.jpg'));
      await user.upload(within(dialog).getByLabelText('Photo de la carte (CIN)'), jpeg('carte.jpg'));
      await user.click(within(dialog).getByRole('button', { name: 'Envoyer au bureau' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(await screen.findByRole('group', { name })).toBeInTheDocument();
    }
    const ids = calls('workers.propose').map((c) => (c.input as { idFileId: string }).idFileId);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });

  it('BTP-013: an ID photo already used -> said on top of the dialog in words; the next send uploads it again and goes through', async () => {
    const { user, calls } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`, { first: [failure(workersPropose, 400, 'invalid_event')] });
    await user.click(await screen.findByRole('button', { name: 'Ajouter un journalier' }));
    const dialog = screen.getByRole('dialog', { name: 'Ajouter un journalier' });
    await user.type(within(dialog).getByLabelText('Nom et prénom'), 'Brahim Lahlou');
    await user.type(within(dialog).getByLabelText('N° de CIN (facultatif)'), 'BK100003');
    await user.upload(within(dialog).getByLabelText('Photo du visage'), jpeg('visage.jpg'));
    await user.upload(within(dialog).getByLabelText('Photo de la carte (CIN)'), jpeg('carte.jpg'));
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer au bureau' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Une de ces photos a déjà servi pour un autre journalier');
    // on top: before the help text
    expect(alert.compareDocumentPosition(dialog.querySelector('.o-pt-add__help')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer au bureau' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const ids = calls('workers.propose').map((c) => (c.input as { idFileId: string }).idFileId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('a PDF is not a photo; the shared site phone is told who may add a worker', async () => {
    const { calls } = renderAt(`/a/pointage/appel?site=${SITES.anfa.id}`, { server: { shopPhone: true } });
    const user = userEvent.setup({ applyAccept: false });
    await user.click(await screen.findByRole('button', { name: 'Ajouter un journalier' }));
    const dialog = screen.getByRole('dialog', { name: 'Ajouter un journalier' });
    await user.upload(within(dialog).getByLabelText('Photo de la carte (CIN)'), new File(['%PDF'], 'carte.pdf', { type: 'application/pdf' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent("Ce n'est pas une photo");
    await user.upload(within(dialog).getByLabelText('Photo de la carte (CIN)'), jpeg('carte.jpg'));
    await user.upload(within(dialog).getByLabelText('Photo du visage'), jpeg('visage.jpg'));
    await user.type(within(dialog).getByLabelText('Nom et prénom'), 'Driss');
    await user.type(within(dialog).getByLabelText('N° de CIN (facultatif)'), 'BK556677');
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer au bureau' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Seul le chef de chantier, connecté avec son visage et son code PIN');
    expect(calls('workers.propose')).toHaveLength(1);
  });
});

describe('M-PT-10 Feuilles à valider', () => {
  it('signed sheets, newest first; validate one; the four-eyes refusal on my own sheet in words', async () => {
    const { user, calls } = renderAt('/a/pointage/a-valider', { permissions: OFFICE });
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.getAttribute('data-sheet'))).toEqual([SHEETS.riadToday, SHEETS.riadMine, SHEETS.anfaWaiting]);
    expect(rows[2]).toHaveTextContent('1 nouveau');
    await user.click(rows[0]!);
    expect(await screen.findByRole('heading', { name: 'Immeuble Hay Riad' })).toBeInTheDocument();
    expect(screen.getByText('2 ouvriers comptés')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('Validée')).toBeInTheDocument();
    expect(calls('attendance.sheet_validate')[0]!.input).toEqual({ sheetId: SHEETS.riadToday });
  });

  it('my own sheet: "une autre personne du bureau doit valider"; a waiting new worker blocks too', async () => {
    const { user, router } = renderAt(`/a/pointage/a-valider?s=${SHEETS.riadMine}&p=${SITES.riad.id}&d=2026-11-16`, { permissions: OFFICE });
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Vous en êtes l\'auteur : une autre personne du bureau doit valider.');
    expect(screen.getByRole('button', { name: 'Valider' })).toBeDisabled();
    // refusing stays possible; closing that dialog keeps Valider off, with the reason still on screen
    await user.click(screen.getByRole('button', { name: 'Refuser' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retour' }));
    expect(screen.getByRole('button', { name: 'Valider' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('doit valider');
    await router.navigate(`/a/pointage/a-valider?s=${SHEETS.anfaWaiting}&p=${SITES.anfa.id}&d=2026-11-15`);
    expect(await screen.findByText(/1 nouveau journalier attend une décision/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('attend encore une décision');
  });

  it('the owner validates his own sheet', async () => {
    const { user } = renderAt(`/a/pointage/a-valider?s=${SHEETS.riadMine}&p=${SITES.riad.id}&d=2026-11-16`, { permissions: OFFICE, server: { isOwner: true } });
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('Validée')).toBeInTheDocument();
  });

  it('refuse: a reason is required, then sent', async () => {
    const { user, calls } = renderAt(`/a/pointage/a-valider?s=${SHEETS.riadToday}&p=${SITES.riad.id}&d=${TODAY}`, { permissions: OFFICE });
    await user.click(await screen.findByRole('button', { name: 'Refuser' }));
    const dialog = screen.getByRole('dialog', { name: 'Refuser la feuille' });
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Le motif est obligatoire.');
    await user.type(within(dialog).getByLabelText('Motif'), 'Rachid était à Anfa.');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('attendance.sheet_reject')[0]!.input).toEqual({ sheetId: SHEETS.riadToday, note: 'Rachid était à Anfa.' });
    expect(await screen.findByText('Refusée : Rachid était à Anfa.')).toBeInTheDocument();
  });

  it('nothing to validate: said plainly', async () => {
    renderAt('/a/pointage/a-valider', { permissions: OFFICE, server: { empty: true } });
    expect(await screen.findByText('Rien à valider')).toBeInTheDocument();
  });
});

describe('M-PT-11 Nouveaux journaliers', () => {
  it('accept: CIN from the server (employees.view), no day rate without wages.edit; my own proposal refused in words', async () => {
    const { user, calls } = renderAt('/a/pointage/journaliers', { permissions: OFFICE });
    const omar = (await screen.findByRole('heading', { name: 'Omar Nouri' })).closest('li') as HTMLElement;
    expect(omar).not.toHaveTextContent('BB334455');
    expect(within(omar).getByText('CIN : •••• 4455')).toBeInTheDocument();
    expect(within(omar).getByText('Venu avec Brahim.')).toBeInTheDocument();
    await user.click(within(omar).getByRole('button', { name: 'Accepter' }));
    const dialog = screen.getByRole('dialog', { name: 'Accepter Omar Nouri' });
    expect(within(dialog).getByLabelText('N° de CIN')).toHaveValue('BB334455');
    expect(within(dialog).queryByLabelText('Taux journalier')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Accepter' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('workers.accept')[0]!.input).toEqual({ proposalId: PROPOSALS.omar, displayName: 'Omar Nouri', idNumber: 'BB334455', cnssNumber: null, trade: 'Manœuvre', workerKind: 'journalier', payBasis: 'jour' });
    const said = (await screen.findByRole('heading', { name: 'Said Alaoui' })).closest('li') as HTMLElement;
    await user.click(within(said).getByRole('button', { name: 'Accepter' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Accepter' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('une autre personne du bureau doit valider');
  });

  it('with wages.edit the day rate is typed in DH and sent in centimes', async () => {
    const { user, calls } = renderAt('/a/pointage/journaliers', { permissions: [...OFFICE, 'wages.view', 'wages.edit'] });
    const omar = (await screen.findByRole('heading', { name: 'Omar Nouri' })).closest('li') as HTMLElement;
    await user.click(within(omar).getByRole('button', { name: 'Accepter' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Taux journalier'), '150');
    await user.type(within(dialog).getByLabelText('N° CNSS'), '99-887 76');
    await user.clear(within(dialog).getByLabelText('N° de CIN'));
    await user.type(within(dialog).getByLabelText('N° de CIN'), 'bb 33=4455');
    await user.click(within(dialog).getByRole('button', { name: 'Accepter' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('N° de CIN non valide');
    await user.clear(within(dialog).getByLabelText('N° de CIN'));
    await user.type(within(dialog).getByLabelText('N° de CIN'), 'bb-334.455');
    await user.click(within(dialog).getByRole('button', { name: 'Accepter' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('workers.accept')[0]!.input).toMatchObject({ dayRateCentimes: 15_000, cnssNumber: '9988776', idNumber: 'BB334455' });
  });

  it('the ID card only on demand, through the Drive; refuse with a reason', async () => {
    const { user, calls } = renderAt('/a/pointage/journaliers', { permissions: OFFICE });
    const omar = (await screen.findByRole('heading', { name: 'Omar Nouri' })).closest('li') as HTMLElement;
    expect(calls('drive_documents.get')).toHaveLength(0);
    await user.click(within(omar).getByRole('button', { name: 'Voir la carte' }));
    expect(await screen.findByRole('img', { name: "Carte d'identité de Omar Nouri" })).toBeInTheDocument();
    expect(calls('drive_documents.get')[0]!.input).toEqual({ id: ID_DOCS.omar });
    await user.click(screen.getAllByRole('button', { name: 'Fermer' }).at(-1)!);
    await user.click(within(omar).getByRole('button', { name: 'Refuser' }));
    const dialog = screen.getByRole('dialog', { name: 'Refuser Omar Nouri' });
    await user.type(within(dialog).getByLabelText('Motif'), 'Pas venu.');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('workers.reject')[0]!.input).toEqual({ proposalId: PROPOSALS.omar, note: 'Pas venu.', deleteIdNumber: false, clientEventId: expect.any(String) });
  });

  it('refuse: "Garder la CIN" by default sends a plain refusal; "Supprimer la CIN" warns it is forever and sends deleteIdNumber', async () => {
    const { user, calls } = renderAt('/a/pointage/journaliers', { permissions: OFFICE });
    const omar = (await screen.findByRole('heading', { name: 'Omar Nouri' })).closest('li') as HTMLElement;
    await user.click(within(omar).getByRole('button', { name: 'Refuser' }));
    const dialog = screen.getByRole('dialog', { name: 'Refuser Omar Nouri' });
    expect(within(dialog).getByRole('radio', { name: 'Garder la CIN' })).toBeChecked();
    expect(within(dialog).getByText(/Une fois supprimée, la CIN ne pourra pas être récupérée/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Motif'), 'Pas venu.');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('workers.reject')[0]!.input).toEqual({ proposalId: PROPOSALS.omar, note: 'Pas venu.', deleteIdNumber: false, clientEventId: expect.any(String) });
    // kept: the refused list offers to delete it later, with the same warning
    await user.selectOptions(screen.getByRole('combobox', { name: 'Afficher' }), 'refuse');
    const refused = (await screen.findByRole('heading', { name: 'Omar Nouri' })).closest('li') as HTMLElement;
    expect(within(refused).getByText('CIN : •••• 4455')).toBeInTheDocument();
    await user.click(within(refused).getByRole('button', { name: 'Supprimer la CIN' }));
    const confirm = screen.getByRole('dialog', { name: 'Supprimer la CIN de Omar Nouri' });
    expect(confirm).toHaveTextContent('ne pourra pas être récupérée');
    await user.click(within(confirm).getByRole('button', { name: 'Supprimer définitivement' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('workers.delete_id_number')[0]!.input).toEqual({ proposalId: PROPOSALS.omar });
    expect(within((await screen.findByRole('heading', { name: 'Omar Nouri' })).closest('li') as HTMLElement).queryByText(/CIN :/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Supprimer la CIN' })).toBeNull();
  });

  it('refuse and delete the CIN at once: deleteIdNumber true; a server without it says so and nothing is refused', async () => {
    const { user, calls } = renderAt('/a/pointage/journaliers', { permissions: OFFICE });
    const omar = (await screen.findByRole('heading', { name: 'Omar Nouri' })).closest('li') as HTMLElement;
    await user.click(within(omar).getByRole('button', { name: 'Refuser' }));
    const dialog = screen.getByRole('dialog', { name: 'Refuser Omar Nouri' });
    await user.click(within(dialog).getByRole('radio', { name: 'Supprimer la CIN' }));
    // deleting for good: Refuser reads as a danger, not as the normal blue answer
    expect(within(dialog).getByRole('button', { name: 'Refuser' })).toHaveAttribute('data-destructive', 'true');
    expect(within(dialog).getByRole('button', { name: 'Refuser' })).toHaveClass('o-btn--secondary');
    await user.type(within(dialog).getByLabelText('Motif'), 'Faux papiers.');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('workers.reject')[0]!.input).toEqual({ proposalId: PROPOSALS.omar, note: 'Faux papiers.', deleteIdNumber: true, clientEventId: expect.any(String) });
  });

  it('refuse after a network failure: the same clientEventId goes again', async () => {
    const { user, calls } = renderAt('/a/pointage/journaliers', { permissions: OFFICE, first: [failure(workersReject, 503, 'internal')] });
    const omar = (await screen.findByRole('heading', { name: 'Omar Nouri' })).closest('li') as HTMLElement;
    await user.click(within(omar).getByRole('button', { name: 'Refuser' }));
    const dialog = screen.getByRole('dialog', { name: 'Refuser Omar Nouri' });
    await user.type(within(dialog).getByLabelText('Motif'), 'Pas venu.');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Pas de réseau');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [a, b] = calls('workers.reject').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(a).toBe(b);
  });

  it('without employees.view no card button (the server sends no document id)', async () => {
    renderAt('/a/pointage/journaliers', { permissions: OFFICE, server: { employeesView: false } });
    await screen.findByRole('heading', { name: 'Omar Nouri' });
    expect(screen.queryByRole('button', { name: 'Voir la carte' })).toBeNull();
  });
});

describe('M-PT-12 État du mois', () => {
  it('days per worker and site, red "Sans n° CNSS", no gross without wages.view', async () => {
    renderAt('/a/pointage/mois', { permissions: OFFICE });
    const table = await screen.findByRole('table');
    expect(within(table).queryByRole('columnheader', { name: 'Brut' })).toBeNull();
    const brahim = within(table).getByText('Brahim Ouali').closest('tr') as HTMLElement;
    expect(brahim).toHaveTextContent('Sans n° CNSS');
    expect(brahim).toHaveTextContent('Villa Anfa : 11 j + 2 ½ j');
    expect(screen.getByText(/2 ouvriers ont travaillé sans n° CNSS : Brahim Ouali, Rachid Fassi./)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/DH/);
    expect(screen.getByText('novembre 2026')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mois suivant' })).toBeDisabled();
    // 2026-12-18 info sweep: the limit stays written, how the days are counted is behind the "i"
    expect(screen.getByText(/la paie et les cotisations sont calculées à part/)).toBeVisible();
    const how = screen.getByText('Jours comptés sur les feuilles validées.');
    expect(how).not.toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Information : Mode de calcul' }));
    expect(how).toBeVisible();
  });

  it('the gross comes from the server with wages.view; CSV export', async () => {
    const created: Blob[] = [];
    URL.createObjectURL = vi.fn((b: Blob) => {
      created.push(b);
      return 'blob:x';
    });
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { user, calls } = renderAt('/a/pointage/mois', { permissions: [...OFFICE, 'wages.view'], server: { wagesView: true } });
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Brut' })).toBeInTheDocument();
    const ahmed = within(table).getByText('Ahmed Benali').closest('tr') as HTMLElement;
    // 25 000 x (13 + 1/2) = 337 500 centimes: the server's figure, shown as it is
    expect(ahmed.textContent?.replace(/\s/g, '')).toContain('3375,00');
    await user.click(screen.getByRole('button', { name: 'Exporter (CSV)' }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(calls('attendance.export')[0]!.input).toEqual({ year: 2026, month: 11 });
    expect(await created[0]!.text()).toContain('Brut (centimes)');
    click.mockRestore();
    // the "no contribution" limit stays written; the gross formula opens from the "i"
    expect(screen.getByText("Aucune cotisation n'est calculée ici.")).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Mode de calcul' }));
    expect(screen.getByText(/Brut = taux journalier × jours/)).toBeVisible();
  });

  it('Pointage -> Paie: the link to the same month shows only with payroll.view and opens the run of that month', async () => {
    const runId = '00000000-0000-4000-8000-00000000a011';
    const rows = [{ id: runId, year: 2026, month: 11, kind: 'principal', status: 'brouillon', computedAt: null, checkedAt: null, stale: false, people: 3, included: 2, grossCentimes: 1_001_000, netToPayCentimes: 928_430, employerTotalCentimes: 202_595 }] satisfies OpOutput<typeof payrollRunsList>;
    const { user, router } = renderAt('/a/pointage/mois', { permissions: [...OFFICE, 'payroll.view'], first: [fixture(payrollRunsList, rows)] });
    await screen.findByRole('table');
    const link = await screen.findByRole('link', { name: 'Préparer la paie de ce mois' });
    await waitFor(() => expect(link).toHaveAttribute('href', `/a/paie/mois?run=${runId}`));
    await user.click(link);
    expect(router.state.location.pathname).toBe('/a/paie/mois');
  });

  it('Pointage -> Paie: no link without payroll.view; the month list when that month has no run', async () => {
    renderAt('/a/pointage/mois', { permissions: OFFICE });
    await screen.findByRole('table');
    expect(screen.queryByRole('link', { name: 'Préparer la paie de ce mois' })).toBeNull();
    cleanup();
    renderAt('/a/pointage/mois', { permissions: [...OFFICE, 'payroll.view'], first: [fixture(payrollRunsList, [])] });
    expect(await screen.findByRole('link', { name: 'Préparer la paie de ce mois' })).toHaveAttribute('href', '/a/paie/mois');
  });

  it('an empty month is said plainly', async () => {
    const { user } = renderAt('/a/pointage/mois', { permissions: OFFICE });
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Mois précédent' }));
    expect(await screen.findByText('Aucun jour validé ce mois')).toBeInTheDocument();
    expect(PEOPLE.me.name).toBe('Samir Démo');
  });

  it('without employees.view: hides CIN and CNSS columns, never shows false "Sans n° CNSS" on registered workers, keeps accurate banner (#94)', async () => {
    renderAt('/a/pointage/mois', { permissions: ['attendance.approve', 'sites.view'], server: { employeesView: false } });
    const table = await screen.findByRole('table');
    expect(within(table).queryByRole('columnheader', { name: 'CIN' })).toBeNull();
    expect(within(table).queryByRole('columnheader', { name: 'N° CNSS' })).toBeNull();
    const ahmed = within(table).getByText('Ahmed Benali').closest('tr') as HTMLElement;
    expect(ahmed).not.toHaveTextContent('Sans n° CNSS');
    expect(document.body.textContent).not.toMatch(/BE123456|1234567/);
    expect(screen.getByText(/2 ouvriers ont travaillé sans n° CNSS : Brahim Ouali, Rachid Fassi./)).toBeInTheDocument();
  });
});
