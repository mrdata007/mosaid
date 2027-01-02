// W4-4 Paiements occasionnels in the built app over an invented server (invented people and figures): the year's list
// with the legal rate, a new payee and draft with the preview, confirm, the voucher download (streamed by the server),
// at 894 px and 375 px, in French and in Arabic (right to left, nothing wider than the screen). Only payroll.occasional_*
// ops are called by the screen.
import { expect, test, type Page } from './settled';
import {
  mePermissions,
  payrollOccasionalConfirm,
  payrollOccasionalCreate,
  payrollOccasionalGet,
  payrollOccasionalList,
  payrollOccasionalPayeeSave,
  payrollOccasionalPayeesList,
  payrollOccasionalRate,
  payrollOccasionalYear,
  payrollPaymentSources,
  type OpOutput,
} from '@erp/contract';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { demoFixtures } from '../src/apps/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

type Payment = OpOutput<typeof payrollOccasionalGet>;
const P1 = '00000000-0000-4000-8000-00000000d001';
const NEW = '00000000-0000-4000-8000-00000000d009';
const PAYEE = '00000000-0000-4000-8000-00000000e001';
const RH = ['employees.view', 'employees.edit', 'wages.view', 'wages.edit', 'payroll.view', 'payroll.prepare', 'payroll.pay'];

const confirmed: Payment = {
  id: P1, payeeId: PAYEE, payeeName: 'Youssef Démo', paidOn: '2026-10-15', description: 'Peinture fictive d’un local', method: 'virement',
  grossCentimes: 250_000, rateBp: 3000, withholdingCentimes: 75_000, netCentimes: 175_000, status: 'valide', number: 'OCC-2026-0001',
  confirmedAt: '2026-10-15T10:00:00.000Z', cancelledAt: null,
  payee: { fullName: 'Youssef Démo', cin: 'ZX123456', address: '12 rue fictive, Fès', ribLast4: '1296' },
  company: { name: 'Atelier Démo', ice: null, taxId: null, rc: null, address: null, city: null },
  rate: { code: 'payroll.occasional_withholding', validFrom: '2026-01-01', sourceUrl: 'https://x.test', sourceDate: '2026-01-05' },
  netWordsFr: 'mille sept cent cinquante dirhams', createdAt: '2026-10-15T09:00:00.000Z', cancelReason: null,
};
const draft: Payment = { ...confirmed, id: NEW, payeeName: 'Hassan Démo', status: 'brouillon', number: null, confirmedAt: null, grossCentimes: 100_000, withholdingCentimes: 30_000, netCentimes: 70_000,
  payee: { fullName: 'Hassan Démo', cin: 'BK654321', address: '3 rue fictive, Rabat', ribLast4: null } };
const { payeeName: _n, payee: _p, company: _c, rate: _r, netWordsFr: _w, createdAt: _a, cancelReason: _x, ...listRow } = confirmed;

function ops(): FixtureEntry[] {
  const own = [
    fixture(mePermissions, RH),
    fixture(payrollOccasionalList, (i) => (i.year === 2026 ? [{ ...listRow, payeeName: 'Youssef Démo' }] : [])),
    fixture(payrollOccasionalRate, () => ({ code: 'payroll.occasional_withholding', rateBp: 3000, validFrom: '2026-01-01', validTo: '2026-12-31', sourceUrl: 'https://x.test', sourceDate: '2026-01-05', verified: true })),
    fixture(payrollOccasionalYear, () => ({ company: confirmed.company, rows: [{ payeeId: PAYEE, fullName: 'Youssef Démo', cin: 'ZX123456', address: '12 rue fictive, Fès', payments: 1, grossCentimes: 250_000, withholdingCentimes: 75_000, netCentimes: 175_000 }] })),
    fixture(payrollOccasionalPayeesList, [{ id: PAYEE, fullName: 'Youssef Démo', cin: 'ZX123456', address: '12 rue fictive, Fès', ribLast4: '1296', ribChangedAt: null, createdAt: '2026-10-01T09:00:00.000Z' }]),
    fixture(payrollOccasionalPayeeSave, { id: '00000000-0000-4000-8000-00000000e009' }),
    fixture(payrollOccasionalCreate, { id: NEW }),
    fixture(payrollOccasionalGet, (i) => (i.paymentId === NEW ? draft : confirmed)),
    fixture(payrollOccasionalConfirm, { id: NEW }),
    fixture(payrollPaymentSources, { bankAccounts: [], cashRegisters: [], defaultBankAccountId: null, today: '2026-11-20' }),
  ];
  return [...own, ...demoFixtures().filter((f) => !own.some((o) => o.op === f.op))];
}

async function open(page: Page, path: string): Promise<SeenRequest[]> {
  const seen = await mockApi(page, { ops: ops(), routes: signedIn });
  // The voucher / yearly list: a file streamed by the server (POST), never stored.
  await page.route('**/v1/payroll/occasional/*', (r) => r.fulfill({
    status: 200, contentType: 'application/pdf', body: '%PDF-1.3 fictif',
    headers: { 'Content-Disposition': 'attachment; filename="mosaid-OCC-2026-0001-fr.pdf"', 'Cache-Control': 'private, no-store' },
  }));
  await page.goto(path);
  return seen;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

/** Nothing wider than the screen (no sideways scroll at phone width). */
async function fitsWidth(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(1);
}

for (const width of [894, 375]) {
  test.describe(`Paiements occasionnels at ${width} px`, () => {
    test.use({ viewport: { width, height: 820 } });
    test.beforeEach(({}, info) => test.skip(info.project.name !== 'desktop', 'one browser profile; the width is set here'));

    test('French: the year, the rate, a new payee and draft with the preview, confirm, the voucher', async ({ page }) => {
      const seen = await open(page, '/a/paie/occasionnels?y=2026');
      const list = page.getByRole('list', { name: 'Paiements de l’année' });
      await expect(list.getByRole('link')).toHaveCount(1);
      await expect(list).toContainText('Youssef Démo');
      await expect(list).toContainText('Confirmé');
      await expect(page.getByText('Retenue IR 2026 : 30 % du brut (CGI, art. 73-II-G-1°).')).toBeVisible();
      await expect(page.getByRole('list', { name: 'État annuel par bénéficiaire' })).toContainText('Youssef Démo · ZX123456');
      await settle(page);
      await fitsWidth(page);
      await page.screenshot({ path: test.info().outputPath(`occ-list-fr-${width}.png`), fullPage: true });

      await page.getByRole('button', { name: 'Nouveau paiement' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Bénéficiaire').selectOption('new');
      await dialog.getByLabel('Nom et prénom').fill('Hassan Démo');
      await dialog.getByLabel('CIN', { exact: true }).fill('bk 654321');
      await dialog.getByLabel('Adresse').fill('3 rue fictive, Rabat');
      await dialog.getByLabel('Date du paiement').fill('20/11/2026');
      await dialog.getByLabel('Date du paiement').press('Tab');
      await dialog.getByLabel('Travail fait').fill('Plomberie fictive');
      await dialog.getByLabel('Montant brut (DH)').fill('1 000');
      await expect(dialog).toContainText(/300,00/);
      await expect(dialog).toContainText(/700,00/);
      await fitsWidth(page);
      await page.screenshot({ path: test.info().outputPath(`occ-new-fr-${width}.png`) });
      await dialog.getByRole('button', { name: 'Préparer' }).click();
      await expect(page).toHaveURL(new RegExp(`p=${NEW}`));
      await expect(page.getByText('Brouillon : pas encore dans la comptabilité, pas de numéro.')).toBeVisible();
      expect(seen.filter((r) => r.path === '/v1/op/payroll.occasional_payee_save').map((r) => r.body)).toEqual([
        expect.objectContaining({ payeeId: null, fullName: 'Hassan Démo', cin: 'BK654321', address: '3 rue fictive, Rabat' }),
      ]);
      expect(seen.filter((r) => r.path === '/v1/op/payroll.occasional_create').map((r) => r.body)).toEqual([
        expect.objectContaining({ paidOn: '2026-11-20', grossCentimes: 100_000, description: 'Plomberie fictive', method: 'virement' }),
      ]);

      await page.getByRole('button', { name: 'Confirmer le paiement' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Confirmer le paiement' }).click();
      await expect.poll(() => seen.filter((r) => r.path === '/v1/op/payroll.occasional_confirm').length).toBe(1);

      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Reçu (PDF)' }).click();
      expect((await download).suggestedFilename()).toBe('mosaid-OCC-2026-0001-fr.pdf');
      await settle(page);
      await fitsWidth(page);
      await page.screenshot({ path: test.info().outputPath(`occ-detail-fr-${width}.png`), fullPage: true });
      const opsCalled = seen.map((r) => r.path).filter((p) => p.startsWith('/v1/op/payroll.'));
      expect(opsCalled.every((p) => p.startsWith('/v1/op/payroll.occasional_') || p === '/v1/op/payroll.payment_sources')).toBe(true);
    });

    test('Arabic: right to left, Arabic words, the same figures, nothing wider than the screen', async ({ page }) => {
      await open(page, '/a/paie/occasionnels?y=2026&lang=ar');
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      const list = page.getByRole('list', { name: 'أداءات السنة' });
      await expect(list).toContainText('مؤكد');
      await expect(list).toContainText(/1\s?750,00/);
      await expect(page.getByRole('button', { name: 'أداء جديد' })).toBeVisible();
      await settle(page);
      await fitsWidth(page);
      await page.screenshot({ path: test.info().outputPath(`occ-list-ar-${width}.png`), fullPage: true });
      await page.goto(`/a/paie/occasionnels?y=2026&p=${P1}&lang=ar`);
      await expect(page.getByText('الصافي المؤدى', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('الصافي المستحق', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'الوصل (PDF)' })).toBeVisible();
      await settle(page);
      await fitsWidth(page);
      await page.screenshot({ path: test.info().outputPath(`occ-detail-ar-${width}.png`), fullPage: true });
      await page.goto(`/a/paie/occasionnels?y=2026&p=${NEW}&lang=ar`);
      await expect(page.getByText('الصافي المستحق', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('الصافي المؤدى', { exact: true })).toHaveCount(0);
      await settle(page);
      await fitsWidth(page);
    });
  });
}

test('phone: the calendar button of a new payment stays whole inside its window, in French and Arabic', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone only');
  for (const lang of ['fr', 'ar']) {
    await open(page, `/a/paie/occasionnels?y=2026&lang=${lang}`);
    await page.getByRole('button', { name: lang === 'fr' ? 'Nouveau paiement' : 'أداء جديد' }).first().click();
    const dialog = page.getByRole('dialog');
    const button = dialog.locator('.o-date__btn');
    await button.scrollIntoViewIfNeeded();
    const [b, form] = [(await button.boundingBox())!, (await dialog.locator('.o-pa-occ-form').boundingBox())!];
    expect(b.x).toBeGreaterThanOrEqual(form.x - 1);
    expect(b.x + b.width).toBeLessThanOrEqual(form.x + form.width + 1);
    await page.screenshot({ path: test.info().outputPath(`occ-new-phone-${lang}.png`) });
  }
});
