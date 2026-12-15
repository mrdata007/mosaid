// W2: fonts come from our own bundle, nothing is fetched from another origin, the page runs under the
// production CSP, ?rtl=1 turns the page right-to-left, and the built files never name the reference ERP.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { moneyDirectorAccess, textChatStatus, voiceChatStatus } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { defaultOps, mockApi } from './mock-api';

test.beforeEach(async ({ page }) => {
  // the floating assistant asks both status ops on every page: answered "off" so no 404 reaches the console
  await mockApi(page, {
    ops: [
      fixture(moneyDirectorAccess, { enabled: false, owner: false, weekly: false, receivables: false, exposure: false, cash: false }),
      fixture(voiceChatStatus, { available: false, on: false, isOwner: true, monthSecondsLeft: 0, daySecondsLeft: 0, busy: false, budgetBlocked: false }),
      fixture(textChatStatus, { available: false, on: false, allowed: false, budgetBlocked: false, inboxReaderAvailable: false }),
      ...defaultOps().filter((e) => e.op !== voiceChatStatus && e.op !== textChatStatus),
    ],
  });
});

test('fonts load from the bundle; zero requests to another origin; no CSP violation', async ({ page, baseURL }) => {
  const requests: string[] = [];
  const problems: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));

  const res = await page.goto('/');
  expect(res?.headers()['content-security-policy']).toContain("script-src 'self'");
  await page.evaluate(() => document.fonts.ready);
  // ask for both families (the wordmark font may not be on this screen) and wait until they are loaded
  const loaded = await page.evaluate(async () => {
    await Promise.all([document.fonts.load('16px "IBM Plex Sans"'), document.fonts.load('800 16px "Outfit"')]);
    return document.fonts.check('16px "IBM Plex Sans"') && document.fonts.check('800 16px "Outfit"');
  });
  expect(loaded).toBe(true);

  const origin = new URL(baseURL!).origin;
  const foreign = requests.filter((u) => !u.startsWith('data:') && new URL(u).origin !== origin);
  expect(foreign).toEqual([]);
  expect(requests.some((u) => u.endsWith('.woff2'))).toBe(true);
  expect(problems).toEqual([]);
});

test('?rtl=1 sets dir="rtl" on <html>', async ({ page }) => {
  await page.goto('/?rtl=1');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

test('the built bundle never contains the reference product name', async ({ browserName }, info) => {
  test.skip(info.project.name !== 'desktop' || browserName !== 'chromium', 'file check, once is enough');
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : [p];
    });
  const dist = join(process.cwd(), 'dist');
  // built from letters so this file stays clean; the Arabic spelling (alef-hamza, waw, dal, waw) too: the name must not appear in any language
  const arabic = String.fromCharCode(0x623, 0x648, 0x62f, 0x648);
  const banned = new RegExp(`${['o', 'd', 'o', 'o'].join('')}|${arabic}`, 'i');
  const hits = files(dist)
    .filter((f) => !f.split(/[\\/]/).includes('replica-spec'))
    .filter((f) => banned.test(f) || banned.test(readFileSync(f).toString('latin1')) || banned.test(readFileSync(f).toString('utf8')));
  expect(hits).toEqual([]);
});
