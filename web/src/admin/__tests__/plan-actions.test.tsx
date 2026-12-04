import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { COMPANY_ID, companyPage, ok, renderAdmin, sessionAs } from './kit';

const PAGE = `/entreprises/${COMPANY_ID}`;
const GET = `GET /companies/${COMPANY_ID}`;

describe('Admin CompanyPage pricing plan & AI pack actions', () => {
  it('saves a company subscription RIB through the administrator action', async () => {
    const path = '/companies/' + COMPANY_ID + '/subscription-rib';
    const page = companyPage();
    const { user, calls } = renderAdmin({
      'GET /session': [sessionAs('admin')], [GET]: [ok(page), ok(page)],
      ['POST ' + path]: [ok({ data: { companyId: COMPANY_ID, last4: '0391' } })],
    }, PAGE);
    await user.click(await screen.findByRole('button', { name: 'RIB de paiement de l’abonnement' }));
    const form = within(screen.getByRole('dialog'));
    await user.type(form.getByLabelText('RIB bénéficiaire de Mosaid'), '0000 0000 0000 0000 0000 0391');
    await user.type(form.getByLabelText('Motif (noté au journal)'), 'Configurer le virement');
    await user.click(form.getByRole('button', { name: 'Continuer' }));
    expect(calls.find(call => call.method === 'POST' && call.path === path)?.body).toMatchObject({ rib: '000000000000000000000391' });
  });
  it('shows plan tier, logins, AI docs, and lets exploitation staff change plan tier and add +100 AI doc pack', async () => {
    const page = companyPage({ planTier: 'pro', maxLogins: 12, activeLogins: 7, monthlyAiDocs: 300, extraAiDocs: 100, usedAiDocs: 85 });
    const { user, calls } = renderAdmin(
      {
        'GET /session': [sessionAs('exploitation')],
        [GET]: [ok(page), ok({ ...page, planTier: 'marches' }), ok({ ...page, planTier: 'marches', extraAiDocs: 200 })],
        [`POST /companies/${COMPANY_ID}/plan-tier`]: [ok({ data: { companyId: COMPANY_ID, planTier: 'marches' } })],
        [`POST /companies/${COMPANY_ID}/ai-doc-pack`]: [ok({ data: { companyId: COMPANY_ID, packsAdded: 1, extraAiDocs: 200 } })],
      },
      PAGE,
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Menuiserie Atlas' })).toBeInTheDocument();
    expect(screen.getByText('Pro')).toBeInTheDocument();
    expect(screen.getByText('7 / 12')).toBeInTheDocument();
    expect(screen.getByText('85 / 400 (dont +100 en plus)')).toBeInTheDocument();

    // Change plan tier to Marchés
    await user.click(screen.getByRole('button', { name: 'Changer la formule' }));
    const d1 = await screen.findByRole('dialog');
    await user.selectOptions(within(d1).getByLabelText('Formule'), 'marches');
    await user.type(within(d1).getByLabelText('Motif (noté au journal)'), 'upgrade formule marchés demandé par client');
    await user.click(within(d1).getByRole('button', { name: 'Continuer' }));
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith(`/companies/${COMPANY_ID}/plan-tier`) && (c.body as { tier: string }).tier === 'marches')).toBe(true);

    // Add 1 pack of 100 AI docs
    await user.click(screen.getByRole('button', { name: 'Ajouter 100 documents IA' }));
    const d2 = await screen.findByRole('dialog');
    await user.type(within(d2).getByLabelText('Motif (noté au journal)'), 'pack supplémentaire demandé par téléphone');
    await user.click(within(d2).getByRole('button', { name: 'Continuer' }));
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith(`/companies/${COMPANY_ID}/ai-doc-pack`) && (c.body as { packs: number }).packs === 1)).toBe(true);
  });
});
