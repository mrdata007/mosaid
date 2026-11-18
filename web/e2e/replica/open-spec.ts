import type { Browser, Page } from '@playwright/test';
import type { ReplicaSpec } from '../../tools/metrics';
import { replicaApi } from './replica-api';

/** Opens a spec's screen exactly as the gates see it (frame, fixtures, clicks). Shared with the diff. */
export async function openSpecScreen(browser: Browser, baseURL: string | undefined, spec: ReplicaSpec): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, viewport: spec.viewport_css, deviceScaleFactor: spec.dpr });
  const page = await ctx.newPage();
  await replicaApi(page, spec.setup?.routes ?? {});
  await page.goto(spec.route);
  await page.locator('#app').waitFor();
  // apps and views are lazy chunks (W10b-8): wait until they are loaded and the screen left its loading state
  await page.waitForLoadState('networkidle');
  await page.locator('.o-state--loading').waitFor({ state: 'detached' });
  await page.evaluate(() => document.fonts.ready);
  for (const sel of spec.setup?.clicks ?? []) await page.locator(sel).first().click();
  // let menus settle; nothing animates in the replica build's measured parts
  await page.waitForTimeout(100);
  return page;
}

