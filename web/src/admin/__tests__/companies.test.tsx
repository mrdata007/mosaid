// Entreprises (slice A4): the list (columns, search, status filter, empty / error states, a row opens the
// page) and the company page (plan, history, sectors, pack, users, storage, AI, people with masked phones;
// "Afficher" for role admin only, behind a written reason). The server is a fake fetch.
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { COMPANY_ID, OWNER_ID, companyPage, companyRow, fail, ok, renderAdmin, sessionAs } from './kit';

const LIST = ok({ rows: [companyRow(), companyRow({ id: '44444444-4444-4444-8444-444444444444', name: 'Négoce Sud', status: 'locked', planState: 'locked', access: 'blocked', sectors: [], constructionPack: false, lastActivityDay: null })], total: 2 });

describe('companies list', () => {
  it('rows with status, trial end, sectors, pack, users, last activity, storage', async () => {
    renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /companies': [LIST] }, '/entreprises');
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    const atlas = rows[1]!;
    expect(within(atlas).getByRole('link', { name: 'Menuiserie Atlas' })).toHaveAttribute('href', `/entreprises/${COMPANY_ID}`);
    expect(atlas).toHaveTextContent('Essai');
    expect(atlas).toHaveTextContent('20/12/2026');
    expect(atlas).toHaveTextContent('BTP, Négoce');
    expect(atlas).toHaveTextContent('Oui');
    expect(atlas).toHaveTextContent('19/11/2026');
    expect(atlas).toHaveTextContent(/512\sMo \/ 1\sGo/);
    const sud = rows[2]!;
    expect(sud).toHaveTextContent('Suspendue');
    expect(sud).toHaveTextContent('Jamais');
    expect(sud).toHaveTextContent('Non');
  });

  it('search (Enter) and status filter go to the server, page back to 1', async () => {
    const { user, calls } = renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /companies': [LIST] }, '/entreprises');
    await screen.findByRole('table');
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher une entreprise…' }), 'atlas{Enter}');
    await waitFor(() => expect(calls.some((c) => c.path === '/companies' && c.query.get('search') === 'atlas')).toBe(true));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filtrer par statut' }), 'locked');
    await waitFor(() => expect(calls.some((c) => c.query.get('status') === 'locked' && c.query.get('search') === 'atlas' && c.query.get('page') === '1')).toBe(true));
  });

  it('empty: says so (and differently when filtered); error: message + retry', async () => {
    const { user } = renderAdmin(
      { 'GET /session': [sessionAs('lecture')], 'GET /companies': [ok({ rows: [], total: 0 }), ok({ rows: [], total: 0 }), fail(503, 'busy'), LIST] },
      '/entreprises',
    );
    expect(await screen.findByText('Aucune entreprise.')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filtrer par statut' }), 'blocked');
    expect(await screen.findByText('Aucune entreprise ne correspond à la recherche.')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filtrer par statut' }), 'active');
    expect(await screen.findByText('Le serveur est occupé. Réessayez dans un instant.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /réessayer/i }));
    expect(await screen.findByRole('link', { name: 'Menuiserie Atlas' })).toBeInTheDocument();
  });

  it('a row opens the company page', async () => {
    const { user } = renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /companies': [LIST], [`GET /companies/${COMPANY_ID}`]: [ok(companyPage())] }, '/entreprises');
    await user.click(await screen.findByRole('link', { name: 'Menuiserie Atlas' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Menuiserie Atlas' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Entreprises' })).toHaveLength(2); // menu + breadcrumb
  });
});

describe('company page', () => {
  it('plan, sectors, pack, users, storage, AI budget and switches, history; masked phones', async () => {
    renderAdmin({ 'GET /session': [sessionAs('lecture')], [`GET /companies/${COMPANY_ID}`]: [ok(companyPage())] }, `/entreprises/${COMPANY_ID}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Menuiserie Atlas' })).toBeInTheDocument();
    const page = document.body;
    expect(page).toHaveTextContent('Essai');
    expect(page).toHaveTextContent('20/12/2026');
    expect(page).toHaveTextContent('BTP, Négoce');
    // 1370: the owner's declared industry sits next to the staff sectors (read only)
    expect(page).toHaveTextContent('Menuiserie ★, Peinture');
    expect(page).toHaveTextContent('Affiché (Chantiers, Pointage, Marchés)');
    expect(page).toHaveTextContent(/512\sMo sur 1\sGo \(50 %\)/);
    expect(page).toHaveTextContent(/2,50\s\$US sur 10,00\s\$US \(25 %\)/);
    expect(page).toHaveTextContent('Karim Bennani');
    expect(page).toHaveTextContent('+2126••••••12');
    expect(page).toHaveTextContent('Aucun numéro');
    expect(page).toHaveTextContent('facture');
    expect(page).toHaveTextContent('essai prolongé de 30 jours');
    // lecture: no "Afficher"
    expect(screen.queryByRole('button', { name: 'Afficher' })).toBeNull();
  });

  it('admin: "Afficher" asks a reason, then shows the full phone in place; a person without a phone has no button', async () => {
    const { user, calls } = renderAdmin(
      {
        'GET /session': [sessionAs('admin')],
        [`GET /companies/${COMPANY_ID}`]: [ok(companyPage())],
        [`POST /companies/${COMPANY_ID}/reveal-phone`]: [ok({ companyId: COMPANY_ID, userId: OWNER_ID, phone: '+212612345612' })],
      },
      `/entreprises/${COMPANY_ID}`,
    );
    const buttons = await screen.findAllByRole('button', { name: 'Afficher' });
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Afficher le numéro de Karim Bennani' });
    const go = within(dialog).getByRole('button', { name: 'Continuer' });
    expect(go).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), 'rappel avant la fiche');
    await user.click(go);
    expect(await screen.findByText('+212612345612')).toBeInTheDocument();
    const call = calls.find((c) => c.method === 'POST');
    expect(call?.body).toEqual({ userId: OWNER_ID, clientEventId: expect.any(String), reason: 'rappel avant la fiche' });
    expect(screen.queryByRole('button', { name: 'Afficher' })).toBeNull();
  });

  it('unknown company -> not found message; a refused reveal -> the reason in an alert', async () => {
    renderAdmin({ 'GET /session': [sessionAs('admin')], [`GET /companies/${COMPANY_ID}`]: [fail(404, 'not_found')] }, `/entreprises/${COMPANY_ID}`);
    expect(await screen.findByText('Introuvable.')).toBeInTheDocument();
  });

  it('a refused reveal (forbidden_role) is said, nothing shown', async () => {
    const { user } = renderAdmin(
      {
        'GET /session': [sessionAs('admin')],
        [`GET /companies/${COMPANY_ID}`]: [ok(companyPage())],
        [`POST /companies/${COMPANY_ID}/reveal-phone`]: [fail(403, 'forbidden_role')],
      },
      `/entreprises/${COMPANY_ID}`,
    );
    await user.click(await screen.findByRole('button', { name: 'Afficher' }));
    await user.type(screen.getByLabelText('Motif (noté au journal)'), 'rappel avant la fiche');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Votre rôle ne permet pas cette action.');
    expect(screen.getByText('+2126••••••12')).toBeInTheDocument();
  });
});
