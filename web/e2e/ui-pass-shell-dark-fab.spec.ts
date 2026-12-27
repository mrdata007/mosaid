// UI Pass 2026-12-10 PR 1 (UI-04..UI-09): Shell, Mosaid IA panel/FAB, Dark mode, Search facets (phone), Calendar AA contrast.
import { textChatStatus, voiceChatStatus } from '@erp/contract';
import { expect, test } from './settled';
import { fixture } from '../src/api/transport';
import { defaultOps, mockApi, signedIn } from './mock-api';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';

function relativeLuminance(rgb: string): number {
  const m = rgb.match(/\d+/g);
  if (!m || m.length < 3) return 0;
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(Number(m[0])) + 0.7152 * f(Number(m[1])) + 0.0722 * f(Number(m[2]));
}

function contrast(c1: string, c2: string): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const ALL_OWNER_PERMS = [
  ...DEMO_PERMISSIONS,
  'attendance.draft',
  'attendance.approve',
  'payroll.view',
  'sites.view',
  'sites.view_all',
  'inbox.view',
  'calc.view',
  'production.view',
  'tenders.view',
  'drive.view',
  'projects.view',
  'hr.view',
];

function uiPassOps() {
  const override = new Set<unknown>([voiceChatStatus, textChatStatus]);
  return [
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
    ...defaultOps({ permissions: ALL_OWNER_PERMS }).filter((e) => !override.has(e.op)),
  ];
}

test.describe('UI pass PR 1: shell, assistant panel, FAB, dark mode, search facets, calendar', () => {
  test('1280x631: Mosaid IA panel stays below top bar, calendar passes AA contrast, and dark mode tokens stay readable', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    await mockApi(page, { ops: uiPassOps(), routes: signedIn });

    await page.goto('/a/accueil/accueil');
    await expect(page.locator('.o-state--loading')).toHaveCount(0);

    // UI-04: Mosaid IA panel opens cleanly below the top header on 1280x631
    await page.locator('.design-header .o-assistant-shortcut').click();
    const panel = page.locator('.mo-asst-panel');
    await expect(panel).toBeVisible();
    const panelGeom = await page.evaluate(() => {
      const p = document.querySelector('.mo-asst-panel')!.getBoundingClientRect();
      const h = document.querySelector('.design-header')?.getBoundingClientRect();
      return { top: p.top, bottom: p.bottom, hdrBottom: h ? h.bottom : 0 };
    });
    expect(panelGeom.top).toBeGreaterThanOrEqual(panelGeom.hdrBottom - 4);
    expect(panelGeom.bottom).toBeLessThanOrEqual(631);
    await page.keyboard.press('Escape');

    // UI-09: Calendar week numbers & out-of-month days meet WCAG AA (>= 4.5:1)
    await page.goto('/a/ventes/devis?view=calendar');
    await expect(page.locator('.o-cal__week-no').first()).toBeVisible();
    const calContrast = await page.evaluate(() => {
      const wk = document.querySelector('.o-cal__week-no')!;
      const muted = document.querySelector('.o-cal__day-no[data-muted]');
      const wkSt = getComputedStyle(wk);
      const mutedSt = muted ? getComputedStyle(muted) : null;
      return {
        wkColor: wkSt.color,
        wkBg: wkSt.backgroundColor,
        mutedColor: mutedSt?.color ?? null,
      };
    });
    expect(contrast(calContrast.wkColor, calContrast.wkBg)).toBeGreaterThanOrEqual(4.5);
    if (calContrast.mutedColor) {
      expect(contrast(calContrast.mutedColor, 'rgb(255, 255, 255)')).toBeGreaterThanOrEqual(4.5);
    }

    // UI-07: Switch to dark mode via the real Sombre item (user menu) and verify dark onboarding & active language button + info shape token
    await page.locator('.design-header .o-navbar__user').click();
    await page.getByRole('menuitem', { name: 'Mode sombre' }).click();
    await page.goto('/premiers-pas');
    await expect(page.locator('.mo-onboarding__intro')).toBeVisible();
    await expect(page.locator('.mo-lang__btn[aria-pressed="true"]')).toBeVisible();
    const darkStyles = await page.evaluate(() => {
      const langBtn = document.querySelector('.mo-lang__btn[aria-pressed="true"]')!;
      const st = getComputedStyle(langBtn);
      const rootSt = getComputedStyle(document.documentElement);
      const introBg = getComputedStyle(document.querySelector('.mo-onboarding__intro')!).backgroundImage;
      return {
        langBg: st.backgroundColor,
        langColor: st.color,
        moInfo: rootSt.getPropertyValue('--mo-info').trim(),
        introBg,
      };
    });
    expect(relativeLuminance(darkStyles.langBg)).toBeLessThan(0.15);
    expect(contrast(darkStyles.langColor, darkStyles.langBg)).toBeGreaterThanOrEqual(4.5);
    expect(darkStyles.moInfo).toBe('#a49dfb');
    expect(darkStyles.introBg).not.toContain('240, 235, 255');

    // UI-05 & UI-08: at 1280x631, sticky-action bar (.o-pt-bar) hides the FAB and lower sidebar apps scroll clear of the bottom fade
    await page.goto('/a/pointage/appel');
    await expect(page.locator('.design-rail .design-destinations a[aria-current="page"]')).toBeVisible();
    // The assistant mounts after the rail. It must exist even when the action bar hides it.
    await expect(page.locator('.mo-asst-docked')).toBeAttached();
    const sidebarCheck = await page.evaluate(() => {
      const wrap = document.querySelector('.design-destinations-wrap')!.getBoundingClientRect();
      const active = document.querySelector('.design-rail .design-destinations a[aria-current="page"]')!.getBoundingClientRect();
      // Mount a synthetic sticky bar if mock pointage has no workers, or measure existing one
      const existing = document.querySelector('.o-pt-bar');
      let fabHidden = false;
      if (existing) {
        fabHidden = getComputedStyle(document.querySelector('.mo-asst-docked')!).display === 'none';
      } else {
        const bar = document.createElement('div');
        bar.className = 'o-pt-bar';
        document.body.appendChild(bar);
        fabHidden = getComputedStyle(document.querySelector('.mo-asst-docked')!).display === 'none';
        bar.remove();
      }
      return { activeTop: active.top, activeBottom: active.bottom, wrapTop: wrap.top, wrapBottom: wrap.bottom, fabHidden };
    });
    expect(sidebarCheck.fabHidden).toBe(true);
    expect(sidebarCheck.activeTop).toBeGreaterThanOrEqual(sidebarCheck.wrapTop - 2);
    expect(sidebarCheck.activeBottom).toBeLessThanOrEqual(sidebarCheck.wrapBottom - 20);
  });

  test('390x844 (FR & AR): analysis search bar facet chip never overflows the phone viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page, { ops: uiPassOps(), routes: signedIn });

    for (const lang of ['fr', 'ar'] as const) {
      await page.addInitScript((l) => {
        localStorage.setItem('mosaid.lang', l);
        localStorage.setItem('i18nextLng', l);
      }, lang);
      await page.goto('/a/ventes/analyse-vendeurs');
      await expect(page.locator('.o-facet').first()).toBeVisible();
      const geom = await page.evaluate(() => {
        const vw = window.innerWidth;
        const sw = document.documentElement.scrollWidth;
        const removeBtn = document.querySelector('.o-facet__remove')!.getBoundingClientRect();
        const box = document.querySelector('.o-searchview__box')!.getBoundingClientRect();
        return { vw, sw, btnLeft: removeBtn.left, btnRight: removeBtn.right, boxRight: box.right };
      });
      expect(geom.sw).toBeLessThanOrEqual(geom.vw + 1);
      expect(geom.btnLeft).toBeGreaterThanOrEqual(-1);
      expect(geom.btnRight).toBeLessThanOrEqual(geom.vw + 1);
    }
  });
});
