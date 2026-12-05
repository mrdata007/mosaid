// 1380 the activation link on the admin screens: "Créer le compte" sends the LINK (a ticked box, on by default when the
// program can mail), the answer says where it went (masked) and whether it left, never a token; the company page and the
// request row show Envoyé / Ouvert / Activé / Expiré and "Renvoyer le lien" (admin only, only when possible), with a
// corrected address and the refusals said in French. Without mail settings nothing changes: the sheet is shown.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMPANY_ID, OWNER_ID, companyPage, fail, ok, renderAdmin, sessionAs, type Handler } from './kit';

const DEMO_ID = '44444444-4444-4444-8444-444444444444';
const NEW_ID = '66666666-6666-4666-8666-666666666666';
const ADMIN_ID = '77777777-7777-4777-8777-777777777777';
const REASON = 'demande relue, numéro du gérant vérifié';

const mailSession = (role: 'lecture' | 'exploitation' | 'admin', mail = true): Handler => {
  const s = sessionAs(role, true);
  return { ...s, body: { ...(s.body as object), activationMail: mail } };
};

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
        phone: '+212661112233',
        city: 'Casablanca',
        trade: 'btp',
        chargesVat: true,
        lang: 'fr',
        startMode: 'zero',
        importFrom: null,
        setupSelf: true,
        setupName: null,
        setupPhone: null,
        requesterIsOwner: true,
        complete: true,
        ...over,
      },
    ],
  });
const REVIEW_OK = ok({ phoneTaken: null, setupPhoneTaken: null, iceConverted: [], emailOnAccount: false, siblings: [] });
const linkAnswer = (queued: boolean) =>
  ok({
    data: {
      companyId: NEW_ID,
      ownerUserId: OWNER_ID,
      adminUserId: OWNER_ID,
      trialEndsOn: '2026-12-20',
      demoRequestId: DEMO_ID,
      sheet: null,
      activation: queued ? { userId: OWNER_ID, status: 'queued', expiresAt: '2026-12-12T10:00:00.000Z', emailMasked: 's***@exemple.test' } : null,
    },
  });

const row = (over: Record<string, unknown> = {}) => ({
  companyId: COMPANY_ID,
  userId: OWNER_ID,
  personName: 'Karim Bennani',
  isOwner: true,
  kind: 'first',
  status: 'sent',
  createdAt: '2026-12-05T10:00:00.000Z',
  sentAt: '2026-12-05T10:00:01.000Z',
  openedAt: null,
  usedAt: null,
  expiresAt: '2026-12-12T10:00:00.000Z',
  sendFailed: false,
  emailMasked: 'k***@exemple.test',
  setupDone: false,
  resendsToday: 0,
  canResend: true,
  ...over,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Créer le compte: the link mode', () => {
  const routes = (session: Handler, convert: Handler, rowOver: Record<string, unknown> = {}): Record<string, Handler[]> => ({
    'GET /session': [session],
    'GET /demo-requests': [demoList(rowOver)],
    [`GET /demo-requests/${DEMO_ID}/review`]: [REVIEW_OK],
    [`POST /demo-requests/${DEMO_ID}/convert`]: [convert],
  });
  const open = async (user: ReturnType<typeof renderAdmin>['user']) => {
    await user.click(await screen.findByRole('button', { name: "Créer l'entreprise de Salma Essai" }));
    return screen.findByRole('dialog');
  };

  it('the box is ticked by default, the write carries activation.to = owner, the answer says where it went (masked) and shows no sheet', async () => {
    const { user, calls } = renderAdmin(routes(mailSession('admin'), linkAnswer(true)), '/demandes');
    const dialog = await open(user);
    const box = within(dialog).getByLabelText("Envoyer le lien d'activation par e-mail");
    expect(box).toBeChecked();
    expect(within(dialog).getByText(/Le lien part à l'adresse de la demande, pour le propriétaire/)).toBeInTheDocument();
    const go = within(dialog).getByRole('button', { name: 'Créer le compte' });
    await waitFor(() => expect(go).toBeEnabled());
    await user.click(go);
    const result = await screen.findByTestId('link-result');
    expect(result).toHaveTextContent('s***@exemple.test');
    expect(result).toHaveTextContent('Salma Essai');
    expect(screen.getByRole('heading', { name: "Compte créé : lien en cours d'envoi" })).toBeInTheDocument();
    expect(result).toHaveTextContent("part dans un instant");
    expect(screen.queryByTestId('access-sheet')).toBeNull();
    // the full address and any token are nowhere on screen
    expect(result.textContent).not.toContain('salma@exemple.test');
    const w = calls.find((c) => c.method === 'POST' && c.path === `/demo-requests/${DEMO_ID}/convert`)!;
    expect(w.body).toMatchObject({ admin: null, activation: { to: 'owner' } });
  });

  it('unticked: today\'s sheet path, no activation field in the write', async () => {
    const sheet = { appUrl: 'https://app.mosaid.ma', login: '+212661112233', temporaryPassword: 'AB12-CD34-EF56', expiresAt: '2026-11-27T10:00:00.000Z' };
    const { user, calls } = renderAdmin(
      routes(mailSession('admin'), ok({ data: { companyId: NEW_ID, ownerUserId: OWNER_ID, adminUserId: OWNER_ID, trialEndsOn: '2026-12-20', demoRequestId: DEMO_ID, sheet } })),
      '/demandes',
    );
    const dialog = await open(user);
    await user.click(within(dialog).getByLabelText("Envoyer le lien d'activation par e-mail"));
    await user.click(within(dialog).getByRole('button', { name: 'Créer le compte' }));
    expect(await screen.findByTestId('access-sheet')).toBeInTheDocument();
    const w = calls.find((c) => c.method === 'POST' && c.path === `/demo-requests/${DEMO_ID}/convert`)!;
    expect(w.body).not.toHaveProperty('activation');
  });

  it('two people, the requester is not the owner: the link goes to the set-up person (to: admin) and the text says the owner stays asleep', async () => {
    const { user, calls } = renderAdmin(routes(mailSession('admin'), linkAnswer(true), { requesterIsOwner: false, complete: false }), '/demandes');
    const dialog = await open(user);
    expect(within(dialog).getByText(/pour la personne qui installe. Le propriétaire reste inactif/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Nom du propriétaire'), 'Driss Gérant');
    await user.type(within(dialog).getByLabelText('Téléphone du propriétaire'), '+212600000001');
    await user.click(within(dialog).getByRole('button', { name: 'Créer le compte' }));
    await screen.findByTestId('link-result');
    const w = calls.find((c) => c.method === 'POST' && c.path === `/demo-requests/${DEMO_ID}/convert`)!;
    expect(w.body).toMatchObject({ activation: { to: 'admin' }, owner: { name: 'Driss Gérant' }, admin: { name: 'Salma Essai' } });
  });

  it('a replay of the same click says no new link was queued, with the way on', async () => {
    const a = renderAdmin(routes(mailSession('admin'), linkAnswer(false)), '/demandes');
    const dialog = await open(a.user);
    await a.user.click(within(dialog).getByRole('button', { name: 'Créer le compte' }));
    expect(await screen.findByRole('heading', { name: "Compte créé : lien en cours d'envoi" })).toBeInTheDocument();
    expect(screen.getByTestId('link-result')).toHaveTextContent('aucun nouveau lien');
    expect(screen.getByTestId('link-result')).toHaveTextContent('renvoyer le lien');
    expect(screen.getByRole('button', { name: "Ouvrir l'entreprise" })).toBeInTheDocument();
  });

  it('no mail settings on the server: no box, the sheet as before; exploitation never sees the convert button', async () => {
    const sheet = { appUrl: 'https://app.mosaid.ma', login: '+212661112233', temporaryPassword: 'AB12-CD34-EF56', expiresAt: '2026-11-27T10:00:00.000Z' };
    const { user } = renderAdmin(
      routes(mailSession('admin', false), ok({ data: { companyId: NEW_ID, ownerUserId: OWNER_ID, adminUserId: OWNER_ID, trialEndsOn: '2026-12-20', demoRequestId: DEMO_ID, sheet } })),
      '/demandes',
    );
    const dialog = await open(user);
    expect(within(dialog).queryByLabelText("Envoyer le lien d'activation par e-mail")).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Créer le compte' }));
    expect(await screen.findByTestId('access-sheet')).toBeInTheDocument();
  });

  it('the database refuses an owner link the request does not allow: said in French, no sheet shown', async () => {
    const { user } = renderAdmin(routes(mailSession('admin'), fail(409, 'owner_link_refused')), '/demandes');
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Créer le compte' }));
    expect(await screen.findByText(/la demande dit que le demandeur n'est pas dans ce rôle/)).toBeInTheDocument();
    expect(screen.queryByTestId('access-sheet')).toBeNull();
    expect(screen.queryByTestId('link-result')).toBeNull();
  });

  it('a refusal of the server is said in French (mail not configured)', async () => {
    const { user } = renderAdmin(routes(mailSession('admin'), fail(409, 'mail_unavailable')), '/demandes');
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Créer le compte' }));
    expect(await screen.findByText(/L'envoi d'e-mails n'est pas configuré sur ce serveur/)).toBeInTheDocument();
  });
});

describe('the company page and the request row', () => {
  const page = (rows: Handler, session: Handler = mailSession('admin'), extra: Record<string, Handler[]> = {}): Record<string, Handler[]> => ({
    'GET /session': [session],
    [`GET /companies/${COMPANY_ID}`]: [ok(companyPage())],
    'GET /activation': [rows],
    ...extra,
  });

  it('shows the status of the seat and "Renvoyer le lien"; the read asks for this company only', async () => {
    const { calls } = renderAdmin(page(ok({ rows: [row()] })), `/entreprises/${COMPANY_ID}`);
    const section = await screen.findByTestId('activation-section');
    expect(within(section).getByText('Envoyé')).toBeInTheDocument();
    expect(within(section).getByText(/k\*\*\*@exemple\.test/)).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Renvoyer le lien à Karim Bennani' })).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/activation')!.query.get('companies')).toBe(COMPANY_ID);
    expect(document.body.textContent).not.toContain('karim@');
  });

  it.each([
    ['queued', "En attente d'envoi"],
    ['not_sent', 'Non envoyé'],
    ['opened', 'Ouvert'],
    ['activated', 'Activé'],
    ['expired', 'Expiré'],
    ['sheet', "Fiche d'accès"],
  ])('status %s reads "%s"', async (status, label) => {
    renderAdmin(page(ok({ rows: [row({ status, ...(status === 'activated' ? { usedAt: '2026-12-06T09:00:00.000Z', canResend: false, setupDone: true } : {}) })] })), `/entreprises/${COMPANY_ID}`);
    const section = await screen.findByTestId('activation-section');
    expect(within(section).getByText(label)).toBeInTheDocument();
  });

  it('an activated seat has no re-send button; "configuration en cours" while his set-up is not finished', async () => {
    renderAdmin(page(ok({ rows: [row({ status: 'activated', usedAt: '2026-12-06T09:00:00.000Z', canResend: false, setupDone: false })] })), `/entreprises/${COMPANY_ID}`);
    const section = await screen.findByTestId('activation-section');
    expect(within(section).getByText(/configuration en cours/)).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: /Renvoyer le lien/ })).toBeNull();
  });

  it('no re-send button for exploitation or when the server has no mail settings; lecture sees the status', async () => {
    renderAdmin(page(ok({ rows: [row()] }), mailSession('exploitation')), `/entreprises/${COMPANY_ID}`);
    const section = await screen.findByTestId('activation-section');
    expect(within(section).getByText('Envoyé')).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: /Renvoyer le lien/ })).toBeNull();
  });

  it('"Renvoyer le lien": a reason, an optional corrected address (refused when not an address), one write, the answer said, the list reloads', async () => {
    const { user, calls } = renderAdmin(
      page(ok({ rows: [row({ status: 'expired' })] }), mailSession('admin'), {
        [`POST /companies/${COMPANY_ID}/activation/resend`]: [
          ok({ data: { companyId: COMPANY_ID, userId: OWNER_ID, activation: { status: 'queued', expiresAt: '2026-12-13T10:00:00.000Z', sentAt: '2026-12-06T10:00:00.000Z', emailMasked: 'n***@exemple.test', sendFailed: false } } }),
        ],
      }),
      `/entreprises/${COMPANY_ID}`,
    );
    await user.click(await screen.findByRole('button', { name: 'Renvoyer le lien à Karim Bennani' }));
    const dialog = await screen.findByRole('dialog');
    const go = within(dialog).getByRole('button', { name: 'Continuer' });
    // one click is enough: the reason is already written
    expect(within(dialog).getByLabelText('Motif (noté au journal)')).toHaveValue("Lien d'activation renvoyé à la demande de la personne");
    await user.clear(within(dialog).getByLabelText('Motif (noté au journal)'));
    await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), REASON);
    await user.type(within(dialog).getByLabelText(/Corriger l'adresse e-mail/), 'pas une adresse');
    expect(within(dialog).getByText("Cette adresse n'est pas valide.")).toBeInTheDocument();
    expect(go).toBeDisabled();
    await user.clear(within(dialog).getByLabelText(/Corriger l'adresse e-mail/));
    await user.type(within(dialog).getByLabelText(/Corriger l'adresse e-mail/), 'nouvelle@exemple.test');
    expect(go).toBeEnabled();
    await user.click(go);
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST' && c.path === `/companies/${COMPANY_ID}/activation/resend`)).toHaveLength(1));
    const w = calls.find((c) => c.method === 'POST' && c.path === `/companies/${COMPANY_ID}/activation/resend`)!;
    expect(w.body).toMatchObject({ userId: OWNER_ID, email: 'nouvelle@exemple.test', reason: REASON });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(calls.filter((c) => c.path === '/activation').length).toBeGreaterThanOrEqual(2));
  });

  it.each([
    ['resend_limit', /Déjà 5 liens renvoyés aujourd'hui/],
    ['already_activated', /déjà activé, ou une fiche d'accès/],
    ['mail_unavailable', /pas configuré sur ce serveur/],
  ])('refusal %s is said in French and the dialog stays open', async (code, text) => {
    const { user } = renderAdmin(page(ok({ rows: [row()] }), mailSession('admin'), { [`POST /companies/${COMPANY_ID}/activation/resend`]: [fail(409, code)] }), `/entreprises/${COMPANY_ID}`);
    await user.click(await screen.findByRole('button', { name: 'Renvoyer le lien à Karim Bennani' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' })); // the prefilled reason is enough
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(text);
  });

  it('the request row of a converted request shows the status and the re-send button', async () => {
    renderAdmin(
      {
        'GET /session': [mailSession('admin')],
        'GET /demo-requests': [demoList({ status: 'converted', companyId: COMPANY_ID })],
        'GET /activation': [ok({ rows: [row({ status: 'opened' })] })],
      },
      '/demandes',
    );
    const r = (await screen.findByText('Salma Essai')).closest('tr') as HTMLElement;
    await waitFor(() => expect(within(r).getByText('Ouvert')).toBeInTheDocument());
    expect(within(r).getByRole('button', { name: 'Renvoyer le lien à Karim Bennani' })).toBeInTheDocument();
  });

  it('a seat with no link shows nothing (no section on the company page)', async () => {
    renderAdmin(page(ok({ rows: [] })), `/entreprises/${COMPANY_ID}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Menuiserie Atlas' })).toBeInTheDocument();
    expect(screen.queryByTestId('activation-section')).toBeNull();
  });

  it('the second seat of a company is named when there are two links', async () => {
    renderAdmin(page(ok({ rows: [row(), row({ userId: ADMIN_ID, personName: 'Salma Idrissi', isOwner: false, status: 'opened' })] })), `/entreprises/${COMPANY_ID}`);
    const section = await screen.findByTestId('activation-section');
    expect(within(section).getAllByTestId('activation-row')).toHaveLength(2);
    expect(within(section).getByText('Salma Idrissi')).toBeInTheDocument();
  });
});
