import { expect, test } from './settled';
import { mockApi } from './mock-api';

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
      // A read-only list has a compact title. Its full-size overflow target fits on the pager row.
      const button = (await actions.boundingBox())!;
      const pager = (await page.locator('.o-pager').boundingBox())!;
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.width).toBeGreaterThanOrEqual(44);
      expect(Math.abs(button.y + button.height / 2 - pager.y - pager.height / 2)).toBeLessThan(2);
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
