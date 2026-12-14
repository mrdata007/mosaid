// 1390 / 1391 (paid subscriptions) in the admin dashboard: the subscription section of a company (dates, phase, plan, reference,
// payments and their invoice), the three actions for role admin (plan choice, « Paiement reçu », grace) each with a reason,
// the read-only view for other staff, and the companies list (paid-until column, overdue / due-soon filter).
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { dhToCentimes } from '../companies/SubscriptionSection';
import { COMPANY_ID, companyPage, companyRow, fail, ok, renderAdmin, sessionAs } from './kit';

const PAGE = `/entreprises/${COMPANY_ID}`;
const GET = `GET /companies/${COMPANY_ID}`;
const SUB = `GET /companies/${COMPANY_ID}/subscription`;
const PAYMENT_ID = '44444444-4444-4444-8444-444444444444';

const plan = {
  planTier: 'atelier',
  planLabel: 'Atelier',
  period: 'quarterly',
  status: 'active',
  listHtCentimes: 89700,
  discountReason: null,
  amountHtCentimes: 89700,
  vatBp: 2000,
  vatCentimes: 17940,
  amountTtcCentimes: 107640,
  paymentRef: 'MOS-1111-2703',
  chosenAt: '2026-12-01T10:00:00.000Z',
};
const sub = (over: Record<string, unknown> = {}) => ({
  companyId: COMPANY_ID,
  planState: 'active',
  access: 'full',
  paidUntil: '2027-02-28',
  graceUntil: '2027-03-10',
  billing: null,
  phase: 'paid',
  subscription: plan,
  payments: [
    {
      id: PAYMENT_ID,
      receivedOn: '2026-12-01',
      reference: 'VIR 4411',
      planTier: 'atelier',
      planLabel: 'Atelier',
      period: 'quarterly',
      periodStart: '2026-12-01',
      periodEnd: '2027-02-28',
      listHtCentimes: 89700,
      discountReason: null,
      htCentimes: 89700,
      vatCentimes: 17940,
      ttcCentimes: 107640,
      invoiceNumber: 'FAC-2026-0001',
      invoiceDate: '2026-12-01',
      recordedAt: '2026-12-01T12:00:00.000Z',
    },
  ],
  invoiceIdentityComplete: true,
  buyerHasIce: true,
  testCompany: false,
  priceGrid: [
    { planTier: 'atelier', quarterlyHtCentimes: 89700, yearlyHtCentimes: 299000 },
    { planTier: 'pro', quarterlyHtCentimes: 239700, yearlyHtCentimes: 799000 },
    { planTier: 'marches', quarterlyHtCentimes: 449700, yearlyHtCentimes: 1499000 },
  ],
  ...over,
});

const REASON = 'virement reçu sur le compte de RISMA';

describe('company page: subscription section', () => {
  it.each(['admin', 'lecture'] as const)('shows the phase, the dates, the plan, what to pay, the reference and the payments (%s)', async (role) => {
    {
      renderAdmin({ 'GET /session': [sessionAs(role)], [GET]: [ok(companyPage({ planState: 'active', status: 'active' }))], [SUB]: [ok(sub())] }, PAGE);
      expect(await screen.findByRole('heading', { level: 2, name: 'Abonnement payant' })).toBeInTheDocument();
      const section = screen.getByRole('heading', { level: 2, name: 'Abonnement payant' }).closest('section') as HTMLElement;
      expect(await within(section).findByText('Payé')).toBeInTheDocument();
      expect(within(section).getByText('28/02/2027')).toBeInTheDocument();
      expect(within(section).getByText('10/03/2027')).toBeInTheDocument();
      expect(within(section).getByText('Atelier, Trimestrielle')).toBeInTheDocument();
      expect(within(section).getByText(/897,00 DH HT, soit 1 076,40 DH TTC \(TVA 20 %\)/)).toBeInTheDocument();
      expect(within(section).getByText('MOS-1111-2703')).toBeInTheDocument();
      expect(within(section).getByText('VIR 4411')).toBeInTheDocument();
      expect(within(section).getByText('du 01/12/2026 au 28/02/2027')).toBeInTheDocument();
      const buttons = within(section).queryAllByRole('button');
      if (role === 'lecture') expect(buttons).toHaveLength(0);
      else expect(buttons.map((b) => b.textContent)).toEqual(expect.arrayContaining(['Enregistrer la formule choisie', 'Paiement reçu', 'Prolonger la grâce', 'FAC-2026-0001']));
    }
  });

  it('1518: a first quarter shows the total with the setup fee and the fee on its own row; an old monthly row stays readable', async () => {
    const first = sub({
      planState: 'trial',
      phase: 'pending',
      paidUntil: null,
      graceUntil: null,
      payments: [],
      setupDue: true,
      subscription: { ...plan, status: 'pending', setupHtCentimes: 99000, vatCentimes: 37740, amountTtcCentimes: 226440 },
    });
    renderAdmin({ 'GET /session': [sessionAs('lecture')], [GET]: [ok(companyPage({ planState: 'trial', status: 'active' }))], [SUB]: [ok(first)] }, PAGE);
    const section = (await screen.findByRole('heading', { level: 2, name: 'Abonnement payant' })).closest('section') as HTMLElement;
    expect(await within(section).findByText(/1 887,00 DH HT, soit 2 264,40 DH TTC \(TVA 20 %\)/)).toBeInTheDocument();
    expect(within(section).getByText('Frais de mise en service')).toBeInTheDocument();
    expect(within(section).getByText(/^990,00 DH HT, une seule fois/)).toBeInTheDocument();
  });

  it('1518: a subscription stored as monthly before the rule is shown, labelled as no longer offered', async () => {
    renderAdmin({ 'GET /session': [sessionAs('lecture')], [GET]: [ok(companyPage({ planState: 'active', status: 'active' }))], [SUB]: [ok(sub({ subscription: { ...plan, period: 'monthly' } }))] }, PAGE);
    const section = (await screen.findByRole('heading', { level: 2, name: 'Abonnement payant' })).closest('section') as HTMLElement;
    expect(await within(section).findByText(/Atelier, Mensuelle \(ancienne formule/)).toBeInTheDocument();
    expect(within(section).queryByText('Frais de mise en service')).toBeNull();
  });

  it('1518 review B: admin, an old monthly row takes no new payment; the note says to choose quarterly or yearly; old invoices stay printable', async () => {
    const monthly = sub({ subscription: { ...plan, period: 'monthly', amountHtCentimes: 29900, listHtCentimes: 29900, vatCentimes: 5980, amountTtcCentimes: 35880 } });
    const { user } = renderAdmin({ 'GET /session': [sessionAs('admin')], [GET]: [ok(companyPage({ planState: 'active', status: 'active' }))], [SUB]: [ok(monthly)] }, PAGE);
    const section = (await screen.findByRole('heading', { level: 2, name: 'Abonnement payant' })).closest('section') as HTMLElement;
    expect(await within(section).findByText(/Ancienne formule mensuelle : aucun nouveau paiement/)).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: 'Paiement reçu' })).toBeNull();
    expect(within(section).getByRole('button', { name: /FAC-2026-0001/ })).toBeEnabled();
    // the way out: record a quarterly or yearly choice (monthly is not in the list)
    await user.click(within(section).getByRole('button', { name: 'Enregistrer la formule choisie' }));
    const d = await screen.findByRole('dialog');
    const period = within(d).getByLabelText('Période de paiement') as HTMLSelectElement;
    expect(period.value).toBe('quarterly');
    expect(within(period).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)).toEqual(['quarterly', 'yearly']);
  });

  it('review C of #646: an old monthly row shows the next payment (quarter or year of its tier), never its monthly amount as « à payer »', async () => {
    const monthly = sub({
      subscription: {
        ...plan, period: 'monthly', amountHtCentimes: 29900, listHtCentimes: 29900, vatCentimes: 5980, amountTtcCentimes: 35880, monthlyClosed: true,
        nextOptions: [
          { period: 'quarterly', amountHtCentimes: 89700, setupHtCentimes: 0, vatCentimes: 17940, amountTtcCentimes: 107640 },
          { period: 'yearly', amountHtCentimes: 299000, setupHtCentimes: 0, vatCentimes: 59800, amountTtcCentimes: 358800 },
        ],
      },
    });
    renderAdmin({ 'GET /session': [sessionAs('lecture')], [GET]: [ok(companyPage({ planState: 'active', status: 'active' }))], [SUB]: [ok(monthly)] }, PAGE);
    const section = (await screen.findByRole('heading', { level: 2, name: 'Abonnement payant' })).closest('section') as HTMLElement;
    expect(await within(section).findByText(/Trimestriel 1\s076,40 DH TTC ou annuel 3\s588,00 DH TTC \(le mensuel est terminé\)/)).toBeInTheDocument();
    expect(within(section).getByText('Prochain paiement')).toBeInTheDocument();
    expect(within(section).queryByText('Montant à payer')).toBeNull();
    // the old payment row in the history may still say 358,80 (it is history); the plan block above never does
    expect(within(section).queryByText(/299,00 DH HT, soit 358,80 DH TTC/)).toBeNull();
  });

  it('1518 review B: a refused payment because of the old monthly formula says what to do', async () => {
    const { user, calls } = renderAdmin({
      'GET /session': [sessionAs('admin')],
      [GET]: [ok(companyPage())],
      [SUB]: [ok(sub())],
      [`POST /companies/${COMPANY_ID}/payment`]: [fail(409, 'monthly_closed')],
    }, PAGE);
    await user.click(await screen.findByRole('button', { name: 'Paiement reçu' }));
    const d = await screen.findByRole('dialog');
    await user.type(within(d).getByLabelText('Motif (noté au journal)'), REASON);
    await user.click(within(d).getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText(/La formule mensuelle n'est plus proposée : enregistrez d'abord une formule trimestrielle ou annuelle/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/payment'))).toBe(true);
  });

  it('admin: while RC / ICE / IF of RISMA are not set the warning shows and « Paiement reçu » is disabled', async () => {
    renderAdmin({ 'GET /session': [sessionAs('admin')], [GET]: [ok(companyPage())], [SUB]: [ok(sub({ invoiceIdentityComplete: false }))] }, PAGE);
    expect(await screen.findByText(/Les numéros RC, ICE et IF de RISMA ne sont pas encore renseignés/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Paiement reçu' })).toBeDisabled();
  });

  it('a test company: the note shows and « Paiement reçu » is disabled', async () => {
    renderAdmin({ 'GET /session': [sessionAs('admin')], [GET]: [ok(companyPage())], [SUB]: [ok(sub({ testCompany: true }))] }, PAGE);
    expect(await screen.findByText('Entreprise de test : aucun paiement ne peut y être enregistré.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Paiement reçu' })).toBeDisabled();
  });

  it('« Paiement reçu » warns when the client has no ICE', async () => {
    const { user } = renderAdmin({ 'GET /session': [sessionAs('admin')], [GET]: [ok(companyPage())], [SUB]: [ok(sub({ buyerHasIce: false }))] }, PAGE);
    await user.click(await screen.findByRole('button', { name: 'Paiement reçu' }));
    const d = await screen.findByRole('dialog');
    expect(within(d).getByText(/n'a pas renseigné son ICE/)).toBeInTheDocument();
  });

  it('monthly is not offered', async () => {
    const { user } = renderAdmin({ 'GET /session': [sessionAs('admin')], [GET]: [ok(companyPage())], [SUB]: [ok(sub({ subscription: null, payments: [], phase: 'none' }))] }, PAGE);
    await user.click(await screen.findByRole('button', { name: 'Enregistrer la formule choisie' }));
    const d = await screen.findByRole('dialog');
    const options = within(within(d).getByLabelText('Période de paiement')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Trimestrielle', 'Annuelle (12 mois pour le prix de 10)']);
  });

  it('a price below the grid asks for the reason of the discount; sent in centimes', async () => {
    const { user, calls } = renderAdmin(
      {
        'GET /session': [sessionAs('admin')],
        [GET]: [ok(companyPage())],
        [SUB]: [ok(sub({ subscription: null, payments: [], phase: 'none' }))],
        [`POST /companies/${COMPANY_ID}/plan-choice`]: [ok({ data: { companyId: COMPANY_ID } })],
      },
      PAGE,
    );
    await user.click(await screen.findByRole('button', { name: 'Enregistrer la formule choisie' }));
    const d = await screen.findByRole('dialog');
    await user.selectOptions(within(d).getByLabelText('Formule'), 'pro');
    expect(within(d).getByText(/Prix de la grille : 2.397,00.DH HT/)).toBeInTheDocument();
    await user.type(within(d).getByLabelText('Motif (noté au journal)'), REASON);
    const go = () => within(d).getByRole('button', { name: 'Continuer' });
    expect(go()).toBeEnabled();
    await user.type(within(d).getByLabelText(/Prix convenu HT/), '1200');
    expect(within(d).getByLabelText(/Motif de la remise/)).toBeInTheDocument();
    expect(go()).toBeDisabled(); // a discount needs its reason
    await user.type(within(d).getByLabelText(/Motif de la remise/), 'Remise de lancement');
    expect(go()).toBeEnabled();
    await user.click(go());
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/plan-choice'))).toBe(true));
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/plan-choice'))!.body).toMatchObject({ tier: 'pro', period: 'quarterly', amountHtCentimes: 120000, discountReason: 'Remise de lancement' });
  });

  it("« Corriger la date payé jusqu'au »: admin, an active company, the date and a reason", async () => {
    const { user, calls } = renderAdmin(
      {
        'GET /session': [sessionAs('admin')],
        [GET]: [ok(companyPage({ planState: 'active' }))],
        [SUB]: [ok(sub())],
        [`POST /companies/${COMPANY_ID}/paid-until`]: [ok({ data: { companyId: COMPANY_ID, paidUntil: '2027-03-31' } })],
      },
      PAGE,
    );
    await user.click(await screen.findByRole('button', { name: "Corriger la date payé jusqu'au" }));
    const d = await screen.findByRole('dialog');
    const field = () => within(d).getByLabelText(/Payé jusqu'au \(dernier jour payé\)/);
    expect(field()).toHaveValue('2027-02-28');
    await user.clear(field());
    await user.type(field(), '2027-03-31');
    await user.type(within(d).getByLabelText('Motif (noté au journal)'), 'un mois offert à ce client pour le retard');
    await user.click(within(d).getByRole('button', { name: 'Continuer' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/paid-until'))).toBe(true));
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/paid-until'))!.body).toMatchObject({ paidUntil: '2027-03-31' });
  });

  it('a company with no plan: "Aucune formule enregistrée", no payment button, the choice button for admin', async () => {
    renderAdmin(
      { 'GET /session': [sessionAs('admin')], [GET]: [ok(companyPage())], [SUB]: [ok(sub({ planState: 'trial', paidUntil: null, graceUntil: null, phase: 'none', subscription: null, payments: [] }))] },
      PAGE,
    );
    expect(await screen.findByText('Aucune formule enregistrée.')).toBeInTheDocument();
    expect(screen.getByText('Aucun paiement reçu.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enregistrer la formule choisie' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Paiement reçu' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Prolonger la grâce' })).toBeNull();
  });

  it('an account active by hand with no payment yet (a pilot): no date correction offered', async () => {
    renderAdmin(
      { 'GET /session': [sessionAs('admin')], [GET]: [ok(companyPage({ planState: 'active' }))], [SUB]: [ok(sub({ planState: 'active', paidUntil: null, graceUntil: null, phase: 'none', subscription: null, payments: [] }))] },
      PAGE,
    );
    expect(await screen.findByText('Aucune formule enregistrée.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: "Corriger la date payé jusqu'au" })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Prolonger la grâce' })).toBeNull();
  });

  it('a read failure of the subscription leaves the rest of the page working (one quiet line)', async () => {
    renderAdmin({ 'GET /session': [sessionAs('admin')], [GET]: [ok(companyPage())] }, PAGE);
    expect(await screen.findByText("Impossible de lire l'abonnement de cette entreprise.")).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Menuiserie Atlas' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('records a plan choice with a reason: tier + period sent, the section reloads', async () => {
    const { user, calls } = renderAdmin(
      {
        'GET /session': [sessionAs('admin')],
        [GET]: [ok(companyPage())],
        [SUB]: [ok(sub({ planState: 'trial', paidUntil: null, graceUntil: null, phase: 'none', subscription: null, payments: [] })), ok(sub({ phase: 'pending', paidUntil: null, graceUntil: null }))],
        [`POST /companies/${COMPANY_ID}/plan-choice`]: [ok({ data: { companyId: COMPANY_ID, paymentRef: 'MOS-1111-2612' } })],
      },
      PAGE,
    );
    await user.click(await screen.findByRole('button', { name: 'Enregistrer la formule choisie' }));
    const d = await screen.findByRole('dialog');
    await user.selectOptions(within(d).getByLabelText('Formule'), 'marches');
    await user.selectOptions(within(d).getByLabelText('Période de paiement'), 'yearly');
    await user.type(within(d).getByLabelText('Motif (noté au journal)'), REASON);
    await user.click(within(d).getByRole('button', { name: 'Continuer' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/plan-choice'))).toBe(true));
    const post = calls.find((c) => c.method === 'POST' && c.path.endsWith('/plan-choice'))!.body as Record<string, unknown>;
    expect(post).toMatchObject({ tier: 'marches', period: 'yearly', reason: REASON });
    expect(typeof post.clientEventId).toBe('string');
    await waitFor(() => expect(calls.filter((c) => c.path === `/companies/${COMPANY_ID}/subscription`).length).toBeGreaterThanOrEqual(2));
  });

  it('« Paiement reçu »: the amount is prefilled with the TTC amount, sent in centimes with the date, the reference and the reason', async () => {
    const { user, calls } = renderAdmin(
      {
        'GET /session': [sessionAs('admin')],
        [GET]: [ok(companyPage())],
        [SUB]: [ok(sub({ phase: 'pending', paidUntil: null, graceUntil: null, payments: [] })), ok(sub())],
        [`POST /companies/${COMPANY_ID}/payment`]: [ok({ data: { companyId: COMPANY_ID, paymentId: PAYMENT_ID, invoiceNumber: 'FAC-2026-0001' } })],
      },
      PAGE,
    );
    await user.click(await screen.findByRole('button', { name: 'Paiement reçu' }));
    const d = await screen.findByRole('dialog');
    expect(within(d).getByLabelText('Montant reçu (DH TTC)')).toHaveValue('1076,40');
    const go = () => within(d).getByRole('button', { name: 'Continuer' });
    await user.type(within(d).getByLabelText('Motif (noté au journal)'), REASON);
    expect(go()).toBeEnabled();
    // a wrong amount blocks the button; a good one with a reference goes
    await user.clear(within(d).getByLabelText('Montant reçu (DH TTC)'));
    await user.type(within(d).getByLabelText('Montant reçu (DH TTC)'), 'abc');
    expect(go()).toBeDisabled();
    await user.clear(within(d).getByLabelText('Montant reçu (DH TTC)'));
    await user.type(within(d).getByLabelText('Montant reçu (DH TTC)'), '1076,40');
    await user.clear(within(d).getByLabelText('Date de réception du virement'));
    await user.type(within(d).getByLabelText('Date de réception du virement'), '2026-12-01');
    await user.type(within(d).getByLabelText('Référence du virement'), 'VIR 4411');
    await user.click(go());
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/payment'))).toBe(true));
    const body = calls.find((c) => c.method === 'POST' && c.path.endsWith('/payment'))!.body as Record<string, unknown>;
    expect(body).toMatchObject({ receivedOn: '2026-12-01', amountTtcCentimes: 107640, reference: 'VIR 4411', reason: REASON });
  });

  it('an unclear failure (server error): the payments are read again first, then the retry reuses the SAME clientEventId', async () => {
    const { user, calls } = renderAdmin(
      {
        'GET /session': [sessionAs('admin')],
        [GET]: [ok(companyPage())],
        [SUB]: [ok(sub()), ok(sub()), ok(sub())],
        [`POST /companies/${COMPANY_ID}/payment`]: [fail(500, 'internal'), ok({ data: { companyId: COMPANY_ID, paymentId: PAYMENT_ID, invoiceNumber: 'FAC-2026-0002' } })],
      },
      PAGE,
    );
    const pay = async () => {
      await user.click(await screen.findByRole('button', { name: 'Paiement reçu' }));
      const d = await screen.findByRole('dialog');
      await user.type(within(d).getByLabelText('Motif (noté au journal)'), REASON);
      await user.click(within(d).getByRole('button', { name: 'Continuer' }));
    };
    await pay();
    expect(await screen.findByRole('alert')).toHaveTextContent('Vérifiez d’abord la liste des paiements');
    // the subscription was read again before anything can be sent once more
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path === `/companies/${COMPANY_ID}/subscription`).length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Paiement reçu' })).toBeEnabled());
    await pay();
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/payment')).length).toBe(2));
    const posts = calls.filter((c) => c.method === 'POST' && c.path.endsWith('/payment')).map((c) => (c.body as Record<string, unknown>).clientEventId);
    expect(typeof posts[0]).toBe('string');
    expect(posts[1]).toBe(posts[0]);
  });

  it('a clear refusal is a new action: the next try gets a new clientEventId', async () => {
    const { user, calls } = renderAdmin(
      {
        'GET /session': [sessionAs('admin')],
        [GET]: [ok(companyPage())],
        [SUB]: [ok(sub())],
        [`POST /companies/${COMPANY_ID}/payment`]: [fail(409, 'amount_mismatch'), fail(409, 'amount_mismatch')],
      },
      PAGE,
    );
    for (let i = 0; i < 2; i++) {
      await user.click(await screen.findByRole('button', { name: 'Paiement reçu' }));
      const d = await screen.findByRole('dialog');
      await user.type(within(d).getByLabelText('Motif (noté au journal)'), REASON);
      await user.click(within(d).getByRole('button', { name: 'Continuer' }));
      await waitFor(() => expect(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/payment')).length).toBe(i + 1));
    }
    const ids = calls.filter((c) => c.method === 'POST' && c.path.endsWith('/payment')).map((c) => (c.body as Record<string, unknown>).clientEventId);
    expect(ids[1]).not.toBe(ids[0]);
  });

  it('a refusal of the server (amount not matching) is said in plain words, never a code', async () => {
    const { user } = renderAdmin(
      {
        'GET /session': [sessionAs('admin')],
        [GET]: [ok(companyPage())],
        [SUB]: [ok(sub())],
        [`POST /companies/${COMPANY_ID}/payment`]: [fail(409, 'amount_mismatch')],
      },
      PAGE,
    );
    await user.click(await screen.findByRole('button', { name: 'Paiement reçu' }));
    const d = await screen.findByRole('dialog');
    await user.type(within(d).getByLabelText('Motif (noté au journal)'), REASON);
    await user.click(within(d).getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Le montant ne correspond pas au montant TTC de la formule choisie.');
    expect(document.body.textContent).not.toContain('amount_mismatch');
  });

  it('« Prolonger la grâce »: 1 to 30 days with a reason', async () => {
    const { user, calls } = renderAdmin(
      {
        'GET /session': [sessionAs('admin')],
        [GET]: [ok(companyPage({ planState: 'active' }))],
        [SUB]: [ok(sub())],
        [`POST /companies/${COMPANY_ID}/grace`]: [ok({ data: { companyId: COMPANY_ID, graceUntil: '2027-03-17' } })],
      },
      PAGE,
    );
    await user.click(await screen.findByRole('button', { name: 'Prolonger la grâce' }));
    const d = await screen.findByRole('dialog');
    await user.type(within(d).getByLabelText('Motif (noté au journal)'), 'le client a promis le virement vendredi');
    await user.clear(within(d).getByLabelText('Nombre de jours en plus'));
    await user.type(within(d).getByLabelText('Nombre de jours en plus'), '31');
    expect(within(d).getByRole('button', { name: 'Continuer' })).toBeDisabled();
    await user.clear(within(d).getByLabelText('Nombre de jours en plus'));
    await user.type(within(d).getByLabelText('Nombre de jours en plus'), '7');
    await user.click(within(d).getByRole('button', { name: 'Continuer' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/grace'))).toBe(true));
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/grace'))!.body).toMatchObject({ days: 7 });
  });
});

describe('dhToCentimes', () => {
  it.each([
    ['896,40', 89640],
    ['896.40', 89640],
    ['896.4', 89640],
    ['896', 89600],
    ['0,05', 5],
    ['١٢٫٥', 1250],
  ])('%s -> %i', (raw, centimes) => {
    expect(dhToCentimes(raw)).toBe(centimes);
  });
  it.each(['', 'abc', '12,345', '-5', '1 2 3 4 5 6 7 8,00', ',5'])('%s -> null', (raw) => {
    expect(dhToCentimes(raw)).toBeNull();
  });
});

describe('companies list: paid until, billing flags and filter', () => {
  it('shows the paid-until day and an overdue badge; the filter asks the server for overdue', async () => {
    const rows = [
      companyRow({ planState: 'active', status: 'active', paidUntil: '2027-02-28', graceUntil: '2027-03-10', billing: null }),
      companyRow({ id: '55555555-5555-4555-8555-555555555555', name: 'Retard SARL', planState: 'active', status: 'active', paidUntil: '2026-12-01', graceUntil: '2026-12-11', billing: 'overdue' }),
    ];
    const { user, calls } = renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /companies': [ok({ total: 2, rows })] }, '/entreprises');
    expect(await screen.findByText('Retard SARL')).toBeInTheDocument();
    expect(screen.getByText('28/02/2027')).toBeInTheDocument();
    expect(screen.getByText('01/12/2026')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Paiement en retard')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Filtrer par statut'), 'overdue');
    await waitFor(() => expect(calls.some((c) => c.path === '/companies' && c.query.get('status') === 'overdue')).toBe(true));
  });
});
