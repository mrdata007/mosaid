// The platform payment account page (admin only): only the last 4 digits are shown; saving asks a valid RIB.
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fail, ok, renderAdmin, sessionAs } from './kit';

const VALID = '011519000001205000534921'; // key 21 (published Moroccan example)
const ACCOUNT = { last4: '4921', holder: 'RISMA Technologies SASU', bank: 'Banque test' };

describe('Admin payment account page', () => {
  it('shows the holder, the bank and the last 4 digits only; the menu entry is for admins', async () => {
    const { user } = renderAdmin({ 'GET /session': [sessionAs('admin')], 'GET /payment-account': [ok(ACCOUNT)] }, '/paiement');
    expect(await screen.findByText('RISMA Technologies SASU')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Paiement' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByText('Banque test')).toBeInTheDocument();
    expect(screen.getByText('•••• 4921')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(VALID);
    await user.click(screen.getByRole('button', { name: 'Plus' }));
    expect(screen.getByRole('menuitem', { name: 'Paiement' })).toBeInTheDocument();
  });

  it('empty: no RIB yet says what owners see', async () => {
    renderAdmin({ 'GET /session': [sessionAs('admin')], 'GET /payment-account': [ok({ last4: null, holder: 'RISMA Technologies SASU', bank: null })] }, '/paiement');
    expect(await screen.findByText(/Aucun RIB enregistré/)).toBeInTheDocument();
  });

  it('error: a refused read shows the error state, and no menu entry for other roles', async () => {
    const { user } = renderAdmin({ 'GET /session': [sessionAs('exploitation')], 'GET /payment-account': [fail(403, 'forbidden_role')] }, '/paiement');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Plus' }));
    expect(screen.queryByRole('menuitem', { name: 'Paiement' })).toBeNull();
  });

  it('saves a valid RIB (spaces allowed), refuses a wrong key, never shows the number back', async () => {
    const { user, calls } = renderAdmin({
      'GET /session': [sessionAs('admin')],
      'GET /payment-account': [ok(ACCOUNT)],
      'POST /payment-account': [ok({ data: ACCOUNT })],
    }, '/paiement');
    await user.click(await screen.findByRole('button', { name: 'Modifier' }));
    const form = within(screen.getByRole('dialog'));
    await user.type(form.getByLabelText('Motif (noté au journal)'), 'Compte bancaire de Mosaid');
    const confirm = form.getByRole('button', { name: 'Continuer' });
    const ribField = form.getByLabelText('RIB (24 chiffres, clé comprise)');
    await user.type(ribField, '0115 1900 0001 2050 0053 4922');
    expect(form.getByText(/RIB invalide/)).toBeInTheDocument();
    expect(confirm).toBeDisabled();
    await user.clear(ribField);
    await user.type(ribField, '0115 1900 0001 2050 0053 4921');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(await screen.findByText('•••• 4921')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST' && c.path === '/payment-account')?.body).toMatchObject({
      rib: VALID, holder: 'RISMA Technologies SASU', bank: 'Banque test',
    });
    expect(document.body.textContent).not.toContain(VALID);
  });
});
