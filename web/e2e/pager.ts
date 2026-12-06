// Pager text: "1-80 / 95" beside the search on desktop; on phones the pager sits under the rows as "95 · Devis".
import { expect, type Page } from '@playwright/test';

export async function expectPager(page: Page, range: string, total: number) {
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  if (phone) return expect(page.locator('.o-pager--footer .o-pager__value')).toContainText(String(total));
  await expect(page.getByText(`${range} / ${total}`)).toBeVisible();
}
