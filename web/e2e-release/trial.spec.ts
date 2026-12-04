import { expect, test } from '@playwright/test';
import { control, op, signInFixture, webHeaders } from './browser';

test('the owner is warned before read-only on day 30 and before blocking on day 60', async ({ page }) => {
  await signInFixture(page, 'trial');
  const company = (await op<{ id: string }>(page, 'me.company')).id;
  // Day zero is the Casablanca sign-up date. Exercise the adjacent days using the same company and device.
  for (const [age, access] of [[29, 'full'], [30, 'read_only'], [31, 'read_only'], [59, 'read_only'], [60, 'blocked'], [61, 'blocked']] as const) {
    await test.step('day ' + age, async () => {
      await control('/trial/' + age);
      await page.reload();
      const plan = await op<{ access: string; isOwner: boolean }>(page, 'plan.status');
      expect.soft(plan, 'day ' + age + ' plan').toMatchObject({ access, isOwner: true });
      const write = await page.request.post('/v1/op/customers.create', { headers: webHeaders, data: { name: 'Trial day ' + age } });
      const read = await page.request.post('/v1/op/customers.list', { headers: webHeaders, data: {} });
      if (access === 'full') expect(write.status()).toBe(200);
      else expect.soft([write.status(), (await write.json()).code], 'day ' + age + ' write')
        .toEqual([403, access === 'blocked' ? 'account_blocked' : 'account_read_only']);
      expect.soft(read.status(), 'day ' + age + ' read').toBe(access === 'blocked' ? 403 : 200);
      if (age === 29) {
        const warning = page.getByRole('status').filter({ hasText: /essai/i });
        await expect.soft(warning, 'one day before losing write access').toContainText(/1 jour|demain/i);
        await expect.soft(warning, 'owner can tell that editing will stop').toContainText(/lecture seule|consulter|ajout|modifi|écri/i);
      }
      if (age === 30) await expect.soft(page.locator('.o-plan-strip'), 'day 30 owner notice').toContainText(/consulter|lecture seule/i);
      if (age === 59) {
        const warning = page.getByRole('status').filter({ hasText: /bloqu|blocage|accès.*(suspend|ferm|interromp)/i });
        await expect.soft(warning, 'one day before losing read access').toContainText(/demain|1 jour|24 h/i);
      }
      if (access === 'blocked') {
        expect.soft((await read.json()).code).toBe('account_blocked');
        await expect.soft(page.getByRole('heading', { name: /essai est terminé/i })).toBeVisible();
      }
      expect((await op<{ id: string }>(page, 'me.company')).id).toBe(company);
    });
  }
});
