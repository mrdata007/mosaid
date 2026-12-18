// Company actions (slice A5): hidden for role lecture; suspend / lift for admin only; each write asks its
// fields and a reason (10-500 characters), sends clientEventId + reason, then reloads the page; a refusal is
// said. The Marchés AI rule (priced model only) is checked before sending.
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { goToBytes, usdToMicro } from '../companies/actions';
import { COMPANY_ID, companyPage, fail, ok, renderAdmin, sessionAs, type Handler } from './kit';

const REASON = 'demande du gérant au téléphone';
const PAGE = `/entreprises/${COMPANY_ID}`;
const GET = `GET /companies/${COMPANY_ID}`;
const post = (route: string) => `POST /companies/${COMPANY_ID}/${route}`;

function setup(role: 'lecture' | 'exploitation' | 'admin', extra: Record<string, Handler[]> = {}, company = companyPage()) {
  return renderAdmin({ 'GET /session': [sessionAs(role)], [GET]: [ok(company)], ...extra }, PAGE);
}

async function confirm(user: ReturnType<typeof setup>['user'], reason = REASON) {
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), reason);
  const go = within(dialog).getByRole('button', { name: 'Continuer' });
  expect(go).toBeEnabled();
  await user.click(go);
}

const toolbar = () => screen.findByRole('toolbar', { name: "Actions sur l'entreprise" });

describe('who sees what', () => {
  it('lecture: no actions at all', async () => {
    setup('lecture');
    expect(await screen.findByRole('heading', { level: 1, name: 'Menuiserie Atlas' })).toBeInTheDocument();
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(screen.queryByRole('button', { name: "Prolonger l'essai" })).toBeNull();
  });

  it('exploitation: trial, active, pack, sector, AI, budget, quota; never suspend', async () => {
    setup('exploitation');
    const bar = await toolbar();
    const names = within(bar).getAllByRole('button').map((b) => b.textContent);
    expect(names).toEqual([
      "Prolonger l'essai",
      'Passer en abonnement actif',
      'Changer la formule',
      'Ajouter 100 documents IA',
      'Masquer le pack chantier',
      'Ajouter un secteur',
      'Configurer la lecture IA',
      'Budget IA',
      'Quota de stockage',
    ]);
  });

  it('exploitation on a suspended company: no plan button (lift is admin)', async () => {
    setup('exploitation', {}, companyPage({ planState: 'locked', status: 'locked', access: 'blocked' }));
    const bar = await toolbar();
    expect(within(bar).queryByRole('button', { name: "Prolonger l'essai" })).toBeNull();
    expect(within(bar).queryByRole('button', { name: 'Lever la suspension' })).toBeNull();
    expect(within(bar).queryByRole('button', { name: 'Passer en abonnement actif' })).toBeNull();
  });

  it('exploitation on an active (paying) company: no trial (leaving active is admin, QA STOP 2 F2); admin sees it', async () => {
    setup('exploitation', {}, companyPage({ planState: 'active', status: 'active', access: 'full', trialEndsOn: null }));
    const bar = await toolbar();
    expect(within(bar).queryByRole('button', { name: "Prolonger l'essai" })).toBeNull();
    expect(within(bar).queryByRole('button', { name: 'Suspendre' })).toBeNull();
  });

  it('admin on an active company: trial and suspend', async () => {
    setup('admin', {}, companyPage({ planState: 'active', status: 'active', access: 'full', trialEndsOn: null }));
    const bar = await toolbar();
    expect(within(bar).getByRole('button', { name: "Prolonger l'essai" })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Suspendre' })).toBeInTheDocument();
  });

  it('admin: suspend, and on a suspended company lift', async () => {
    setup('admin', {}, companyPage({ planState: 'locked', status: 'locked', access: 'blocked' }));
    const bar = await toolbar();
    expect(within(bar).getByRole('button', { name: 'Lever la suspension' })).toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: 'Suspendre' })).toBeNull();
  });
});

describe('writes', () => {
  it('trial extension: the days field starts at 7 (the normal trial, migration 1577) and sends 7 untouched', async () => {
    const { user, calls } = setup('exploitation', { [post('plan')]: [ok({ data: { companyId: COMPANY_ID, planState: 'trial', trialEndsOn: '2026-12-25' } })] });
    await user.click(within(await toolbar()).getByRole('button', { name: "Prolonger l'essai" }));
    expect(screen.getByLabelText("Nombre de jours (à partir d'aujourd'hui)")).toHaveValue('7');
    expect(screen.getByText("Par défaut 7 jours (l'essai normal). Entre 1 et 365 jours, par exemple 30 pour un pilote.")).toBeInTheDocument();
    await user.type(screen.getByLabelText('Motif (noté au journal)'), REASON);
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText('Modification enregistrée et notée au journal.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ state: 'trial', trialDays: 7, reason: REASON });
  });

  it('trial extension: days + reason -> POST plan { state trial, trialDays }, toast, page reloaded', async () => {
    const { user, calls } = setup('exploitation', { [post('plan')]: [ok({ data: { companyId: COMPANY_ID, planState: 'trial', trialEndsOn: '2027-01-04' } })] });
    await user.click(within(await toolbar()).getByRole('button', { name: "Prolonger l'essai" }));
    const days = screen.getByLabelText("Nombre de jours (à partir d'aujourd'hui)");
    await user.clear(days);
    await user.type(days, '400');
    await user.type(screen.getByLabelText('Motif (noté au journal)'), REASON);
    expect(screen.getByRole('button', { name: 'Continuer' })).toBeDisabled();
    await user.clear(days);
    await user.type(days, '45');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText('Modification enregistrée et notée au journal.')).toBeInTheDocument();
    const w = calls.find((c) => c.method === 'POST');
    expect(w?.path).toBe(`/companies/${COMPANY_ID}/plan`);
    expect(w?.body).toEqual({ state: 'trial', trialDays: 45, clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), reason: REASON });
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path === `/companies/${COMPANY_ID}`)).toHaveLength(2));
  });

  it('the reason: Continuer stays off under 10 characters', async () => {
    const { user, calls } = setup('exploitation');
    await user.click(within(await toolbar()).getByRole('button', { name: 'Passer en abonnement actif' }));
    await user.type(screen.getByLabelText('Motif (noté au journal)'), 'trop court');
    await user.clear(screen.getByLabelText('Motif (noté au journal)'));
    await user.type(screen.getByLabelText('Motif (noté au journal)'), 'court');
    expect(screen.getByRole('button', { name: 'Continuer' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('admin suspends: POST plan { state locked }', async () => {
    const { user, calls } = setup('admin', { [post('plan')]: [ok({ data: { companyId: COMPANY_ID, planState: 'locked' } })] });
    await user.click(within(await toolbar()).getByRole('button', { name: 'Suspendre' }));
    expect(screen.getByRole('dialog', { name: "Suspendre l'entreprise" })).toHaveTextContent('Les données restent intactes.');
    await confirm(user);
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ state: 'locked', trialDays: null, reason: REASON }));
  });

  it('pack: hides (on false); sector: only the missing ones', async () => {
    const { user, calls } = setup('exploitation', { [post('pack')]: [ok({ data: {} })], [post('sector')]: [ok({ data: {} })] });
    await user.click(within(await toolbar()).getByRole('button', { name: 'Masquer le pack chantier' }));
    expect(screen.getByRole('dialog')).toHaveTextContent("Rien n'est supprimé.");
    await confirm(user);
    await waitFor(() => expect(calls.find((c) => c.path.endsWith('/pack'))?.body).toMatchObject({ on: false }));
    await user.click(within(await toolbar()).getByRole('button', { name: 'Ajouter un secteur' }));
    const select = screen.getByLabelText('Secteur');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Aménagement', 'Fabrication']);
    await user.selectOptions(select, 'fabrication');
    await confirm(user);
    await waitFor(() => expect(calls.find((c) => c.path.endsWith('/sector'))?.body).toMatchObject({ sector: 'fabrication' }));
  });

  it('AI: a Marchés type refuses an unpriced model before sending; a priced one is sent', async () => {
    const { user, calls } = setup('exploitation', { [post('ai-switch')]: [ok({ data: {} })] });
    await user.click(within(await toolbar()).getByRole('button', { name: 'Configurer la lecture IA' }));
    await user.type(screen.getByLabelText('Type de document'), 'marches_lecture');
    await user.type(screen.getByLabelText('Modèle'), 'test-model');
    await user.type(screen.getByLabelText('Version du pack'), 'btp@1.1.0');
    await user.type(screen.getByLabelText('Motif (noté au journal)'), REASON);
    expect(screen.getByRole('button', { name: 'Continuer' })).toBeDisabled();
    expect(screen.getByRole('dialog')).toHaveTextContent('Marchés : seulement claude-haiku-5-5');
    await user.clear(screen.getByLabelText('Modèle'));
    await user.type(screen.getByLabelText('Modèle'), 'claude-sonnet-5-5');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        docType: 'marches_lecture',
        enabled: true,
        model: 'claude-sonnet-5-5',
        packVersion: 'btp@1.1.0',
        docSector: null,
        reason: REASON,
      }),
    );
  });

  it('budget: an amount in USD, or back to the default (null); quota in Go', async () => {
    const { user, calls } = setup('exploitation', { [post('ai-budget')]: [ok({ data: {} })], [post('storage-quota')]: [ok({ data: {} })] });
    await user.click(within(await toolbar()).getByRole('button', { name: 'Budget IA' }));
    const usd = screen.getByLabelText('Budget par mois (USD)');
    await user.clear(usd);
    await user.type(usd, '12,5');
    await confirm(user);
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/ai-budget')).map((c) => (c.body as { limitMicroUsd: number }).limitMicroUsd)).toEqual([12_500_000]));
    await user.click(within(await toolbar()).getByRole('button', { name: 'Budget IA' }));
    await user.click(screen.getByLabelText('Revenir au budget de la formule et des packs du mois'));
    await confirm(user);
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/ai-budget')).map((c) => (c.body as { limitMicroUsd: number | null }).limitMicroUsd)).toEqual([12_500_000, null]));
    await user.click(within(await toolbar()).getByRole('button', { name: 'Quota de stockage' }));
    const goInput = screen.getByLabelText('Quota (Go)');
    await user.clear(goInput);
    await user.type(goInput, '2');
    await confirm(user);
    await waitFor(() => expect(calls.find((c) => c.path.endsWith('/storage-quota'))?.body).toMatchObject({ quotaBytes: 2 * 1024 ** 3 }));
  });

  it('a refusal by the server is said (alert), nothing reloaded', async () => {
    const { user, calls } = setup('exploitation', { [post('plan')]: [fail(403, 'forbidden_role')] });
    await user.click(within(await toolbar()).getByRole('button', { name: 'Passer en abonnement actif' }));
    await confirm(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Votre rôle ne permet pas cette action.');
    expect(calls.filter((c) => c.method === 'GET' && c.path === `/companies/${COMPANY_ID}`)).toHaveLength(1);
  });
});

describe('amount parsing', () => {
  it('USD and Go', () => {
    expect(usdToMicro('10')).toBe(10_000_000);
    expect(usdToMicro('0,05')).toBe(50_000);
    expect(usdToMicro('1.234')).toBeNull();
    expect(usdToMicro('-1')).toBeNull();
    expect(goToBytes('1,5')).toBe(1.5 * 1024 ** 3);
    expect(goToBytes('abc')).toBeNull();
    // the form's cap = the API's and the database's: 1 TB (QA STOP 2 F4)
    expect(goToBytes('1024')).toBe(1024 * 1024 ** 3);
    expect(goToBytes('1024,1')).toBeNull();
    expect(goToBytes('1025')).toBeNull();
    expect(goToBytes('9999')).toBeNull();
  });
});
