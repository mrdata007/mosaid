// UI Pass 2 PR 1 (F013, UI-05, UI-08, UI-25, UI-26): Form toolbar breadcrumb overlap, FAB desktop end-lane & toast
// clearance, sidebar last-item fade cue, and dark-mode contrast on Mes clients + TermsGate logo.
import { repCustomers, termsPending, textChatStatus, voiceChatStatus } from '@erp/contract';
import { expect, test } from './settled';
import { failure, fixture } from '../src/api/transport';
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
  'payroll.prepare',
  'payroll.declare',
  'payroll.pay',
  'payroll.check',
  'payroll.post',
  'employees.view',
  'wages.view',
  'sites.view',
  'sites.view_all',
  'inbox.view',
  'calc.use',
  'production.view',
  'production.manage',
  'tenders.view',
  'drive.view',
  'projects.view',
  'hr.view',
  'sales.own',
];

function pass2Ops() {
  const override = new Set<unknown>([voiceChatStatus, textChatStatus, repCustomers]);
  return [
    fixture(repCustomers, [
      {
        id: '00000000-0000-4000-8000-000000009001',
        name: 'Atelier Atlas',
        photoPath: 'placeholder:odoo-import',
        city: 'Casablanca',
        phone: '0522 00 00 00',
        zoneId: null,
        zoneName: null,
        visitNote: null,
        salespersonUserId: '00000000-0000-4000-8000-000000000001',
        colour: 'green',
        openBalanceCentimes: 45000,
      },
    ]),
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

test.describe('UI pass 2 PR 1: form breadcrumb, FAB lane, sidebar fade, dark Mes clients & TermsGate', () => {
  test('1280x631 FR & AR: Save button never overlaps breadcrumb on Fabrication /new, FAB stays clear of dashboard amounts, and last sidebar item is not faded', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    await mockApi(page, { ops: pass2Ops(), routes: signedIn });

    // F013: Fabrication /new in FR & AR — Enregistrer must sit below the parent breadcrumb link
    for (const [lang, saveLabel] of [
      ['fr', 'Enregistrer'],
      ['ar', 'حفظ'],
    ] as const) {
      await page.goto(`/a/fabrication/ordres/new?lang=${lang}`);
      const saveBtn = page.getByRole('button', { name: saveLabel, exact: true });
      await expect(saveBtn).toBeVisible();
      const geom = await page.evaluate((lbl) => {
        const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === lbl);
        const parent = document.querySelector('.o-form-crumbs__parent');
        if (!btn || !parent) return null;
        const br = btn.getBoundingClientRect();
        const pr = parent.getBoundingClientRect();
        return { btnTop: br.top, parentBottom: pr.bottom };
      }, saveLabel);
      expect(geom).not.toBeNull();
      expect(geom!.btnTop).toBeGreaterThanOrEqual(geom!.parentBottom - 1);
    }

    // UI-05: FAB desktop inline-end lane keeps Comptabilité dashboard cards clear in FR and AR
    for (const lang of ['fr', 'ar'] as const) {
      await page.goto(`/a/comptabilite/tableau-de-bord?lang=${lang}`);
      await expect(page.locator('.mo-asst-fab')).toBeVisible();
      const overlap = await page.evaluate(() => {
        const fab = document.querySelector('.mo-asst-fab')!.getBoundingClientRect();
        const children = Array.from(document.querySelectorAll('.o-content > *'));
        let maxIx = 0;
        for (const el of children) {
          const r = el.getBoundingClientRect();
          const ix = Math.max(0, Math.min(fab.right, r.right) - Math.max(fab.left, r.left));
          if (ix > maxIx) maxIx = ix;
        }
        return Math.round(maxIx);
      });
      expect(overlap).toBe(0);
    }
  });

  test('1280x631 FR: sidebar last item is not faded behind scroll cue and Paie tabs stay on a single row', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    await mockApi(page, { ops: pass2Ops(), routes: signedIn });

    // UI-08: Navigating to Calculateur (last sidebar app) scrolls it clear without data-scroll-more fading it
    await page.goto('/a/calculateur/calculs?lang=fr');
    await expect(page.locator('.design-destinations a[aria-current="page"]')).toBeVisible();
    await expect(page.locator('.design-destinations-wrap')).not.toHaveAttribute('data-scroll-more');
    const sidebarState = await page.evaluate(() => {
      const nav = document.querySelector('.design-destinations')!;
      const active = nav.querySelector('a[aria-current="page"]')!;
      const nr = nav.getBoundingClientRect();
      const ar = active.getBoundingClientRect();
      return {
        visibleInside: ar.top >= nr.top - 1 && ar.bottom <= nr.bottom + 2,
      };
    });
    expect(sidebarState.visibleInside).toBe(true);

    // UI-03b: Paie tabs stay on a single row at 1280x631 (FR)
    await page.goto('/a/paie/mois?lang=fr');
    await expect(page.locator('.design-path .o-navbar__sections .o-navbar__item').first()).toBeVisible();
    const paieTabRows = await page.evaluate(() => {
      const tops = new Set(
        Array.from(document.querySelectorAll('.design-path .o-navbar__sections .o-navbar__item'))
          .filter((el) => el.getBoundingClientRect().height > 0)
          .map((el) => Math.round(el.getBoundingClientRect().top)),
      );
      return tops.size;
    });
    expect(paieTabRows).toBe(1);
  });

  test('1280x631 Dark mode: /a/ventes/mes-clients cards use dark surface with WCAG AA contrast and TermsGate swaps to dark logo', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    await mockApi(page, { ops: pass2Ops(), routes: signedIn });

    await page.goto('/a/ventes/mes-clients?lang=fr');
    await page.locator('button[aria-label="Mode sombre"]').click();
    await expect(page.locator('.o-rep-card').first()).toBeVisible();
    const cardStyle = await page.evaluate(() => {
      const card = document.querySelector('.o-rep-card')!;
      const name = card.querySelector('.o-rep-card__name')!;
      return {
        bg: getComputedStyle(card).backgroundColor,
        fg: getComputedStyle(name).color,
      };
    });
    expect(relativeLuminance(cardStyle.bg)).toBeLessThan(0.15);
    expect(contrast(cardStyle.fg, cardStyle.bg)).toBeGreaterThanOrEqual(4.5);

    // UI-26: TermsGate error page uses MosaidLogo so the dark variant is visible in dark mode
    const errOps = [
      failure(termsPending, 503, 'internal'),
      ...defaultOps({ permissions: ALL_OWNER_PERMS }).filter((e) => e.op !== termsPending),
    ];
    await mockApi(page, { ops: errOps, routes: signedIn });
    await page.goto('/a/accueil/accueil?lang=fr');
    await expect(page.locator('.mo-terms__logo.mo-logo--dark')).toBeVisible();
    await expect(page.locator('.mo-terms__logo.mo-logo--light')).toBeHidden();
  });
});
