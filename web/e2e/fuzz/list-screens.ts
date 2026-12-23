// FUZZ_ALL=1: finds every screen once, before the tests are made (one test per screen).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, type FullConfig } from '@playwright/test';
import { discover } from '../screens';
import { ownerSession } from './session';

export const SCREENS_FILE = path.resolve('test-results/fuzz-screens.json');

export default async function listScreens(config: FullConfig) {
  if (!process.env.FUZZ_ALL) return;
  const { baseURL, channel, viewport, locale, timezoneId } = config.projects[0]!.use;
  const browser = await chromium.launch({ channel });
  const page = await browser.newPage({ baseURL, viewport, locale, timezoneId });
  await ownerSession(page);
  await page.goto('/apps');
  await page.locator('.design-destinations a[href^="/a/"]').first().waitFor();
  const screens = await discover(page);
  await browser.close();
  if (screens.length < 100) throw new Error(`Only ${screens.length} screens found: the menu reader is broken`);
  mkdirSync(path.dirname(SCREENS_FILE), { recursive: true });
  writeFileSync(SCREENS_FILE, JSON.stringify(screens));
}
