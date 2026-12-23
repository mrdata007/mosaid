// Both pages share the settings frame. Exercise the draft entirely on TEST fixtures.
import { expect, test } from './settled';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { mockApi } from './mock-api';

for (const lang of ['fr', 'ar'] as const) {
  test(`Sales and accounting settings keep the draft, preview and actions reachable (${lang})`, async ({ page, isMobile }) => {
    const ar = lang === 'ar';
    const seen = await mockApi(page, { permissions: [...DEMO_PERMISSIONS, 'payments.view', 'purchases.view', 'company.edit'] });
    await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 });
    await page.goto('/a/ventes/parametres?lang=' + lang);
    const settings = page.locator('[data-bureau="settings"]');
    const lock = settings.getByRole('checkbox', { name: ar ? 'قفل المبيعات المؤكدة' : 'Verrouiller les ventes confirmées' });
    await expect(lock).toBeEnabled();
    const hit = isMobile ? 48 : 44;
    const rect = await lock.boundingBox();
    expect(rect!.width).toBeGreaterThanOrEqual(hit);
    expect(rect!.height).toBeGreaterThanOrEqual(hit);
    const initial = await lock.isChecked();
    await lock.press('Space');
    await expect(lock).toBeChecked({ checked: !initial });
    const discard = settings.getByRole('button', { name: ar ? 'تجاهل' : 'Annuler', exact: true });
    await discard.click();
    await expect(lock).toBeChecked({ checked: initial });
    await expect(settings.getByText(ar ? 'للقراءة فقط' : 'Lecture seule', { exact: true })).toHaveCount(1);
    if (ar) {
      await expect(settings).toContainText('معفى');
      await expect(settings).not.toContainText('Exonéré');
    }

    await page.goto('/a/comptabilite/parametres?lang=' + lang);
    const format = settings.getByRole('textbox', { name: ar ? 'صيغة رقم الفاتورة' : 'Format du numéro de facture' });
    const preview = settings.getByRole('status', { name: ar ? 'معاينة' : 'Aperçu' });
    await settings.getByText(ar ? 'خيارات أخرى' : "Plus d'options", { exact: true }).click();
    await expect(format).toHaveValue('{kind_prefix}-{year}-{number:0000}');
    await format.fill('{kind_prefix}/{year}/{number:00000}');
    await expect(preview).toContainText('FA/2026/00001');
    expect(await format.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    const save = settings.getByRole('button', { name: ar ? 'حفظ' : 'Enregistrer', exact: true });
    await page.setViewportSize({ width: 844, height: 390 });
    const top = (await save.boundingBox())!.y;
    await settings.getByRole('radio').last().scrollIntoViewIfNeeded();
    await expect(settings.getByRole('radio').last()).toBeInViewport();
    expect((await save.boundingBox())!.y).toBe(top);
    await discard.click();
    await expect(preview).toContainText('FA-2026-0001');
    expect(seen.filter((request) => /company\.set_|vat\.save/.test(request.path))).toHaveLength(0);
  });
}
