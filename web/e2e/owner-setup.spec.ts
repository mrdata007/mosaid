// « Tout activer en une fois » (docs/owner-setup.md) in the real browser: the five screens on a phone and a computer,
// French and Arabic, light and dark. Nothing scrolls sideways, every control is 44 px on the phone, the last button can be reached.
import { planStatus } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { demoPlan } from '../src/apps/fixtures';
import { OWNER } from '../src/apps/accueil/fixtures';
import { SESSION_PROOF_HEADER } from '../src/onboarding/eligibility';
import { GUIDE_TEST_PROOF, guideServer } from '../src/onboarding/fixtures';
import { setupServer } from '../src/onboarding/setup/fixtures';
import { defaultOps, mockApi, signedIn } from './mock-api';
import { expect, test, type Page } from './settled';

async function open(page: Page, lang: 'fr' | 'ar') {
  const server = setupServer({}, { permissions: OWNER });
  const own = [fixture(planStatus, { ...demoPlan({ isOwner: true }), tier: 'pro' }), ...server.entries, ...guideServer()];
  const named = new Set(own.map((e) => e.op.name));
  const seen = await mockApi(page, {
    ops: [...own, ...defaultOps().filter((e) => !named.has(e.op.name))],
    routes: {
      ...signedIn,
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' }, headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }) },
    },
  });
  await page.goto(`/premiers-pas/activer?lang=${lang}`);
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  return { ...server, seen };
}

async function sound(page: Page, name: string) {
  await expect(page.locator('.mo-setup__actions')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const phone = test.info().project.name === 'phone';
  const found = await page.evaluate((touch) => {
    const scroller = document.querySelector<HTMLElement>('.o-content:has(.mo-setup)')!;
    const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth > 1 || scroller.scrollWidth - scroller.clientWidth > 1;
    const small = !touch ? [] : [...document.querySelectorAll<HTMLElement>('.mo-setup a, .mo-setup button, .mo-setup label, .mo-setup__bar .o-btn')].filter((x) => x.getBoundingClientRect().height < 43.5).map((x) => x.textContent);
    const cut = [...document.querySelectorAll<HTMLElement>('.mo-setup__steps li, .mo-setup__line, .mo-setup .o-btn, .mo-setup__bar .o-btn')].filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.textContent);
    return { wide, small, cut };
  }, phone);
  expect(found, name).toEqual({ wide: false, small: [], cut: [] });
  if (process.env.SETUP_SHOTS) await page.screenshot({ path: `${process.env.SETUP_SHOTS}/${name}-${test.info().project.name}.png` });
}

for (const lang of ['fr', 'ar'] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`the owner sets everything up, ${lang}, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const { on, seen } = await open(page, lang);
      const next = page.locator('.mo-setup__actions .o-btn--primary');
      const shot = (n: string) => sound(page, `${n}-${lang}-${scheme}`);
      await expect(next).toBeDisabled();
      await page.locator('.mo-industry__tile').nth(1).click();
      await expect(next).toBeEnabled();
      await shot('1');
      await next.click();
      await expect(page.locator('.mo-setup__question')).toHaveCount(3);
      for (const q of await page.locator('.mo-setup__question').all()) await q.locator('button').first().click();
      await shot('2');
      await next.click();
      await expect(page.locator('.mo-setup__pick')).toHaveCount(4);
      await shot('3');
      await next.click();
      await expect(page.locator('.mo-setup__state[data-state="on"]')).toHaveCount(5);
      expect(on).toMatchObject({ finance: true, forecast: true, offline: true, messages: true, photos: false, text: false, voice: false, portal: false, links: false });
      await shot('3b');
      await next.click();
      await expect(page.locator('.mo-setup__accept')).toHaveCount(7);
      await shot('4');
      await page.locator('.mo-setup__accept').first().click();
      await expect(page.locator('.mo-setup__state[data-state="on"]')).toHaveCount(1);
      await next.click();
      await expect(page.locator('.mo-setup__done li')).toHaveCount(6);
      await shot('5');
      // the browser asked for these switches and no other
      const asked = seen.map((r) => r.path).filter((p) => /company\.(set_|enable_)/.test(p) && !p.endsWith('set_industry'));
      expect(asked.map((p) => p.split('/').pop())).toEqual(['company.enable_finance_agent', 'company.set_cash_forecast', 'company.set_install_app', 'company.set_team_chat', 'company.set_capture']);
      await page.goBack();
      await expect(page.locator('.mo-setup__accept').first()).toBeVisible();
    });
  }
}
