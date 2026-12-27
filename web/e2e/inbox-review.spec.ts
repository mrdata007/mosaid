import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { demoFixtures } from '../src/apps/fixtures';
import { demoInbox, IB, inboxServer, OFFICE } from '../src/apps/inbox/fixtures';
import { mockApi } from './mock-api';
import { expect, test } from './settled';

const name = 'Société des Menuiseries et Aménagements du Moyen Atlas SARL';

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('Single HR notice and separate reject and delete actions · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const items = demoInbox();
      const invoice = items.find(i => i.item.id === IB.invoice)!.item;
      invoice.hrGate = 'unknown';
      invoice.checkReason = 'hr_gate_unknown';
      invoice.partnerName = name;
      invoice.totalCentimes = 12_600_000_000;
      if (invoice.fields) {
        invoice.fields.partnerName = name;
        invoice.fields.totalCentimes = invoice.totalCentimes;
      }
      const inbox = inboxServer({ items });
      const ops = [fixture(mePermissions, OFFICE), ...demoFixtures().filter(f => f.op !== mePermissions), ...inbox.entries];
      const seen = await mockApi(page, { ops });
      await page.route('**/v1/files/*', r => r.fulfill({ status: 200, contentType: 'image/png',
        body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4AWNcAAQMQMDEAAUAJvYChG52FJAAAAAASUVORK5CYII=', 'base64') }));
      await page.goto(`/a/inbox/boite?item=${IB.invoice}&lang=${lang}`);
      const buttons = page.locator('.o-inbox .o-statusbar__buttons');
      await expect(buttons).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      const hr = page.locator('.o-inbox-item__banner').filter({ hasText: lang === 'ar' ? /الموارد البشرية/ : /RH/ });
      await expect(hr).toHaveCount(1);
      await expect(hr).toBeInViewport({ ratio: 1 });
      await expect(buttons.getByRole('button', { name: lang === 'ar' ? /ليست وثيقة/ : /pas un document RH/ })).toBeVisible();
      await expect(buttons.getByRole('button', { name: lang === 'ar' ? 'رفض' : 'Rejeter', exact: true })).toBeVisible();
      const remove = buttons.getByRole('button', { name: lang === 'ar' ? 'حذف' : 'Supprimer', exact: true });
      await expect(remove.locator('svg')).toBeVisible();
      for (const button of await buttons.locator('button').all()) {
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(page.viewportSize()!.width < 768 ? 44 : 36);
      }
      await remove.click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(seen.some(r => /inbox\.(bin|reject)$/.test(r.path))).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
