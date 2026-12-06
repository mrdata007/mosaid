import { expect, test } from './settled';
import { mockApi, signedIn } from './mock-api';

for (const lang of ['fr', 'ar'] as const) {
  test(`filtered invoices and aged balance downloads (${lang})`, async ({ page }, info) => {
    await page.setViewportSize({ width: info.project.name === 'phone' ? 375 : 1440, height: 900 });
    await mockApi(page, { permissions: ['sales.view', 'partners.view', 'payments.view', 'vat.view'] });
    const bodies: Record<string, unknown>[] = [];
    await page.route('**/v1/export/*', async (route) => {
      const body = route.request().postDataJSON();
      bodies.push(body);
      const ext = body.format;
      await route.fulfill({
        status: 200,
        headers: {
          'Content-Type': ext === 'csv' ? 'text/csv' : 'application/pdf',
          'Content-Disposition': `attachment; filename="mosaid-test-2026-11-25.${ext}"`,
        },
        body: ext === 'csv' ? '\ufeffClient;Total\r\n' : '%PDF-1.4',
      });
    });
    await page.goto('/a/comptabilite/factures?f=overdue&lang=' + lang);
    const actions = page.getByRole('button', { name: lang === 'ar' ? 'إجراءات' : 'Actions', exact: true }).first();
    await expect(actions).toBeVisible();
    if (info.project.name === 'phone') {
      // Phone: the pager is under the rows; the overflow target sits on the control row beside the search box.
      const button = (await actions.boundingBox())!;
      const search = (await page.locator('.o-searchview').first().boundingBox())!;
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.width).toBeGreaterThanOrEqual(44);
      expect(Math.abs(button.y + button.height / 2 - search.y - search.height / 2)).toBeLessThan(2);
    }
    await actions.click();
    await page.getByRole('menuitem', { name: lang === 'ar' ? 'تصدير' : 'Exporter', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('CSV').check();
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: lang === 'ar' ? 'تصدير' : 'Exporter', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('mosaid-test-2026-11-25.csv');
    expect(bodies[0]).toMatchObject({
      op: 'invoices.list',
      lang,
      format: 'csv',
      query: { filters: expect.arrayContaining(['overdue']) },
    });
    await page.goto('/a/comptabilite/balance-clients?lang=' + lang);
    const pdf = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PDF', exact: true }).click();
    expect((await pdf).suggestedFilename()).toBe('mosaid-test-2026-11-25.pdf');
    expect(bodies[1]).toMatchObject({ report: 'aged_customers', params: { asOf: null }, lang, format: 'pdf' });
  });
}

// The shared mock API (no test route): the accountant file asks for the PIN, then downloads.
test('accountant workbook through the shared export fixtures: PIN first, then the file', async ({ page }, info) => {
  await page.setViewportSize({ width: info.project.name === 'phone' ? 375 : 1440, height: 900 });
  const seen = await mockApi(page, {
    permissions: ['sales.view', 'partners.view', 'payments.view', 'supplier_payments.view', 'purchases.view', 'expenses.view', 'vat.view'],
    routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
  });
  await page.goto('/a/comptabilite/rapport-taxes?lang=fr');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Télécharger le dossier', exact: true }).click();
  await page.getByLabel(/^Code PIN/).fill('482913');
  await page.getByRole('button', { name: 'Valider' }).click();
  expect((await download).suggestedFilename()).toBe('mosaid-accountant-2026-11-25.xlsx');
  const calls = seen.filter((r) => r.path === '/v1/export/accountant');
  expect(calls).toHaveLength(2);
  expect(calls[1]!.body).toMatchObject({ lang: 'fr', from: expect.any(String), to: expect.any(String) });
});
