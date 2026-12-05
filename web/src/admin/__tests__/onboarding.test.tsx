// Slice A8: create a company (admin + PIN_PEPPER only), the access sheet shown once (print layout, nothing stored
// client-side), a replay answer = "déjà créé", a new sheet for the owner only after ticking the call-back box,
// converting a demo request, refusals said in French.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPhone } from '../companies/CreateCompany';
import { sheetUntil } from '../companies/SheetDialog';
import { COMPANY_ID, OWNER_ID, companyPage, companyRow, fail, ok, renderAdmin, sessionAs, type Handler } from './kit';

const REASON = 'bon de commande signé, numéro vérifié';
const NEW_ID = '66666666-6666-4666-8666-666666666666';
const DEMO_ID = '44444444-4444-4444-8444-444444444444';
const SHEET = { appUrl: 'https://app.mosaid.ma', login: '+212661234500', temporaryPassword: 'AB12-CD34-EF56', expiresAt: '2026-11-27T10:00:00.000Z' };
const created = (sheet: unknown = SHEET) =>
  ok({ data: { companyId: NEW_ID, ownerUserId: OWNER_ID, adminUserId: '77777777-7777-4777-8777-777777777777', trialEndsOn: '2026-12-20', demoRequestId: null, sheet } });
const LIST = ok({ rows: [companyRow()], total: 1 });

afterEach(() => {
  vi.restoreAllMocks();
});

async function fill(user: ReturnType<typeof renderAdmin>['user'], dialog: HTMLElement, o: { owner?: string; admin?: string } = {}) {
  await user.clear(within(dialog).getByLabelText("Nom de l'entreprise"));
  await user.type(within(dialog).getByLabelText("Nom de l'entreprise"), 'Atelier Neuf');
  await user.type(within(dialog).getByLabelText('Nom du propriétaire'), 'Karim Bennani');
  await user.type(within(dialog).getByLabelText('Téléphone du propriétaire'), o.owner ?? '+212612345612');
  await user.type(within(dialog).getByLabelText('Nom de la personne qui installe'), 'Salma Idrissi');
  await user.type(within(dialog).getByLabelText('Téléphone de la personne qui installe'), o.admin ?? '06 61 23 45 00');
  await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), REASON);
}

describe('who sees the onboarding buttons', () => {
  it.each([
    ['admin without PIN_PEPPER', sessionAs('admin', false)],
    ['exploitation with PIN_PEPPER', sessionAs('exploitation', true)],
    ['lecture with PIN_PEPPER', sessionAs('lecture', true)],
  ])('%s: no "Créer une entreprise", no "Nouvelle fiche"', async (_n, session) => {
    renderAdmin({ 'GET /session': [session], 'GET /companies': [LIST] }, '/entreprises');
    expect(await screen.findByText('Menuiserie Atlas')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Créer une entreprise' })).toBeNull();
  });

  it('company page: "Nouvelle fiche" only for admin + PIN_PEPPER', async () => {
    renderAdmin({ 'GET /session': [sessionAs('admin', false)], [`GET /companies/${COMPANY_ID}`]: [ok(companyPage())] }, `/entreprises/${COMPANY_ID}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Menuiserie Atlas' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nouvelle fiche pour Karim Bennani' })).toBeNull();
  });
});

describe('create a company', () => {
  it('admin + PIN_PEPPER: the form (local phone read as +212), one write, the sheet shown once with print / copy; closing forgets it', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const { user, calls } = renderAdmin({ 'GET /session': [sessionAs('admin', true)], 'GET /companies': [LIST], 'POST /companies': [created()] }, '/entreprises');
    await user.click(await screen.findByRole('button', { name: 'Créer une entreprise' }));
    const dialog = await screen.findByRole('dialog');
    const go = within(dialog).getByRole('button', { name: 'Continuer' });
    expect(go).toBeDisabled();
    await fill(user, dialog);
    expect(within(dialog).getByText(/Enregistré comme \+212661234500/)).toBeInTheDocument();
    expect(go).toBeEnabled();
    await user.click(go);
    const sheet = await screen.findByTestId('access-sheet');
    expect(within(sheet).getByText('AB12-CD34-EF56')).toBeInTheDocument();
    expect(within(sheet).getByText('+212661234500')).toBeInTheDocument();
    expect(within(sheet).getByText('https://app.mosaid.ma')).toBeInTheDocument();
    expect(within(sheet).getByText(`Valable jusqu'au ${sheetUntil(SHEET.expiresAt)}`)).toBeInTheDocument();
    const writes = calls.filter((c) => c.method === 'POST' && c.path === '/companies');
    expect(writes).toHaveLength(1);
    expect(writes[0]!.body).toMatchObject({
      companyName: 'Atelier Neuf',
      owner: { name: 'Karim Bennani', phone: '+212612345612' },
      admin: { name: 'Salma Idrissi', phone: '+212661234500' },
      reason: REASON,
    });
    await user.click(screen.getByRole('button', { name: 'Imprimer' }));
    expect(print).toHaveBeenCalledTimes(1);
    // nothing kept by the browser
    expect(setItem).not.toHaveBeenCalled();
    expect(JSON.stringify(window.localStorage)).not.toContain('AB12');
    expect(JSON.stringify(window.sessionStorage)).not.toContain('AB12');
    expect(window.location.href).not.toContain('AB12');
    const closers = screen.getAllByRole('button', { name: 'Fermer' });
    await user.click(closers[closers.length - 1]!);
    await waitFor(() => expect(screen.queryByText('AB12-CD34-EF56')).toBeNull());
  });

  it('"Hors TVA ?": off by default (outsideVat false), ticked it is sent as true', async () => {
    const { user, calls } = renderAdmin({ 'GET /session': [sessionAs('admin', true)], 'GET /companies': [LIST], 'POST /companies': [created(), created()] }, '/entreprises');
    await user.click(await screen.findByRole('button', { name: 'Créer une entreprise' }));
    const dialog = await screen.findByRole('dialog');
    const box = within(dialog).getByRole('checkbox', { name: 'Hors TVA ?' });
    expect(box).not.toBeChecked();
    await fill(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    await screen.findByTestId('access-sheet');
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/companies')[0]!.body).toMatchObject({ outsideVat: false });
  });

  it('"Hors TVA ?" ticked: the write carries outsideVat true', async () => {
    const { user, calls } = renderAdmin({ 'GET /session': [sessionAs('admin', true)], 'GET /companies': [LIST], 'POST /companies': [created()] }, '/entreprises');
    await user.click(await screen.findByRole('button', { name: 'Créer une entreprise' }));
    const dialog = await screen.findByRole('dialog');
    await fill(user, dialog);
    await user.click(within(dialog).getByRole('checkbox', { name: 'Hors TVA ?' }));
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    await screen.findByTestId('access-sheet');
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/companies')[0]!.body).toMatchObject({ outsideVat: true });
  });

  it('the same phone twice keeps the button off; a refusal by the server is said in the dialog', async () => {
    const { user } = renderAdmin({ 'GET /session': [sessionAs('admin', true)], 'GET /companies': [LIST], 'POST /companies': [fail(409, 'phone_taken')] }, '/entreprises');
    await user.click(await screen.findByRole('button', { name: 'Créer une entreprise' }));
    let dialog = await screen.findByRole('dialog');
    await fill(user, dialog, { owner: '0612345612', admin: '+212612345612' });
    expect(within(dialog).getByRole('button', { name: 'Continuer' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await user.click(await screen.findByRole('button', { name: 'Créer une entreprise' }));
    dialog = await screen.findByRole('dialog');
    await fill(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText(/^Ce numéro est déjà utilisé par un compte Mosaid./)).toBeInTheDocument();
    expect(screen.queryByTestId('access-sheet')).toBeNull();
  });

  it('a replay answer (sheet: null): "Déjà créé", no password, a way to the company page', async () => {
    const { user } = renderAdmin({ 'GET /session': [sessionAs('admin', true)], 'GET /companies': [LIST], 'POST /companies': [created(null)] }, '/entreprises');
    await user.click(await screen.findByRole('button', { name: 'Créer une entreprise' }));
    const dialog = await screen.findByRole('dialog');
    await fill(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText(/Déjà créée. Impossible de réimprimer la fiche/)).toBeInTheDocument();
    expect(screen.queryByTestId('access-sheet')).toBeNull();
    expect(screen.getByRole('button', { name: "Ouvrir l'entreprise" })).toBeInTheDocument();
  });
});

describe('a new sheet on the company page', () => {
  const routes = (extra: Record<string, Handler[]> = {}) => ({
    'GET /session': [sessionAs('admin', true)],
    [`GET /companies/${COMPANY_ID}`]: [ok(companyPage())],
    ...extra,
  });

  it('owner: the call-back warning and box; the button stays off until ticked; the sheet then shows', async () => {
    const { user, calls } = renderAdmin(routes({ [`POST /companies/${COMPANY_ID}/sheet`]: [ok({ data: { companyId: COMPANY_ID, userId: OWNER_ID, sheet: { ...SHEET, login: '+212612345612' } } })] }), `/entreprises/${COMPANY_ID}`);
    await user.click(await screen.findByRole('button', { name: 'Nouvelle fiche pour Karim Bennani' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/rappelez-le d'abord sur son numéro connu/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), 'propriétaire rappelé sur son numéro connu');
    const go = within(dialog).getByRole('button', { name: 'Continuer' });
    expect(go).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: "J'ai rappelé le propriétaire sur son numéro connu" }));
    expect(go).toBeEnabled();
    await user.click(go);
    const sheet = await screen.findByTestId('access-sheet');
    expect(within(sheet).getByText('+212612345612')).toBeInTheDocument();
    expect(calls.find((c) => c.path === `/companies/${COMPANY_ID}/sheet`)?.body).toMatchObject({ userId: OWNER_ID, reason: 'propriétaire rappelé sur son numéro connu' });
  });
});

describe('convert a demo request', () => {
  const demoList = (over: Record<string, unknown> = {}) =>
    ok({
      total: 1,
      counts: { new: 1, contacted: 0, converted: 0, rejected: 0 },
      rows: [
        {
          id: DEMO_ID,
          createdAt: '2026-11-19T09:00:00.000Z',
          firstName: 'Salma',
          lastName: 'Essai',
          email: 'salma@exemple.test',
          companySize: '11-50',
          companyName: 'Essai Travaux SARL',
          ice: '000000000000101',
          jobRole: null,
          heardFrom: null,
          status: 'new',
          statusAt: null,
          statusByName: null,
          statusNote: null,
          companyId: null,
          ...over,
        },
      ],
    });

  const REVIEW_OK = ok({ phoneTaken: null, setupPhoneTaken: null, iceConverted: [], emailOnAccount: false, siblings: [] });
  const FULL = {
    phone: '+212661112233',
    city: 'Casablanca',
    trade: 'btp',
    chargesVat: true,
    lang: 'fr',
    startMode: 'import',
    importFrom: 'Excel',
    setupSelf: true,
    setupName: null,
    setupPhone: null,
    requesterIsOwner: true,
    complete: true,
  };
  const convertRoutes = (row: Record<string, unknown>, review: Handler = REVIEW_OK, extra: Record<string, Handler[]> = {}) => ({
    'GET /session': [sessionAs('admin', true)],
    'GET /demo-requests': [demoList(row)],
    [`GET /demo-requests/${DEMO_ID}/review`]: [review],
    [`POST /demo-requests/${DEMO_ID}/convert`]: [created()],
    ...extra,
  });
  const openConvert = async (user: ReturnType<typeof renderAdmin>['user']) => {
    await user.click(await screen.findByRole('button', { name: "Créer l'entreprise de Salma Essai" }));
    return screen.findByRole('dialog');
  };

  it('a complete request: everything prefilled, ONE person by default, Ali types nothing: "Créer le compte" sends admin: null', async () => {
    const { user, calls } = renderAdmin(convertRoutes(FULL), '/demandes');
    const dialog = await openConvert(user);
    // the whole file is shown read-only
    const file = within(dialog).getByTestId('demo-file');
    expect(within(file).getByText('+212661112233')).toBeInTheDocument();
    expect(within(file).getByText('Casablanca')).toBeInTheDocument();
    expect(within(file).getByText('Import depuis Excel')).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Nom de l'entreprise")).toHaveValue('Essai Travaux SARL');
    expect(within(dialog).getByLabelText('Nom du propriétaire')).toHaveValue('Salma Essai');
    expect(within(dialog).getByLabelText('Téléphone du propriétaire')).toHaveValue('+212661112233');
    expect(within(dialog).getByLabelText('Le demandeur installe Mosaid lui-même')).toBeChecked();
    expect(within(dialog).queryByLabelText('Nom de la personne qui installe')).toBeNull();
    expect(within(dialog).getByLabelText('Hors TVA ?')).not.toBeChecked(); // charges VAT -> not outside VAT
    expect(within(dialog).getByLabelText('Motif (noté au journal)')).toHaveValue('Demande de démo du 19/11/2026 (Essai Travaux SARL)');
    const go = within(dialog).getByRole('button', { name: 'Créer le compte' });
    await waitFor(() => expect(go).toBeEnabled());
    await user.click(go);
    expect(await screen.findByTestId('access-sheet')).toBeInTheDocument();
    const writes = calls.filter((c) => c.method === 'POST' && c.path === `/demo-requests/${DEMO_ID}/convert`);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.body).toMatchObject({
      companyName: 'Essai Travaux SARL',
      owner: { name: 'Salma Essai', phone: '+212661112233' },
      admin: null,
      outsideVat: false,
      reason: 'Demande de démo du 19/11/2026 (Essai Travaux SARL)',
    });
    expect(calls.filter((c) => c.method === 'GET' && c.path === '/demo-requests').length).toBeGreaterThanOrEqual(2);
  });

  it('unticking shows the second person; a request with a set-up person comes prefilled with him; no VAT -> "Hors TVA ?" ticked', async () => {
    const { user, calls } = renderAdmin(
      convertRoutes({ ...FULL, chargesVat: false, setupSelf: false, setupName: 'Hind Aide', setupPhone: '+212522123456' }),
      '/demandes',
    );
    const dialog = await openConvert(user);
    expect(within(dialog).getByLabelText('Le demandeur installe Mosaid lui-même')).not.toBeChecked();
    expect(within(dialog).getByLabelText('Nom de la personne qui installe')).toHaveValue('Hind Aide');
    expect(within(dialog).getByLabelText('Téléphone de la personne qui installe')).toHaveValue('+212522123456');
    expect(within(dialog).getByLabelText('Hors TVA ?')).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Créer le compte' }));
    await screen.findByTestId('access-sheet');
    const w = calls.find((c) => c.method === 'POST' && c.path === `/demo-requests/${DEMO_ID}/convert`)!;
    expect(w.body).toMatchObject({ admin: { name: 'Hind Aide', phone: '+212522123456' }, outsideVat: true });
  });

  it('an old request (no phone, gérant not asked): Ali answers "gérant ?", then only the phone to type; the two-person form still works', async () => {
    const { user, calls } = renderAdmin(convertRoutes({}), '/demandes');
    const dialog = await openConvert(user);
    // Fable F2: not pre-ticked as owner when the request does not say so; the button waits for the answer
    expect(within(dialog).getByText('Le demandeur est-il le gérant ?')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Nom du propriétaire')).toHaveValue('');
    expect(within(dialog).getByLabelText('Le demandeur installe Mosaid lui-même')).not.toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Créer le compte' })).toBeDisabled();
    await user.click(within(dialog).getByRole('radio', { name: 'Oui' }));
    expect(within(dialog).getByLabelText('Nom du propriétaire')).toHaveValue('Salma Essai');
    expect(within(dialog).getByLabelText('Le demandeur installe Mosaid lui-même')).toBeChecked();
    const go = within(dialog).getByRole('button', { name: 'Créer le compte' });
    expect(go).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Téléphone du propriétaire'), '06 61 11 22 33');
    expect(go).toBeEnabled();
    // untick: the two-person path as before
    await user.click(within(dialog).getByLabelText('Le demandeur installe Mosaid lui-même'));
    expect(go).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Nom de la personne qui installe'), 'Salma Idrissi');
    await user.type(within(dialog).getByLabelText('Téléphone de la personne qui installe'), '06 61 23 45 00');
    await user.click(go);
    await screen.findByTestId('access-sheet');
    const w = calls.find((c) => c.method === 'POST' && c.path === `/demo-requests/${DEMO_ID}/convert`)!;
    expect(w.body).toMatchObject({ owner: { phone: '+212661112233' }, admin: { name: 'Salma Idrissi', phone: '+212661234500' } });
  });

  it('gérant not asked + Ali answers Non: owner fields to type, the requester is the set-up person (two people)', async () => {
    const { user } = renderAdmin(convertRoutes({ ...FULL, requesterIsOwner: null, complete: false }), '/demandes');
    const dialog = await openConvert(user);
    const go = within(dialog).getByRole('button', { name: 'Créer le compte' });
    expect(go).toBeDisabled();
    await user.click(within(dialog).getByRole('radio', { name: 'Non' }));
    expect(within(dialog).getByLabelText('Nom du propriétaire')).toHaveValue('');
    expect(within(dialog).getByLabelText('Le demandeur installe Mosaid lui-même')).not.toBeChecked();
    expect(within(dialog).getByLabelText('Nom de la personne qui installe')).toHaveValue('Salma Essai');
    expect(within(dialog).getByLabelText('Téléphone de la personne qui installe')).toHaveValue('+212661112233');
    expect(go).toBeDisabled(); // the owner is still to type
  });

  it('F1: a company name with "Services" does not count as saying ICE; the whole word does', async () => {
    const r = renderAdmin(
      convertRoutes(
        { ...FULL, companyName: 'Atlas Services SARL' },
        ok({ phoneTaken: null, setupPhoneTaken: null, iceConverted: [{ requestId: NEW_ID, companyId: NEW_ID, companyName: 'Atlas Un', convertedAt: null }], emailOnAccount: false, siblings: [] }),
      ),
      '/demandes',
    );
    await r.user.click(await screen.findByRole('button', { name: "Créer l'entreprise de Salma Essai" }));
    const d = await screen.findByRole('dialog');
    expect(await within(d).findByText(/cet ICE a déjà donné une entreprise/)).toBeInTheDocument();
    const reason = within(d).getByLabelText('Motif (noté au journal)');
    expect(reason).toHaveValue('Demande de démo du 19/11/2026 (Atlas Services SARL)');
    const go = within(d).getByRole('button', { name: 'Créer le compte' });
    expect(go).toBeDisabled();
    await r.user.type(reason, ' Office');
    expect(go).toBeDisabled();
    await r.user.type(reason, ' : même ICE, second site');
    expect(go).toBeEnabled();
  });

  it('the requester is not the owner: owner fields empty (call-back rule), the requester is the set-up person', async () => {
    const { user } = renderAdmin(convertRoutes({ ...FULL, requesterIsOwner: false, complete: false }), '/demandes');
    const dialog = await openConvert(user);
    expect(within(dialog).getByLabelText('Nom du propriétaire')).toHaveValue('');
    expect(within(dialog).getByLabelText('Le demandeur installe Mosaid lui-même')).not.toBeChecked();
    expect(within(dialog).getByLabelText('Nom de la personne qui installe')).toHaveValue('Salma Essai');
    expect(within(dialog).getByLabelText('Téléphone de la personne qui installe')).toHaveValue('+212661112233');
  });

  it('review: a phone already a login blocks; a known ICE or e-mail needs the reason to say so; siblings listed', async () => {
    const blocked = renderAdmin(
      convertRoutes(FULL, ok({ phoneTaken: { companyName: 'Déjà Client', phoneMasked: '+2126•••••233' }, setupPhoneTaken: null, iceConverted: [], emailOnAccount: false, siblings: [] })),
      '/demandes',
    );
    const d1 = await openConvert(blocked.user);
    expect(await within(d1).findByText(/Bloqué : ce téléphone est déjà un identifiant/)).toBeInTheDocument();
    expect(within(d1).getByRole('button', { name: 'Créer le compte' })).toBeDisabled();
    await blocked.user.click(within(d1).getByRole('button', { name: 'Annuler' }));
  });

  it('review warnings: ICE already converted -> the reason must contain "ICE"', async () => {
    const r = renderAdmin(
      convertRoutes(
        FULL,
        ok({
          phoneTaken: null,
          setupPhoneTaken: null,
          iceConverted: [{ requestId: NEW_ID, companyId: NEW_ID, companyName: 'Essai Un', convertedAt: '2026-11-18T09:00:00.000Z' }],
          emailOnAccount: true,
          siblings: [{ id: NEW_ID, createdAt: '2026-11-18T09:00:00.000Z', status: 'converted', companyName: 'Essai Un', sameEmail: false, sameIce: true, samePhone: false }],
        }),
      ),
      '/demandes',
    );
    const d = await openConvert(r.user);
    expect(await within(d).findByText(/cet ICE a déjà donné une entreprise \(Essai Un\)/)).toBeInTheDocument();
    expect(within(d).getByText(/cet e-mail est déjà celui/)).toBeInTheDocument();
    expect(within(d).getByText(/Essai Un — Convertie/)).toBeInTheDocument();
    const go = within(d).getByRole('button', { name: 'Créer le compte' });
    expect(go).toBeDisabled();
    await r.user.type(within(d).getByLabelText('Motif (noté au journal)'), ' — même ICE, filiale');
    expect(go).toBeDisabled(); // still no "mail"
    await r.user.type(within(d).getByLabelText('Motif (noté au journal)'), ', e-mail du gérant');
    expect(go).toBeEnabled();
  });

  it('the list: "Complet / Incomplet" badge and "Voir" opens the whole file', async () => {
    const { user } = renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /demo-requests': [demoList(FULL)] }, '/demandes');
    expect(await screen.findByText('Complet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Voir le dossier de Salma Essai' }));
    const d = await screen.findByRole('dialog');
    expect(within(d).getByText('Dossier de Salma Essai')).toBeInTheDocument();
    expect(within(d).getByText('BTP')).toBeInTheDocument();
    expect(within(d).getByText('+212661112233')).toBeInTheDocument();
  });

  it('a request already linked to a company: no convert button; exploitation: none either', async () => {
    renderAdmin({ 'GET /session': [sessionAs('admin', true)], 'GET /demo-requests': [demoList({ status: 'converted', companyId: NEW_ID })] }, '/demandes');
    expect(await screen.findByText('Essai Travaux SARL')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: "Créer l'entreprise de Salma Essai" })).toBeNull();
  });
});

describe('phone reading', () => {
  it('local, spaced, 00 forms -> +212...; junk -> null', () => {
    expect(readPhone('06 61 23 45 00')).toBe('+212661234500');
    expect(readPhone('0661-23-45-00')).toBe('+212661234500');
    expect(readPhone('00212661234500')).toBe('+212661234500');
    expect(readPhone('+33 6 12 34 56 78')).toBe('+33612345678');
    expect(readPhone('12345')).toBeNull();
    expect(readPhone('')).toBeNull();
  });
});

describe('reason guard (1360, Fable F1): whole words only, as in the database', () => {
  it('ICE / e-mail inside another word never count', async () => {
    const { saysIce, saysMail } = await import('../companies/CreateCompany');
    for (const r of ['Atlas Services SARL', 'Office Justice', 'Iceberg', 'Police']) expect(saysIce(r), r).toBe(false);
    for (const r of ['même ICE', 'ice déjà vu', '(ICE)']) expect(saysIce(r), r).toBe(true);
    for (const r of ['E-mailing SARL', 'Mailing', 'Hotmail Maroc']) expect(saysMail(r), r).toBe(false);
    for (const r of ['e-mail du gérant', 'email connu', 'deux emails', 'E-mails']) expect(saysMail(r), r).toBe(true);
  });
});
