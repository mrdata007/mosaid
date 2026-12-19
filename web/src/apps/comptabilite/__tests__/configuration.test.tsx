// W3 Configuration: the owner switches (Facturation en service, the invoice number format: owner only, PIN ops,
// format first, its refusals in plain words), everybody else sees them disabled; VAT rates read only; Taxes list
// (company.edit: Nouveau / Modifier with vat.save_rate behind the PIN; read only without it).
import { companyCostBasisSwitchPreview, companySetCostBasis, companySetInvoiceNumberFormat, companySetInvoicingLive, companySwitchCostBasis, meCompany, mePermissions, vatRates, vatSaveRate, type OpOutput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { ListView } from '../../../views/list/ListView';
import { SettingsPage } from '../../../views/settings/SettingsPage';
import { companyServer, DEMO_COMPANY_ID, demoCostBasisSwitchReport, type DemoSwitchReport } from '../../fixtures';
import { salesServer } from '../../ventes/fixtures';
import { taxesServer, type DemoVatRate } from '../fixtures';
import { parseRatePercent, taxRefusalOf } from '../taxes.dialogs';
import { TAXES_LIST } from '../configuration';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  settings: (p) => (p.action.settings ? <SettingsPage def={p.action.settings} /> : null),
};

function renderAt(
  path: string,
  opts: {
    isOwner?: boolean;
    live?: boolean;
    invoicingStatus?: OpOutput<typeof meCompany>['invoicingStatus'];
    first?: FixtureEntry[];
    permissions?: string[];
    rates?: DemoVatRate[];
    costBasis?: 'ht' | 'ttc';
    costBasisStatus?: Partial<OpOutput<typeof meCompany>['costBasisStatus']>;
    costBasisSwitchPreview?: DemoSwitchReport;
    costBasisSwitchReport?: DemoSwitchReport | null;
  } = {},
) {
  const taxes = taxesServer({ rates: opts.rates });
  const transport = fixtureTransport(
    [
      ...(opts.first ?? []),
      fixture(mePermissions, opts.permissions ?? ['sales.view', 'company.edit']),
      ...companyServer({
        isOwner: opts.isOwner ?? true,
        invoicingLive: opts.live ?? false,
        invoicingStatus: opts.invoicingStatus,
        costBasis: opts.costBasis,
        costBasisStatus: opts.costBasisStatus,
        costBasisSwitchPreview: opts.costBasisSwitchPreview,
        costBasisSwitchReport: opts.costBasisSwitchReport,
      }),
      ...salesServer().entries.filter((e) => e.op.name !== vatRates.name),
      ...taxes.entries,
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } }, ...taxes.routes },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), taxes, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

/** FW1 (MOS-UX-003): switching "Facturation en service" on asks first (it is final); this answers yes. */
async function sayYes(user: ReturnType<typeof userEvent.setup>) {
  const sheet = await screen.findByRole('dialog', { name: 'Activation de la facturation officielle' });
  await user.click(within(sheet).getByRole('button', { name: 'Oui, activer la facturation' }));
}

describe('Comptabilité › Paramètres (C-60)', () => {
  it('both owner switches changed in one save: nothing is sent, the screen says one at a time', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres');
    const format = await screen.findByRole('textbox', { name: 'Format du numéro de facture' });
    await user.type(format, '0');
    await user.click(screen.getByRole('checkbox', { name: 'Facturation en service' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await sayYes(user);
    expect(await screen.findByText(/enregistrez un réglage à la fois/)).toBeInTheDocument();
    expect(calls(companySetInvoiceNumberFormat.name)).toHaveLength(0);
    expect(calls('company.set_invoicing_live')).toHaveLength(0);
  });

  it('a refused format says what a format needs', async () => {
    const { user } = renderAt('/a/comptabilite/parametres');
    const format = await screen.findByRole('textbox', { name: 'Format du numéro de facture' });
    await user.clear(format);
    await user.type(format, 'F-{{year}-{{number:00000}');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/il faut \{kind_prefix\}/)).toBeInTheDocument();
  });

  it('invoicing on alone is sent with its own op', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres');
    await user.click(await screen.findByRole('checkbox', { name: 'Facturation en service' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await sayYes(user);
    await waitFor(() => expect(calls('company.set_invoicing_live').map((c) => c.input)).toEqual([{ on: true }]));
    expect(calls(companySetInvoiceNumberFormat.name)).toHaveLength(0);
  });

  it('FW1 (MOS-UX-003): switching official invoicing on asks first, saying it is final; Retour (the default) sends nothing', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres');
    await user.click(await screen.findByRole('checkbox', { name: 'Facturation en service' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    const sheet = await screen.findByRole('dialog', { name: 'Activation de la facturation officielle' });
    expect(within(sheet).getByText(/C'est un choix définitif/)).toBeInTheDocument();
    const points = within(within(sheet).getByTestId('settings-confirm')).getAllByRole('listitem').map((li) => li.textContent);
    expect(points).toEqual([
      'les numéros donnés ne pourront jamais être repris ni changés ;',
      'le format des numéros ne pourra plus être modifié ;',
      'une facture confirmée ne se corrigera plus que par un avoir ;',
      'votre code PIN vous sera demandé pour valider.',
    ]);
    // the safe answer is the default one: Enter never switches it on by mistake
    const back = within(sheet).getByRole('button', { name: 'Retour' });
    expect(back).toHaveFocus();
    expect(back).toHaveClass('o-btn--primary');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Activation de la facturation officielle' })).toBeNull());
    expect(calls('company.set_invoicing_live')).toHaveLength(0);
    // still ticked as a draft: Enregistrer asks again, and only "Oui" sends it
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await sayYes(user);
    await waitFor(() => expect(calls('company.set_invoicing_live').map((c) => c.input)).toEqual([{ on: true }]));
  });

  it('FW1: switching official invoicing off asks nothing', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres', { live: true });
    await user.click(await screen.findByRole('checkbox', { name: 'Facturation en service' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('company.set_invoicing_live').map((c) => c.input)).toEqual([{ on: false }]));
    expect(screen.queryByRole('dialog', { name: 'Activation de la facturation officielle' })).toBeNull();
  });

  it('a valid format is saved, and the VAT rates are shown read only', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres');
    const format = await screen.findByRole('textbox', { name: 'Format du numéro de facture' });
    await user.clear(format);
    await user.type(format, '{{kind_prefix}/{{year}/{{number:00000}');
    const example = screen.getByRole('status', { name: 'Aperçu' });
    expect(example).toHaveAttribute('for', format.id);
    expect(example).toHaveTextContent('FA/2026/00001');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(companySetInvoiceNumberFormat.name).map((c) => c.input)).toEqual([{ format: '{kind_prefix}/{year}/{number:00000}' }]));
    expect(calls('company.set_invoicing_live')).toHaveLength(0);
    expect(screen.getByText(/20 %/)).toBeInTheDocument();
  });

  it('a ready example is picked without typing any code; the field sits closed behind "Plus d\'options"', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres');
    const group = await screen.findByRole('radiogroup', { name: 'Format du numéro de facture' });
    expect(within(group).getByRole('radio', { name: 'FA-2026-0001' })).toBeChecked();
    expect(screen.getByText("Plus d'options").closest('details')).not.toHaveAttribute('open');
    await user.click(within(group).getByRole('radio', { name: 'FA/2026/0001' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(companySetInvoiceNumberFormat.name).map((c) => c.input)).toEqual([{ format: '{kind_prefix}/{year}/{number:0000}' }]));
  });

  it('format_locked is said plainly', async () => {
    const { user } = renderAt('/a/comptabilite/parametres', { first: [failure(companySetInvoiceNumberFormat, 409, 'format_locked')] });
    const format = await screen.findByRole('textbox', { name: 'Format du numéro de facture' });
    await user.type(format, 'x');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/Le format ne peut plus être modifié/)).toBeInTheDocument();
  });

  it('not the owner: both switches disabled with a plain note, nothing to type', async () => {
    renderAt('/a/comptabilite/parametres', { isOwner: false });
    expect(await screen.findByRole('checkbox', { name: 'Facturation en service' })).toBeDisabled();
    expect(screen.queryByRole('textbox', { name: 'Format du numéro de facture' })).toBeNull();
    expect(screen.getByText('FA-2026-0001')).toBeInTheDocument();
    expect(screen.queryByText(/kind_prefix/)).toBeNull();
    expect(screen.getAllByText('Seul le propriétaire peut modifier ce réglage.')).toHaveLength(3);
  });

  it('BUG-018: blocked while company_legal check is waiting — checkbox stays off & disabled, explains why and links to the Vérification card', async () => {
    const checkId = '00000000-0000-4000-8000-00000000c009';
    renderAt('/a/comptabilite/parametres', {
      permissions: ['sales.view', 'company.edit', 'text.check'],
      invoicingStatus: {
        mentionsRulesUnverified: true,
        missingSellerFields: [],
        legalCheckStatus: 'waiting',
        waitingCheckId: checkId,
      },
    });
    const box = await screen.findByRole('checkbox', { name: 'Facturation en service' });
    expect(box).toBeDisabled();
    expect(box).not.toBeChecked();
    expect(screen.getByText(/attendent encore l'approbation dans Vérification/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Ouvrir la fiche dans Vérification' });
    expect(link).toHaveAttribute('href', `/a/verification/attente?type=company_legal&c=${checkId}`);
  });

  it('BUG-018: blocked when company legal details are missing — links to the company legal sheet', async () => {
    renderAt('/a/comptabilite/parametres', {
      permissions: ['sales.view', 'company.edit'],
      invoicingStatus: {
        mentionsRulesUnverified: false,
        missingSellerFields: ['ice'],
        legalCheckStatus: 'none',
        waitingCheckId: null,
      },
    });
    const box = await screen.findByRole('checkbox', { name: 'Facturation en service' });
    expect(box).toBeDisabled();
    expect(box).not.toBeChecked();
    expect(screen.getByText(/complétez les informations légales/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ouvrir la fiche de la société' })).toHaveAttribute('href', `/a/parametres/societes/${DEMO_COMPANY_ID}`);
  });

  it('BUG-018: if set_invoicing_live is refused by the server (409 mentions_unverified), the checkbox snaps back to unchecked', async () => {
    const { user } = renderAt('/a/comptabilite/parametres', {
      first: [failure(companySetInvoicingLive, 409, 'mentions_unverified')],
    });
    const box = await screen.findByRole('checkbox', { name: 'Facturation en service' });
    await user.click(box);
    expect(box).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await sayYes(user);
    expect(await screen.findByText(/une mention obligatoire de la société n'est pas encore vérifiée/)).toBeInTheDocument();
    expect(box).not.toBeChecked();
  });
});

// 0727 (GA-01 phase 1): "TVA sur les achats", the owner's answer (company.set_cost_basis, PIN), in its four states.
describe('Comptabilité › Paramètres › TVA sur les achats (0727)', () => {
  const QUESTION = 'Votre société récupère-t-elle la TVA sur ses achats ?';
  const YES = 'Oui : stock et coûts hors taxes';
  const NO = 'Non : stock et coûts TTC';

  it('unlocked, owner: two choices with the current one ticked; Non is sent alone with a client event id, then reads back', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres');
    const group = await screen.findByRole('radiogroup', { name: QUESTION });
    expect(within(group).getByRole('radio', { name: YES })).toBeChecked();
    expect(screen.getByText(/Modifiable jusqu'au premier mouvement de stock/)).toBeInTheDocument();
    await user.click(within(group).getByRole('radio', { name: NO }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(companySetCostBasis.name)).toHaveLength(1));
    const sent = calls(companySetCostBasis.name)[0]!.input as { clientEventId: string; basis: string };
    expect(sent.basis).toBe('ttc');
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls(companySetInvoiceNumberFormat.name)).toHaveLength(0);
    expect(calls('company.set_invoicing_live')).toHaveLength(0);
    await waitFor(() => expect(within(screen.getByRole('radiogroup', { name: QUESTION })).getByRole('radio', { name: NO })).toBeChecked());
  });

  it('the answer and another owner setting in one save: nothing is sent', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres');
    await user.click(within(await screen.findByRole('radiogroup', { name: QUESTION })).getByRole('radio', { name: NO }));
    await user.click(screen.getByRole('checkbox', { name: 'Facturation en service' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await sayYes(user);
    expect(await screen.findByText(/enregistrez un réglage à la fois/)).toBeInTheDocument();
    expect(calls(companySetCostBasis.name)).toHaveLength(0);
  });

  it('locked on ht: read only, the chosen answer and a line saying a later switch is a separate tool', async () => {
    renderAt('/a/comptabilite/parametres', { costBasisStatus: { locked: true } });
    expect(await screen.findByText(YES)).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: QUESTION })).toBeNull();
    expect(screen.getByText(/Fixé depuis le premier mouvement de stock.*outil séparé/)).toBeInTheDocument();
    expect(screen.queryByText(/Votre stock est valorisé TTC/)).toBeNull();
  });

  it('locked on ttc while the company charges VAT: read only Non, and the owner is warned', async () => {
    renderAt('/a/comptabilite/parametres', { costBasis: 'ttc', costBasisStatus: { locked: true, vatOnSales: true } });
    expect(await screen.findByText(NO)).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: QUESTION })).toBeNull();
    expect(screen.getByText(/Votre stock est valorisé TTC alors que vous facturez la TVA/)).toBeInTheDocument();
  });

  it('not the owner: no choice, the current answer and the usual note; no TTC warning for him', async () => {
    renderAt('/a/comptabilite/parametres', { isOwner: false, costBasis: 'ttc', costBasisStatus: { vatOnSales: true } });
    expect(await screen.findByText(NO)).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: QUESTION })).toBeNull();
    expect(screen.queryByText(/Votre stock est valorisé TTC/)).toBeNull();
  });

  it('a ledger switched on (live or paused), no movement yet: read only with the ledger reason', async () => {
    renderAt('/a/comptabilite/parametres', { costBasisStatus: { ledgerLive: true } });
    expect(await screen.findByText(YES)).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: QUESTION })).toBeNull();
    expect(screen.getByText(/la comptabilité générale a été activée/)).toBeInTheDocument();
  });

  it('ledger_live_basis from the server is said plainly', async () => {
    const { user } = renderAt('/a/comptabilite/parametres', { first: [failure(companySetCostBasis, 409, 'ledger_live_basis')] });
    await user.click(within(await screen.findByRole('radiogroup', { name: QUESTION })).getByRole('radio', { name: NO }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/La base ne peut plus être modifiée : la comptabilité générale a été activée/)).toBeInTheDocument();
  });

  it('a deduction prorata below 100 % is said under the question', async () => {
    renderAt('/a/comptabilite/parametres', { costBasisStatus: { vatProrataBp: 8000 } });
    expect(await screen.findByText(/Prorata de déduction/)).toBeInTheDocument();
  });

  it('basis_locked from the server (a movement came first) is said plainly', async () => {
    const { user } = renderAt('/a/comptabilite/parametres', { first: [failure(companySetCostBasis, 409, 'basis_locked')] });
    await user.click(within(await screen.findByRole('radiogroup', { name: QUESTION })).getByRole('radio', { name: NO }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/La base ne peut plus être modifiée : la société a déjà un mouvement de stock/)).toBeInTheDocument();
  });

  it('A7: saving Comptabilité > Paramètres shows the green "Enregistré" toast (both on change and on confirming the current choice)', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres');
    await screen.findByRole('radiogroup', { name: QUESTION });
    // Confirming the already-selected "Oui" shows "Enregistré" without sending a redundant write
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    expect(calls(companySetCostBasis.name)).toHaveLength(0);
    // Changing to "Non" saves and shows "Enregistré"
    await user.click(within(screen.getByRole('radiogroup', { name: QUESTION })).getByRole('radio', { name: NO }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(companySetCostBasis.name)).toHaveLength(1));
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
  });
});

// 0728 (W3-A5, GA-01 phase 2): controlled TTC -> HT switch tool, 3455 question, accountant stamp, ETIC sentence, stored report.
describe('Comptabilité › Paramètres › Passage en hors taxe (0728)', () => {
  it('button shown for owner on locked TTC without live ledger', async () => {
    renderAt('/a/comptabilite/parametres', { costBasis: 'ttc', costBasisStatus: { locked: true, vatOnSales: true } });
    expect(await screen.findByRole('button', { name: 'Passer en hors taxes' })).toBeInTheDocument();
  });

  it('button hidden on locked TTC when general ledger is live', async () => {
    renderAt('/a/comptabilite/parametres', { costBasis: 'ttc', costBasisStatus: { locked: true, ledgerLive: true } });
    await screen.findByText(/comptabilité générale a été activée/);
    expect(screen.queryByRole('button', { name: 'Passer en hors taxes' })).toBeNull();
  });

  it('dry-run preview, 3455 question ("Non" stamps for accountant, "Oui" clears stamp), ETIC sentence, confirm switches to HT and stores report', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres', {
      costBasis: 'ttc',
      costBasisStatus: { locked: true, vatOnSales: true },
    });
    await user.click(await screen.findByRole('button', { name: 'Passer en hors taxes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Passer le stock en hors taxes' });

    // Dry run loads per-item, per-rate, per-year (6588 + 6114/6124), open project & ETIC sentence
    expect((await within(dialog).findAllByText(/BOIS-01 — Panneau chêne/)).length).toBeGreaterThanOrEqual(1);
    expect(within(dialog).getByText(/6588 \(exercices antérieurs clos\)/)).toBeInTheDocument();
    expect(within(dialog).getByText(/6114 \/ 6124/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Cuisine villa Anfa/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Changement de méthode d'évaluation des stocks/)).toBeInTheDocument();
    expect(calls(companyCostBasisSwitchPreview.name).length).toBeGreaterThanOrEqual(1);

    // Confirm disabled until 3455 question answered
    const confirmBtn = within(dialog).getByRole('button', { name: 'Confirmer le passage en hors taxes' });
    expect(confirmBtn).toBeDisabled();

    // Pick "Oui": no accountant stamp
    await user.click(within(dialog).getByRole('radio', { name: 'Oui, déjà récupérée' }));
    await waitFor(() => expect(within(dialog).queryByText(/TVA non récupérée : régularisation à valider/)).toBeNull());
    expect(confirmBtn).toBeEnabled();

    // Pick "Non": accountant stamp appears
    await user.click(within(dialog).getByRole('radio', { name: 'Non' }));
    expect(await within(dialog).findByText(/TVA non récupérée : régularisation à valider par l'expert-comptable/)).toBeInTheDocument();

    // Confirm sends company.switch_cost_basis with clientEventId + vatRecovered: 'no'
    await user.click(confirmBtn);
    await waitFor(() => expect(calls(companySwitchCostBasis.name)).toHaveLength(1));
    expect(calls(companySwitchCostBasis.name)[0]!.input).toEqual({
      clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      vatRecovered: 'no',
    });

    // Dialog transitions to confirmed stored report view with stamp preserved
    expect(await within(dialog).findByText(/Le stock est passé en hors taxe/)).toBeInTheDocument();
    expect(within(dialog).getByText(/TVA non récupérée : régularisation à valider par l'expert-comptable/)).toBeInTheDocument();

    await user.click(within(dialog).getAllByRole('button', { name: 'Fermer' })[0]!);
    // Settings page now shows HT and "Voir le rapport de passage en hors taxes"
    expect(await screen.findByText('Oui : stock et coûts hors taxes')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Voir le rapport de passage en hors taxes' })).toBeInTheDocument();
  });

  it('stored report is viewable after the switch for a user with costs.view', async () => {
    const stored = demoCostBasisSwitchReport({
      dryRun: false,
      switchId: '00000000-0000-4000-8000-000000000728',
      switchedAt: '2026-11-27T12:00:00Z',
      vatAlreadyRecovered: 'unknown',
      needsAccountantVatStamp: true,
    });
    const { user } = renderAt('/a/comptabilite/parametres', {
      isOwner: false,
      permissions: ['sales.view', 'costs.view'],
      costBasis: 'ht',
      costBasisStatus: { locked: true },
      costBasisSwitchReport: stored,
    });
    await user.click(await screen.findByRole('button', { name: 'Voir le rapport de passage en hors taxes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rapport de passage en hors taxes' });
    expect(within(dialog).getByText(/TVA non récupérée : régularisation à valider par l'expert-comptable/)).toBeInTheDocument();
    expect(within(dialog).getByText('Je ne sais pas')).toBeInTheDocument();
  });

  it('ledger_live_basis refusal during confirm is shown in plain words', async () => {
    const { user } = renderAt('/a/comptabilite/parametres', {
      costBasis: 'ttc',
      costBasisStatus: { locked: true },
      first: [failure(companySwitchCostBasis, 409, 'ledger_live_basis')],
    });
    await user.click(await screen.findByRole('button', { name: 'Passer en hors taxes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Passer le stock en hors taxes' });
    await within(dialog).findAllByText(/BOIS-01/);
    await user.click(within(dialog).getByRole('radio', { name: 'Oui, déjà récupérée' }));
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer le passage en hors taxes' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/la comptabilité générale a été activée/);
  });

  it('shows estimated and uncovered totals, badges, and uncovered items list before confirming (Blocker 3)', async () => {
    const { user } = renderAt('/a/comptabilite/parametres', {
      costBasis: 'ttc',
      costBasisStatus: { locked: true, vatOnSales: true },
      costBasisSwitchPreview: demoCostBasisSwitchReport({
        itemsRevalued: 2,
        valueBeforeCentimes: 30000,
        valueAfterCentimes: 27000,
        deltaCentimes: -3000,
        currentYearVatCentimes: 3000,
        priorYearVatCentimes: 0,
        estimatedValueCentimes: 12000,
        estimatedVatCentimes: 2000,
        estimatedLineCount: 1,
        uncoveredItemsCount: 1,
        uncoveredValueCentimes: 6000,
        items: [
          {
            itemId: '00000000-0000-4000-8000-000000000111',
            itemCode: 'FAB-01',
            itemName: 'Table fabriquée',
            unitCode: 'u',
            qtyOnHand: '10.000',
            valueBeforeCentimes: 12000,
            valueAfterCentimes: 10000,
            deltaCentimes: -2000,
            currentYearVatCentimes: 2000,
            priorYearVatCentimes: 0,
            basisStatus: 'estimated',
            estimatedValueCentimes: 12000,
            estimatedVatCentimes: 2000,
            uncoveredQty: '0.000',
            uncoveredValueCentimes: 0,
          },
          {
            itemId: '00000000-0000-4000-8000-000000000112',
            itemCode: 'SANS-01',
            itemName: 'Pièce sans taux',
            unitCode: 'u',
            qtyOnHand: '5.000',
            valueBeforeCentimes: 6000,
            valueAfterCentimes: 6000,
            deltaCentimes: 0,
            currentYearVatCentimes: 0,
            priorYearVatCentimes: 0,
            basisStatus: 'uncovered',
            estimatedValueCentimes: 0,
            estimatedVatCentimes: 0,
            uncoveredQty: '5.000',
            uncoveredValueCentimes: 6000,
          },
        ],
        lines: [
          {
            lineNo: 1,
            itemId: '00000000-0000-4000-8000-000000000111',
            itemCode: 'FAB-01',
            itemName: 'Table fabriquée',
            unitCode: 'u',
            stockMovementId: '00000000-0000-4000-8000-000000000211',
            movementType: 'production_output',
            basisKind: 'estimated',
            receiptRef: null,
            receiptDate: '2026-11-20',
            qtyAttributed: '10.000',
            qtyReceived: '10.000',
            attributedValueCentimes: 12000,
            movementValueCentimes: 12000,
            movementVatCentimes: 0,
            observedRateBp: 2000,
            vatRemovedCentimes: 2000,
            fiscalYear: 2026,
            isPriorYear: false,
          },
          {
            lineNo: 2,
            itemId: '00000000-0000-4000-8000-000000000112',
            itemCode: 'SANS-01',
            itemName: 'Pièce sans taux',
            unitCode: 'u',
            stockMovementId: '00000000-0000-4000-8000-000000000212',
            movementType: 'opening',
            basisKind: 'uncovered',
            receiptRef: null,
            receiptDate: '2026-11-01',
            qtyAttributed: '5.000',
            qtyReceived: '5.000',
            attributedValueCentimes: 6000,
            movementValueCentimes: 6000,
            movementVatCentimes: 0,
            observedRateBp: null,
            vatRemovedCentimes: 0,
            fiscalYear: 2026,
            isPriorYear: false,
          },
        ],
      }),
    });
    await user.click(await screen.findByRole('button', { name: 'Passer en hors taxes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Passer le stock en hors taxes' });
    expect(await within(dialog).findByText(/Part estimée au taux TVA de l'article/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Part non couverte \(sans taux de TVA\)/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Articles non couverts \(aucun taux de TVA\)/)).toBeInTheDocument();
    expect(within(dialog).getAllByText('Estimé').length).toBeGreaterThanOrEqual(2);
    expect(within(dialog).getAllByText('Non couvert').length).toBeGreaterThanOrEqual(2);
    expect(within(dialog).getAllByText(/SANS-01 — Pièce sans taux/).length).toBeGreaterThanOrEqual(2);
  });
});

describe('Comptabilité › Taxes (C-67)', () => {
  const saved = (calls: (n: string) => { input: unknown }[]) => calls(vatSaveRate.name).map((c) => c.input);
  const pin = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(await screen.findByLabelText(/^Code PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
  };
  const rowOf = (name: string) => screen.getByRole('cell', { name }).closest('tr')!;

  it('lists vat.rates; company.edit sees Nouveau', async () => {
    renderAt('/a/comptabilite/taxes');
    expect(await screen.findByRole('cell', { name: 'TVA 20 %' })).toBeInTheDocument();
    // Atelier Bois FIN-05.4: 7 % and 14 % say they are gone since 2026; 20 % does not
    expect(within(rowOf('TVA 14 %')).getByRole('cell', { name: '14 % · plus en vigueur depuis 2026' })).toBeInTheDocument();
    expect(within(rowOf('TVA 7 %')).getByRole('cell', { name: '7 % · plus en vigueur depuis 2026' })).toBeInTheDocument();
    expect(within(rowOf('TVA 20 %')).getByRole('cell', { name: '20 %' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Exonéré (0 %)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nouveau' })).toBeInTheDocument();
  });

  it('without company.edit: read only (no Nouveau, no Modifier on a selection)', async () => {
    const { user } = renderAt('/a/comptabilite/taxes', { permissions: ['sales.view'] });
    await screen.findByRole('cell', { name: 'TVA 20 %' });
    expect(screen.queryByRole('button', { name: 'Nouveau' })).toBeNull();
    const box = within(rowOf('TVA 14 %')).queryByRole('checkbox');
    if (box) await user.click(box);
    expect(screen.queryByRole('button', { name: 'Modifier' })).toBeNull();
  });

  it('Nouveau: "10" is sent as 1000 basis points with create after the PIN, and the list shows it', async () => {
    const { user, calls } = renderAt('/a/comptabilite/taxes', { rates: [{ rateBp: 2000, label: 'TVA 20 %', active: true }] });
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau taux de TVA' });
    expect(within(dialog).getByText(/Par exemple 20 ou 10\./)).toBeInTheDocument();
    expect(within(dialog).queryByText(/5,5/)).toBeNull();
    await user.type(within(dialog).getByLabelText('Taux (%)'), '10');
    await user.type(within(dialog).getByLabelText('Nom (facultatif)'), 'TVA réduite');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await pin(user);
    await waitFor(() => expect(saved(calls).at(-1)).toEqual({ rateBp: 1000, label: 'TVA réduite', active: true, create: true }));
    expect(await screen.findByRole('cell', { name: 'TVA réduite' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Nouveau taux de TVA' })).toBeNull();
  });

  it('Nouveau: a blank name is sent as null', async () => {
    const { user, calls, taxes } = renderAt('/a/comptabilite/taxes', { rates: [{ rateBp: 2000, label: 'TVA 20 %', active: true }] });
    taxes.state.fresh = true;
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau taux de TVA' });
    await user.type(within(dialog).getByLabelText('Taux (%)'), '0');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(saved(calls)).toEqual([{ rateBp: 0, label: null, active: true, create: true }]));
  });

  it('Nouveau when 20, 10 and 0 % are all in the list: says there is nothing to create, Enregistrer is off', async () => {
    const { user, calls } = renderAt('/a/comptabilite/taxes');
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau taux de TVA' });
    expect(await within(dialog).findByText(/Les trois taux de 2026 \(20 %, 10 % et 0 %\) sont déjà dans la liste/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    expect(calls(vatSaveRate.name)).toHaveLength(0);
  });

  it('Modifier: turning off an allowed rate (10 %) does not say it cannot come back', async () => {
    const { user, taxes } = renderAt('/a/comptabilite/taxes');
    taxes.state.fresh = true;
    await screen.findByRole('cell', { name: 'TVA 10 %' });
    await user.click(within(rowOf('TVA 10 %')).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Modifier' }));
    const dialog = await screen.findByRole('dialog', { name: 'Modifier le taux 10 %' });
    await user.click(within(dialog).getByRole('checkbox', { name: 'Active' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    const ask = await screen.findByRole('dialog', { name: 'Désactivation du taux' });
    expect(within(ask).queryByText(/ne pourra plus être réactivé/)).toBeNull();
  });

  it('Nouveau: a rate already in the list is said and refused before any call (nothing renamed)', async () => {
    const { user, calls, taxes } = renderAt('/a/comptabilite/taxes', { rates: [{ rateBp: 2000, label: 'TVA 20 %', active: true }] });
    taxes.state.fresh = true;
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau taux de TVA' });
    await user.type(within(dialog).getByLabelText('Taux (%)'), '20');
    expect(within(dialog).getByText(/Le taux 20 % est déjà dans la liste/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Nom (facultatif)'), 'Autre nom');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/déjà dans la liste : rien n'a été modifié/);
    expect(calls(vatSaveRate.name)).toHaveLength(0);
    expect(screen.getAllByRole('cell', { name: 'TVA 20 %' })).toHaveLength(1);
  });

  it('Arabic taxes list translates Exonéré, isolates percentage values, and searches visible names without bidi breaks (BUG-025)', async () => {
    const { currentLanguage, i18n, setLanguage } = await import('../../../i18n');
    const initial = currentLanguage();
    await setLanguage('ar');
    try {
      const sample: DemoVatRate[] = [
        { rateBp: 2000, label: 'TVA 20 %', active: true },
        { rateBp: 1400, label: null, active: true },
        { rateBp: 1000, label: 'ضريبة 10 %', active: true },
        { rateBp: 0, label: 'Exonéré (0 %)', active: true },
      ];
      const local = TAXES_LIST.source as { kind: 'local'; page: (all: DemoVatRate[], q: { filters: []; groupBy: null; search: { field: string; text: string } | null; sort: { field: string; dir: 'asc' | 'desc' }; offset: number; limit: number }) => { rows: DemoVatRate[]; total: number } };
      for (const qText of ['ضريبة 10 %', 'ضريبة \u206610 %\u2069', 'ضريبة 10', 'TVA 20 %', 'معفى (0 %)']) {
        const res = local.page(sample, { filters: [], groupBy: null, search: { field: 'name', text: qText }, sort: { field: 'rate', dir: 'desc' }, offset: 0, limit: 80 });
        expect(res.total, `TAXES_LIST.source.page("${qText}")`).toBe(1);
      }

      const { user } = renderAt('/a/comptabilite/taxes', { rates: sample });
      expect(await screen.findByRole('cell', { name: /معفى/ })).toBeInTheDocument();
      expect(screen.queryByRole('cell', { name: /Exonéré/ })).toBeNull();
      expect(screen.getAllByRole('cell', { name: /\u2066TVA 20 %\u2069/ }).length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByRole('cell', { name: /\u206614 %\u2069/ }).length).toBeGreaterThanOrEqual(1);
      expect(screen.getByRole('cell', { name: 'ضريبة \u206610 %\u2069' })).toBeInTheDocument();

      const search = screen.getByRole('combobox');
      await user.type(search, 'ضريبة 10 %{Enter}');
      expect(await screen.findByRole('cell', { name: 'ضريبة \u206610 %\u2069' })).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole('cell', { name: /معفى/ })).toBeNull());
    } finally {
      await setLanguage(initial);
      expect(i18n.language).toBe(initial);
    }
  });

  it.each(['7', '14', '13', '5,5'])('Nouveau: "%s" is refused in 2026 before any call, in plain words', async (typed) => {
    const { user, calls } = renderAt('/a/comptabilite/taxes', { rates: [{ rateBp: 2000, label: 'TVA 20 %', active: true }] });
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau taux de TVA' });
    await user.type(within(dialog).getByLabelText('Taux (%)'), typed);
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Depuis le 1er janvier 2026, seuls les taux de 20 %, 10 % et 0 %/);
    expect(calls(vatSaveRate.name)).toHaveLength(0);
  });

  it('Modifier: a retired rate kept active is refused before any call (turn it off instead)', async () => {
    const { user, calls, taxes } = renderAt('/a/comptabilite/taxes');
    taxes.state.fresh = true;
    await screen.findByRole('cell', { name: 'TVA 14 %' });
    await user.click(within(rowOf('TVA 14 %')).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Modifier' }));
    const dialog = await screen.findByRole('dialog', { name: 'Modifier le taux 14 %' });
    await user.clear(within(dialog).getByLabelText('Nom (facultatif)'));
    await user.type(within(dialog).getByLabelText('Nom (facultatif)'), 'TVA 14 % ancienne');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/laissez-le inactif/);
    expect(calls(vatSaveRate.name)).toHaveLength(0);
  });

  it("the server's vat_rate_retired and vat_rate_exists are said in plain words", async () => {
    expect(taxRefusalOf(new ApiFailure(400, 'vat_rate_retired'))).toBe('retired');
    expect(taxRefusalOf(new ApiFailure(409, 'vat_rate_exists'))).toBe('exists');
    const { user, taxes } = renderAt('/a/comptabilite/taxes', {
      rates: [{ rateBp: 2000, label: 'TVA 20 %', active: true }],
      first: [failure(vatSaveRate, 409, 'vat_rate_exists')],
    });
    taxes.state.fresh = true;
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau taux de TVA' });
    await user.type(within(dialog).getByLabelText('Taux (%)'), '10');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Ce taux est déjà dans la liste/);
  });

  it.each(['101', 'abc', '5,555', '-2', ''])('Nouveau: "%s" is refused before any call', async (typed) => {
    const { user, calls } = renderAt('/a/comptabilite/taxes', { rates: [{ rateBp: 2000, label: 'TVA 20 %', active: true }] });
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau taux de TVA' });
    if (typed) await user.type(within(dialog).getByLabelText('Taux (%)'), typed);
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Taux non valide/);
    expect(calls(vatSaveRate.name)).toHaveLength(0);
  });

  it('Modifier: turning Active off asks a confirmation in plain words, then sends active false', async () => {
    const { user, calls, taxes } = renderAt('/a/comptabilite/taxes');
    taxes.state.fresh = true;
    await screen.findByRole('cell', { name: 'TVA 7 %' });
    await user.click(within(rowOf('TVA 7 %')).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Modifier' }));
    const dialog = await screen.findByRole('dialog', { name: 'Modifier le taux 7 %' });
    await user.click(within(dialog).getByRole('checkbox', { name: 'Active' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    const ask = await screen.findByRole('dialog', { name: 'Désactivation du taux' });
    expect(within(ask).getByText(/reste sur les devis et factures déjà établis.*ne pourra plus être choisi sur de nouvelles lignes/)).toBeInTheDocument();
    // N4: 7 % is outside 2026: once off it cannot come back
    expect(within(ask).getByText(/une fois désactivé, il ne pourra plus être réactivé/)).toBeInTheDocument();
    expect(calls(vatSaveRate.name)).toHaveLength(0);
    await user.click(within(ask).getByRole('button', { name: 'Désactiver' }));
    await waitFor(() => expect(saved(calls)).toEqual([{ rateBp: 700, label: 'TVA 7 %', active: false, create: false }]));
    await waitFor(() => expect(within(rowOf('TVA 7 %')).getAllByRole('cell', { name: 'Non' })).toHaveLength(2));
  });

  it('Modifier: a name and reactivation are sent without confirmation', async () => {
    const { user, calls, taxes } = renderAt('/a/comptabilite/taxes', { rates: [{ rateBp: 1000, label: null, active: false }] });
    taxes.state.fresh = true;
    const inactive = await screen.findAllByRole('cell', { name: 'Non' });
    expect(inactive).toHaveLength(2);
    await user.click(within(inactive[0]!.closest('tr')!).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Modifier' }));
    const dialog = await screen.findByRole('dialog', { name: 'Modifier le taux 10 %' });
    await user.type(within(dialog).getByLabelText('Nom (facultatif)'), 'TVA 10 %');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Active' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(saved(calls)).toEqual([{ rateBp: 1000, label: 'TVA 10 %', active: true, create: false }]));
  });

  it('a refusal of the server is said in plain words', async () => {
    const { user, taxes } = renderAt('/a/comptabilite/taxes', {
      rates: [{ rateBp: 2000, label: 'TVA 20 %', active: true }],
      first: [failure(vatSaveRate, 403, 'forbidden_role')],
    });
    taxes.state.fresh = true;
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau taux de TVA' });
    await user.type(within(dialog).getByLabelText('Taux (%)'), '10');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Vous n'avez pas le droit de modifier les taxes.");
  });

  it('BUG-053: marks tax rate cells data-tabular for tabular-nums and end alignment', async () => {
    renderAt('/a/comptabilite/taxes');
    const cell = await screen.findByRole('cell', { name: '20 %' });
    expect(cell).toHaveAttribute('data-col', 'rate');
    expect(cell).toHaveAttribute('data-tabular');
  });
});

describe('parseRatePercent', () => {
  it('reads French and dotted decimals into basis points, refuses the rest', () => {
    expect(parseRatePercent('20')).toBe(2000);
    expect(parseRatePercent('5,5')).toBe(550);
    expect(parseRatePercent(' 5.25 % ')).toBe(525);
    expect(parseRatePercent('0')).toBe(0);
    expect(parseRatePercent('100')).toBe(10000);
    for (const bad of ['100,01', '101', 'abc', '5,555', '-1', '', '1 000', ',5']) expect(parseRatePercent(bad)).toBeNull();
  });
});
