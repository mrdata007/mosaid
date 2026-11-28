// 0728 (W3-A5, GA-01 phase 2) Playwright e2e: dry run preview, 3455 question ("Non" accountant stamp),
// Excel export of the dry-run report, confirm with PIN step-up (same clientEventId reused), and
// re-opening the stored justification report afterwards. Runs on both desktop and 375 px phone.
import { expect, test } from './settled';
import { companySwitchCostBasis } from '@erp/contract';
import { failure } from '../src/api/transport';
import { mockApi, signedIn } from './mock-api';

const OWNER_COMPTA = [
  'sales.view',
  'company.edit',
  'costs.view',
  'stock_value.view',
  'stock.view_movements',
];

test.describe('W3-A5: TTC -> HT stock switch (dry run + confirm)', () => {
  test('dry run preview, accountant stamp on "Non", export, PIN confirm, then stored report', async ({ page }) => {
    const seen = await mockApi(page, {
      permissions: OWNER_COMPTA,
      costBasis: 'ttc',
      costBasisStatus: { locked: true, vatOnSales: true, ledgerLive: false },
      routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
      first: [failure(companySwitchCostBasis, 401, 'pin_required')],
    });

    await page.goto('/a/comptabilite/parametres');
    await expect(page.getByText('Non : stock et coûts TTC')).toBeVisible();
    await page.getByRole('button', { name: 'Passer en hors taxe' }).click();

    const dialog = page.getByRole('dialog', { name: 'Passer le stock en hors taxe' });
    await expect(dialog.getByText('BOIS-01 — Panneau chêne').first()).toBeVisible();
    await expect(dialog.getByText(/6588 \(exercices antérieurs clos\)/)).toBeVisible();
    await expect(dialog.getByText(/Changement de méthode d'évaluation des stocks/)).toBeVisible();

    // Confirm disabled until the 3455 question is answered
    const confirmBtn = dialog.getByRole('button', { name: 'Confirmer le passage en hors taxe' });
    await expect(confirmBtn).toBeDisabled();

    // Answer "Non": accountant stamp appears and Confirm unlocks
    await dialog.getByRole('radio', { name: 'Non', exact: true }).check();
    await expect(dialog.getByText("TVA non récupérée : régularisation à valider par l'expert-comptable")).toBeVisible();
    await expect(confirmBtn).toBeEnabled();

    // Export dry-run justification lines as Excel
    await dialog.getByRole('button', { name: 'Exporter (Excel)' }).click();
    await expect.poll(() => seen.filter((r) => r.path === '/v1/export/list').length).toBe(1);
    expect(seen.find((r) => r.path === '/v1/export/list')?.body).toMatchObject({
      op: 'company.cost_basis_switch_lines',
      format: 'xlsx',
      query: { dryRun: true, vatRecovered: 'no' },
    });

    // Confirm triggers PIN step-up, then replays the exact same clientEventId
    await confirmBtn.click();
    await page.getByLabel(/^Code PIN/).fill('482913');
    await page.getByRole('button', { name: 'Valider' }).click();

    const confirmedDialog = page.getByRole('dialog', { name: 'Rapport de passage en hors taxe' });
    await expect(confirmedDialog.getByText(/Le stock est passé en hors taxe/)).toBeVisible();
    await expect(confirmedDialog.getByText("TVA non récupérée : régularisation à valider par l'expert-comptable")).toBeVisible();

    const switches = seen
      .filter((r) => r.path === '/v1/op/company.switch_cost_basis')
      .map((r) => r.body as { clientEventId: string; vatRecovered: string });
    expect(switches).toHaveLength(2);
    expect(new Set(switches.map((x) => x.clientEventId)).size).toBe(1);
    expect(switches[0]!.vatRecovered).toBe('no');

    // Dialog fits inside viewport width (and check 375 px phone width explicitly on the phone project)
    if (page.viewportSize()!.width <= 420) {
      await page.setViewportSize({ width: 375, height: 812 });
    }
    const box = await confirmedDialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);

    // Close dialog: page shows HT and the stored report button
    await confirmedDialog.getByRole('button', { name: 'Fermer' }).last().click();
    await expect(page.getByText('Oui : stock et coûts hors taxe')).toBeVisible();
    const viewBtn = page.getByRole('button', { name: 'Voir le rapport de passage en hors taxe' });
    await expect(viewBtn).toBeVisible();
    await viewBtn.click();

    const reportDialog = page.getByRole('dialog', { name: 'Rapport de passage en hors taxe' });
    await expect(reportDialog.getByText("TVA non récupérée : régularisation à valider par l'expert-comptable")).toBeVisible();
  });
});
