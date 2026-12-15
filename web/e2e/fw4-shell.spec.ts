// FW4 (UI audit 2026-12-01: MOS-UI-003, 007, 008, 016 and the chip contrast and kanban tooltip findings) in the built
// app at 1280 and 375 px, French and Arabic (RTL). No axe dependency in the repo: the checks are explicit (names,
// aria, boxes, the contrast ratio computed from the real computed colours). Invented data only.
import { checksCount, mePermissions, noticesMine } from '@erp/contract';
import { expect, test, type Page } from '@playwright/test';
import { fixture } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { marchesServer, ROLE_CODES } from '../src/apps/marches/fixtures';
import { recoServer } from '../src/apps/marches/reco-fixtures';
import { mockApi, signedIn } from './mock-api';

const LANGS = [
  { lang: 'fr', q: '' },
  { lang: 'ar', q: 'lang=ar' },
] as const;
const url = (path: string, q: string) => (q ? `${path}${path.includes('?') ? '&' : '?'}${q}` : path);
// as axe compares them: case, spaces and punctuation (an ellipsis) do not count, whole words do ("Menu" is not in "Menus")
const norm = (s: string) => s.replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();

async function marches(page: Page) {
  const codes = ROLE_CODES.owner;
  const mp = marchesServer({ codes });
  const notice = fixture(noticesMine, [{
    id: '00000000-0000-4000-8000-000000000098', kind: 'new_browser',
    subjectUserId: '00000000-0000-4000-8000-000000000099', subjectName: 'Samir Démo',
    lockMinutes: null, createdAt: '2026-11-18T09:00:00Z', read: false,
  }]);
  await mockApi(page, {
    routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
    ops: [notice, fixture(checksCount, { waiting: 501 }), fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...mp.entries, ...recoServer({ codes }).entries, ...chatterServer().entries],
  });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-18T09:00:00Z'));
});

for (const { lang, q } of LANGS) {
  test.describe(`FW4 shell (${lang})`, () => {
    test('MOS-UI-007: every Marchés menu entry is inside the window (Analyse is no longer past the edge)', async ({ page, isMobile }) => {
      test.skip(isMobile, 'the phone has one Menu button');
      await marches(page);
      // 1280 (the audit's width) and 1100 (a laptop with the rail open, where the nine entries need more than the row)
      for (const width of [1100, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(url('/a/marches/appels-offres', q));
        await settle(page);
        // the entries drawn in the row (owner 2026-12-15: one row, the rest in « Plus », which is not an entry)
        const items = page.locator('.design-path .o-navbar__sections > li[data-section]:not([hidden])');
        await expect(items.first()).toBeVisible();
        await expect(page.locator('.design-path .o-navbar__sections')).not.toHaveAttribute('data-fitting');
        // every entry is there: in the row, or in « Plus » when the row is full
        const all = page.locator('.design-path .o-navbar__sections > li[data-section]');
        expect(await all.count()).toBeGreaterThan(6);
        if (await all.count() > await items.count()) await expect(page.locator('.design-path .o-navbar__more:not([data-idle]) button')).toBeVisible();
        // the words themselves (a box can be narrower than its text), as a person sees them
        const boxes = await items.evaluateAll((els) => els.map((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const r = range.getBoundingClientRect();
          return { name: el.textContent ?? '', left: r.left, right: r.right };
        }));
        for (const b of boxes) {
          expect(b.left, `${width}: ${b.name}`).toBeGreaterThanOrEqual(0);
          expect(b.right, `${width}: ${b.name}`).toBeLessThanOrEqual(width);
        }
        // the last entry in the row can be reached with the mouse
        await items.last().locator('a, button').first().click({ trial: true });
        if (width === 1280) await expect(page).toHaveScreenshot(`marches-menu-${lang}.png`);
      }
    });

    test('MOS-UI-008: the accessible name of the header controls holds their visible text (label in name)', async ({ page }) => {
      await marches(page);
      await page.goto(url('/a/marches/appels-offres', q));
      await settle(page);
      await expect(page.locator('.design-header .o-systray-counter').first()).toBeVisible();
      const rows = await page.evaluate(() => {
        // the text a person sees in the control (aria-hidden and display:none parts left out, as axe reads it)
        const visible = (el: Element): string => {
          let out = '';
          for (const n of Array.from(el.childNodes)) {
            if (n.nodeType === Node.TEXT_NODE) out += n.textContent;
            else if (n instanceof HTMLElement) {
              if (n.getAttribute('aria-hidden') === 'true' || getComputedStyle(n).display === 'none') continue;
              out += ' ' + visible(n) + ' ';
            }
          }
          return out;
        };
        return Array.from(document.querySelectorAll<HTMLElement>(':is(.design-header, .design-path, .design-rail) :is(button, a, [role="button"], [role="link"])[aria-label]'))
          .filter((el) => el.getClientRects().length > 0)
          .map((el) => ({ label: el.getAttribute('aria-label') ?? '', text: visible(el), cls: String(el.className) }));
      });
      expect(rows.length).toBeGreaterThan(3);
      for (const r of rows) if (norm(r.text)) expect(` ${norm(r.label)} `, `${r.cls}: "${r.label}" vs "${r.text}"`).toContain(` ${norm(r.text)} `);
      // the controls of the audit are among them
      const classes = rows.map((r) => r.cls).join(' ');
      expect(classes).toContain('o-navbar__user');
      expect(classes).toContain('design-home');
    });

    test('MOS-UI-016: one H1 per view, the view title', async ({ page }) => {
      await marches(page);
      for (const path of ['/a/marches/appels-offres', '/a/marches/appels-offres?view=list', '/a/marches/cautions', '/a/marches/echeances']) {
        await page.goto(url(path, q));
        await settle(page);
        const h1 = page.getByRole('heading', { level: 1 });
        await expect(h1, path).toHaveCount(1);
        await expect(h1, path).toBeVisible();
      }
    });

    test('MOS-UI-016: lists and dashboards of the default demo have exactly one H1', async ({ page }) => {
      await mockApi(page);
      for (const path of ['/a/ventes/devis', '/a/ventes/factures', '/a/contacts/contacts?view=list', '/a/accueil/accueil']) {
        await page.goto(url(path, q));
        await settle(page);
        await expect(page.getByRole('heading', { level: 1 }), path).toHaveCount(1);
      }
    });

    test('MOS-UI-003: the contact form ties each error to its field, moves the cursor to the first one, ICE takes 15 digits', async ({ page }) => {
      await mockApi(page);
      await page.goto(url('/a/contacts/contacts/new', q));
      await settle(page);
      const ice = page.locator('.o-field[data-field="ice"] input');
      await expect(ice).toHaveAttribute('inputmode', 'numeric');
      await expect(ice).toHaveAttribute('maxlength', '15');
      await ice.fill('12345678901234567');
      await expect(ice).toHaveValue('123456789012345');
      await ice.fill('12345678901');
      await page.locator('.o-field[data-field="phone"] input').fill('12');
      await page.locator('.o-form-view button.o-btn--primary, .o-form-view button.o-btn--secondary').filter({ hasText: lang === 'ar' ? 'حفظ' : 'Enregistrer' }).first().click();
      // both refused fields: marked invalid, their message linked and drawn as an error
      for (const field of ['ice', 'phone']) {
        const input = page.locator(`.o-field[data-field="${field}"] input`);
        await expect(input).toHaveAttribute('aria-invalid', 'true');
        const described = await input.evaluate((el) => (el.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.className ?? ''));
        expect(described.some((c) => c.includes('o-field__error')), field).toBe(true);
      }
      // the name (first in the page) is empty: the cursor is on it
      const focused = await page.evaluate(() => ({ invalid: document.activeElement?.getAttribute('aria-invalid'), described: document.activeElement?.getAttribute('aria-describedby') }));
      expect(focused.invalid).toBe('true');
      expect(focused.described).not.toBeNull();
      await expect(page).toHaveScreenshot(`contact-errors-${lang}.png`);
    });

    test('contrast: every chip variant has text at 4.5:1 or better on its fill, light and dark', async ({ page }) => {
      await marches(page);
      await page.goto(url('/a/marches/appels-offres', q));
      await settle(page);
      const ratios = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        const rgb = (css: string, under: [number, number, number]) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = `rgb(${under.join(',')})`;
          ctx.fillRect(0, 0, 1, 1);
          ctx.fillStyle = css;
          ctx.fillRect(0, 0, 1, 1);
          const d = ctx.getImageData(0, 0, 1, 1).data;
          return [d[0]!, d[1]!, d[2]!] as [number, number, number];
        };
        const lum = ([r, g, b]: [number, number, number]) => {
          const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const ratio = (a: [number, number, number], b: [number, number, number]) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
        const out: { theme: string; chip: string; ratio: number }[] = [];
        for (const theme of ['light', 'dark']) {
          document.documentElement.setAttribute('data-theme', theme);
          const under = rgb(getComputedStyle(document.body).backgroundColor, [255, 255, 255]);
          for (const tone of ['green', 'orange', 'red', 'grey', '']) {
            for (const scope of ['', 'tender-card']) {
              const holder = document.createElement('div');
              holder.className = scope;
              const chip = document.createElement('span');
              chip.className = 'o-mp-chip';
              if (tone) chip.setAttribute('data-tone', tone);
              chip.textContent = 'J-3';
              holder.append(chip);
              document.body.append(holder);
              const cs = getComputedStyle(chip);
              const bg = rgb(cs.backgroundColor, under);
              out.push({ theme, chip: `o-mp-chip ${tone || 'default'} ${scope || 'plain'}`, ratio: ratio(rgb(cs.color, bg), bg) });
              holder.remove();
            }
          }
          // the status pills of the lists
          for (const tone of ['success', 'info', 'primary', 'danger', 'warning', '']) {
            const badge = document.createElement('span');
            badge.className = 'o-badge';
            if (tone) badge.setAttribute('data-tone', tone);
            badge.textContent = 'Statut';
            document.body.append(badge);
            const cs = getComputedStyle(badge);
            const bg = rgb(cs.backgroundColor, under);
            out.push({ theme, chip: `o-badge ${tone || 'default'}`, ratio: ratio(rgb(cs.color, bg), bg) });
            badge.remove();
          }
        }
        document.documentElement.removeAttribute('data-theme');
        return out;
      });
      expect(ratios.length).toBe(32);
      for (const r of ratios) expect(r.ratio, `${r.theme} ${r.chip}`).toBeGreaterThanOrEqual(4.5);
    });

    test('kanban: a card title keeps its full text as a tooltip', async ({ page }) => {
      await mockApi(page);
      await page.goto(url('/a/contacts/contacts?view=kanban', q));
      await settle(page);
      const titles = page.locator('.o-kanban__title');
      await expect(titles.first()).toBeVisible();
      const rows = await titles.evaluateAll((els) => els.map((el) => ({ text: el.textContent ?? '', title: el.getAttribute('title') })));
      expect(rows.length).toBeGreaterThan(3);
      for (const r of rows) expect(r.title, r.text).toBe(r.text);
    });
  });
}
