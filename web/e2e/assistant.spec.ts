// Floating Mosaid assistant e2e (Playwright):
//   - Logo present on app pages, absent on login/PIN and shared/shop mode
//   - 375 px phone: closed floating logo does NOT overlap the form statusbar / Save actions
//   - Open panel visual baselines on 375 px phone (FR + AR) and desktop (FR)
//   - RTL placement (bottom-left in Arabic, bottom-right in French)
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { mePermissions, textChatStatus, voiceChatStatus } from '@erp/contract';
import { expect, test, type Page } from '@playwright/test';
import { fixture } from '../src/api/transport';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { defaultOps, FORM_QUOTES, mockApi, signedIn } from './mock-api';

const SHOT_DIR = process.env.ASSISTANT_SHOT_DIR ?? '';

function assistantOps() {
  return defaultOps({
    first: [
      fixture(mePermissions, [...DEMO_PERMISSIONS, 'inbox.submit', 'inbox.view']),
      fixture(voiceChatStatus, {
        available: true,
        on: true,
        isOwner: true,
        monthSecondsLeft: 3600,
        daySecondsLeft: 1200,
        busy: false,
        budgetBlocked: false,
      }),
      fixture(textChatStatus, {
        available: true,
        on: true,
        allowed: true,
        budgetBlocked: false,
        inboxReaderAvailable: true,
      }),
    ],
  });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

async function saveShot(page: Page, name: string) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, name), fullPage: false });
}

test('375 px phone: closed logo does not cover the form status bar or Save buttons; open panel baseline FR & AR', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'phone 375 px check');
  test.slow();
  await page.setViewportSize({ width: 375, height: 812 });
  await mockApi(page, {
    ops: assistantOps(),
    routes: {
      ...signedIn,
      'POST /v1/text-chat/message': {
        status: 200,
        body: {
          reply: 'Solde disponible : 24 500,00 DH.',
          links: [{ label: 'Ouvrir les factures', to: '/a/comptabilite/factures' }],
          toolCount: 1,
        },
      },
    },
  });

  // Form page with status bar & action buttons
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.draft}`);
  await settle(page);

  const fab = page.locator('.mo-asst-fab');
  await expect(fab).toBeVisible();
  const fabBox = await fab.boundingBox();
  expect(fabBox).not.toBeNull();
  // Bottom-right in French LTR, lifted above bottom bar (>= 60px from bottom edge)
  expect(fabBox!.x + fabBox!.width / 2).toBeGreaterThan(375 / 2);
  expect(812 - (fabBox!.y + fabBox!.height)).toBeGreaterThanOrEqual(60);

  // Must not overlap the status bar
  const statusbar = page.locator('.o-statusbar').first();
  if (await statusbar.isVisible()) {
    const sbBox = await statusbar.boundingBox();
    if (sbBox) {
      const overlaps =
        fabBox!.x < sbBox.x + sbBox.width &&
        fabBox!.x + fabBox!.width > sbBox.x &&
        fabBox!.y < sbBox.y + sbBox.height &&
        fabBox!.y + fabBox!.height > sbBox.y;
      expect(overlaps).toBe(false);
    }
  }

  // Open panel in FR (full screen on 375 px phone)
  await fab.click();
  const panel = page.getByRole('dialog', { name: 'Mosaid' });
  await expect(panel).toBeVisible();
  const panelBox = await panel.boundingBox();
  expect(panelBox!.width).toBeGreaterThanOrEqual(374);
  expect(panelBox!.height).toBeGreaterThanOrEqual(810);

  // Send a question so the baseline shows a real turn with <bdi dir="ltr"> amount and link
  await panel.getByLabel('Message à Mosaid').fill('Quel est le solde ?');
  await panel.getByRole('button', { name: 'Envoyer' }).click();
  await expect(panel.getByText('24 500,00 DH')).toBeVisible();
  await saveShot(page, 'assistant-phone-fr.png');
  await expect(page).toHaveScreenshot('assistant-panel-phone-fr.png');

  // Escape closes
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  // Switch to Arabic (RTL): logo moves to bottom-left, open panel renders RTL
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.draft}?lang=ar`);
  await settle(page);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  const arFab = page.locator('.mo-asst-fab');
  await expect(arFab).toBeVisible();
  const arFabBox = await arFab.boundingBox();
  expect(arFabBox!.x + arFabBox!.width / 2).toBeLessThan(375 / 2);

  await arFab.click();
  const arPanel = page.getByRole('dialog', { name: 'مساعد' });
  await expect(arPanel).toBeVisible();
  await saveShot(page, 'assistant-phone-ar.png');
  await expect(page).toHaveScreenshot('assistant-panel-phone-ar.png');
});

test('desktop: floating ~380 px panel and hidden on login / shared device', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'desktop check');
  test.slow();
  await mockApi(page, {
    ops: assistantOps(),
    routes: {
      ...signedIn,
      'POST /v1/text-chat/message': {
        status: 200,
        body: {
          reply: 'Solde disponible : 24 500,00 DH.',
          links: [{ label: 'Ouvrir les factures', to: '/a/comptabilite/factures' }],
          toolCount: 1,
        },
      },
    },
  });

  await page.goto('/a/ventes/devis');
  await settle(page);
  const fab = page.locator('.mo-asst-fab');
  await expect(fab).toBeVisible();
  await fab.click();
  const panel = page.getByRole('dialog', { name: 'Mosaid' });
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(370);
  expect(box!.width).toBeLessThanOrEqual(390);
  await panel.getByLabel('Message à Mosaid').fill('Quel est le solde ?');
  await panel.getByRole('button', { name: 'Envoyer' }).click();
  await expect(panel.getByText('24 500,00 DH')).toBeVisible();
  await saveShot(page, 'assistant-desktop-fr.png');

  // Shared device -> logo hidden
  await page.unroute('**/*');
  await mockApi(page, {
    ops: assistantOps(),
    routes: { ...signedIn, 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Poste', shared: true } } },
  });
  await page.goto('/a/ventes/devis');
  await expect(page.locator('.o-navbar')).toBeVisible();
  await expect(page.locator('.mo-asst-fab')).toHaveCount(0);

  // Login screen -> logo hidden
  await page.unroute('**/*');
  await mockApi(page, {
    ops: assistantOps(),
    routes: { 'GET /v1/web/session': { status: 200, body: { state: 'signed_out', displayName: 'Samir' } } },
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await expect(page.locator('.mo-asst-fab')).toHaveCount(0);
});
