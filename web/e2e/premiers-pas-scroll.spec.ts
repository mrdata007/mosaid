// « Premiers pas » (/premiers-pas) must scroll to its last step and its last button with the mouse wheel / finger,
// at Ali's laptop (1280 x 631, Windows 150 %), a taller laptop (1280 x 800) and two phones (390 x 844, 360 x 640),
// French and Arabic (RTL), light and dark. Live 2026-12-14: the guide sat straight in main.o-action-manager, which
// clips, so everything under « Votre métier » was cut off and the wheel did nothing. Mock data only.
import { OWNER } from '../src/apps/accueil/fixtures';
import { SESSION_PROOF_HEADER } from '../src/onboarding/eligibility';
import { GUIDE_TEST_PROOF, guideServer } from '../src/onboarding/fixtures';
import { mockApi, signedIn } from './mock-api';
import { expect, test, type Locator, type Page } from './settled';

const SIZES = {
  desktop: [{ width: 1280, height: 631 }, { width: 1280, height: 800 }],
  phone: [{ width: 390, height: 844 }, { width: 360, height: 640 }],
} as const;

async function open(page: Page, lang: 'fr' | 'ar') {
  await mockApi(page, {
    permissions: OWNER,
    first: guideServer(),
    routes: {
      ...signedIn,
      'GET /v1/web/session': {
        status: 200,
        body: { state: 'signed_in', displayName: 'Samir Démo' },
        headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }),
      },
    },
  });
  await page.goto(`/premiers-pas?lang=${lang}`);
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  await expect(page.locator('.mo-onboarding__step')).toHaveCount(6);
  await page.evaluate(() => document.fonts.ready);
}

/** The element is inside the window and is what a click at its centre would hit (no header, FAB or clip over it). */
async function reachable(page: Page, target: Locator) {
  const box = await target.boundingBox();
  expect(box, 'target has a box').not.toBeNull();
  const vp = page.viewportSize()!;
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height + 1);
  const hit = await target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top !== null && (el === top || el.contains(top));
  });
  expect(hit, 'nothing covers it').toBe(true);
}

for (const lang of ['fr', 'ar'] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`Premiers pas scrolls to its last step and button, ${lang}, ${scheme}`, async ({ page }) => {
      const project = test.info().project.name as keyof typeof SIZES;
      await page.emulateMedia({ colorScheme: scheme });
      for (const size of SIZES[project] ?? SIZES.desktop) {
        await page.setViewportSize(size);
        await open(page, lang);
        const scroller = page.locator('.o-content:has(.mo-onboarding)');
        // a person scrolls with the wheel (desktop) or the finger (phone, same scroll box): wheel over the steps
        const first = page.locator('.mo-onboarding__step').first();
        const fb = (await first.boundingBox())!;
        await page.mouse.move(fb.x + fb.width / 2, Math.min(fb.y + 10, size.height - 10));
        for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 600);
        if (process.env.PREMIERS_PAS_SHOTS) {
          await page.waitForTimeout(300);
          await page.screenshot({ path: `${process.env.PREMIERS_PAS_SHOTS}/premiers-pas-${size.width}x${size.height}-${lang}-${scheme}-after-wheel.png` });
        }
        const lastStep = page.locator('.mo-onboarding__step').last();
        await reachable(page, lastStep.locator('h2'));
        await reachable(page, lastStep.locator('.mo-onboarding__actions > :is(a, button)').last());
        // the owner's last button of the page (« Masquer le guide »)
        await reachable(page, page.locator('.mo-onboarding > .o-btn--outline'));
        // and it is the guide's own scroll box that moved (the shell's main clips, it never scrolls)
        await expect(scroller).toHaveCount(1);
        // the guide is taller than every one of these windows: it must be its own scroll box
        const tall = await scroller.evaluate((el) => el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY));
        expect(tall, `${size.width} x ${size.height}: the guide scrolls itself`).toBe(true);
        await expect.poll(() => scroller.evaluate((el) => Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight - 1)).toBe(true);
        // nothing scrolls sideways
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
        if (process.env.PREMIERS_PAS_SHOTS) {
          await page.screenshot({ path: `${process.env.PREMIERS_PAS_SHOTS}/premiers-pas-${size.width}x${size.height}-${lang}-${scheme}-bottom.png` });
        }
      }
    });
  }
}
