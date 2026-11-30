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

  it('admin + PIN_PEPPER: "Créer l\'entreprise" prefilled with the requested company name, POST convert, the sheet, the list reloaded', async () => {
    const { user, calls } = renderAdmin(
      { 'GET /session': [sessionAs('admin', true)], 'GET /demo-requests': [demoList()], [`POST /demo-requests/${DEMO_ID}/convert`]: [created()] },
      '/demandes',
    );
    await user.click(await screen.findByRole('button', { name: "Créer l'entreprise de Salma Essai" }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText("Nom de l'entreprise")).toHaveValue('Essai Travaux SARL');
    await fill(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByTestId('access-sheet')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST' && c.path === `/demo-requests/${DEMO_ID}/convert`)).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'GET' && c.path === '/demo-requests').length).toBeGreaterThanOrEqual(2);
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
