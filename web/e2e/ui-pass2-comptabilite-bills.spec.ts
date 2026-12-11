// UI Pass 2 PR 2 (F008, F009, F010, UI-03a): Supplier bill Total TTC / TVA auto-update on 20 % VAT, single
// missing-date notice, and DateInput (dd/mm/yyyy, never native <input type="date">) in Nouveau carnet.
import { billsGet, instrumentBookAccounts, instrumentBooksList } from '@erp/contract';
import { expect, test } from './settled';
import { fixture } from '../src/api/transport';
import { defaultOps, mockApi, signedIn } from './mock-api';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { billId, demoBills } from '../src/apps/comptabilite/fixtures';

const PERMS = [
  ...DEMO_PERMISSIONS,
  'purchases.view',
  'purchases.draft',
  'purchases.manage',
  'purchases.post',
  'supplier_payments.view',
  'supplier_payments.record',
  'cheques.prepare',
  'cheques.issue',
  'payroll.view',
  'payroll.prepare',
  'payroll.pay',
  'cash.view',
  'cash.manage',
];

const OPS = [
  fixture(instrumentBooksList, []),
  fixture(instrumentBookAccounts, [
    { id: '10000000-0000-4000-8000-0000000000a1', label: 'Compte courant', bankName: 'Attijariwafa' },
  ]),
  ...defaultOps({ permissions: PERMS }),
];

test.describe('UI pass 2 PR 2: supplier bill VAT sync, single date warning, DateInput everywhere', () => {
  test('1280x631: supplier bill updates Total TTC (imprimé) and TVA (imprimée) when 20 % VAT is selected', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    await mockApi(page, { ops: OPS, routes: signedIn });

    await page.goto('/a/comptabilite/factures-fournisseurs/new?lang=fr');
    await expect(page.getByRole('combobox', { name: 'Fournisseur' })).toBeVisible();

    await page.getByRole('button', { name: 'Ajouter un produit' }).click();
    await page.getByLabel('Hors taxes 1').fill('3000');
    await expect(page.getByLabel('Total TTC (imprimé)')).toHaveValue('3000,00');

    await page.getByLabel('Taux de TVA 1').selectOption('2000');
    await expect(page.getByLabel('TVA 1', { exact: true })).toHaveValue('600,00');
    await expect(page.getByLabel('Total TTC (imprimé)')).toHaveValue('3600,00');
    await expect(page.getByLabel('TVA (imprimée)')).toHaveValue('600,00');
  });

  test('1280x631 FR & AR: Nouveau carnet uses DateInput (dd/mm/yyyy), never native <input type="date">', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    await mockApi(page, { ops: OPS, routes: signedIn });

    for (const [lang, btnLabel] of [
      ['fr', 'Nouveau carnet'],
      ['ar', 'دفتر جديد'],
    ] as const) {
      await page.goto(`/a/comptabilite/carnets?lang=${lang}`);
      await page.getByRole('button', { name: btnLabel }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('input[type="date"]')).toHaveCount(0);
      const dateInput = dialog.locator('.o-date__input').first();
      await expect(dateInput).toBeVisible();
      await expect(dateInput).toHaveValue(/^\d{2}\/\d{2}\/\d{4}$/);
      await page.keyboard.press('Escape');
    }
  });

  test('1280x631: missing invoice date on needs_check(invalid_date) bill is shown once (not duplicated under the field)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    const base = demoBills().find((b) => b.status === 'needs_check')!;
    const noDate = { ...base, id: billId(98), invoiceDate: null, checkReason: 'invalid_date' as const };
    const ops = [
      fixture(billsGet, noDate),
      ...OPS.filter((e) => e.op !== billsGet),
    ];
    await mockApi(page, { ops, routes: signedIn });

    await page.goto(`/a/comptabilite/factures-fournisseurs/${noDate.id}?lang=fr`);
    await expect(page.getByText('À compléter : la date de la facture manque (ou elle est dans le futur)')).toBeVisible();
    await expect(page.getByText('Obligatoire pour demander la vérification et pour confirmer.')).toHaveCount(0);
  });
});
