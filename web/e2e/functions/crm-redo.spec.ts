// Second pass of the CRM row whose first click hit the stage header named « Nouveau » instead of the control-panel button.
import { test, type Page } from '@playwright/test';
import { roleContext } from './ui.js';
import { apiFor, expect, module_, ready, watch } from './kit.js';

let page: Page | undefined;
const m = module_('crm', () => page);

test('crm: Nouveau', async ({ browser }) => {
  const ctx = await roleContext(browser, 'owner');
  page = await ctx.newPage();
  watch(page);
  const api = apiFor(ctx);
  await m.row('Ventes — Mes opportunités — Kanban board', 'Nouveau (control panel)', async () => {
    await page!.goto('/a/crm/pipeline');
    await ready(page!);
    await page!.waitForTimeout(1500);
    await page!.locator('.o-btn--primary', { hasText: 'Nouveau' }).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/crm\/pipeline\/new/);
    await page!.getByLabel('Opportunité').fill('Test fonction — Nouveau (redo)');
    await page!.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect.poll(async () => {
      const r = await api.op<any>('opportunities.list', { filters: ['open'] });
      return ((r.rows ?? r.items ?? r) as any[]).some((x) => x.name === 'Test fonction — Nouveau (redo)');
    }, { timeout: 10000 }).toBe(true);
  });
});
