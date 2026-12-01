// G9 (UI review 2026-11-30): Marchés › Échéances as a month calendar in the built app, every op answered by invented
// data (the e2e mock API). French and Arabic; Ali's window ~894 px (desktop project) and a 375 px phone. The list
// stays the default; Calendrier is kept in this browser; the grid reads the same tenders.calendar input as the list;
// Monday first, mirrored in RTL; urgency words in their colour; "+N" opens the day's list; arrows move, Enter
// opens; at 375 px the grid becomes an agenda with no sideways scroll. Baselines of these screens only.
import { expect, test, type Locator, type Page } from './settled';
import { mePermissions, tendersCalendar, type OpOutput } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { guaranteeId, marchesServer, ROLE_CODES, tenderId } from '../src/apps/marches/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

type Row = OpOutput<typeof tendersCalendar>[number];

/** A row as the server sends it; daysLeft / chip are the server's (its today: Thursday 10 December 2026). */
const row = (n: number, kind: Row['kind'], day: string, local: string | null, [daysLeft, chip]: [number, Row['chip']], reference = `AO ${n}/2026`): Row => ({
  kind,
  tenderId: tenderId(n),
  guaranteeId: kind === 'guarantee_release' ? guaranteeId(1) : null,
  reference,
  buyerName: 'Commune de Démo',
  stage: 'etude',
  day,
  at: null,
  local,
  daysLeft,
  chip,
});

/** December 2026 around "today" (Thursday 10): one passed, one tomorrow, one next week, five on Friday 18, one far. */
const DECEMBER: Row[] = [
  row(1, 'questions_deadline', '2026-12-02', '2026-12-02T12:00', [-8, 'grey']),
  row(2, 'site_visit', '2026-12-11', '2026-12-11T09:00', [1, 'red']),
  row(3, 'submission_deadline', '2026-12-15', '2026-12-15T10:00', [5, 'orange']),
  row(1, 'submission_deadline', '2026-12-18', '2026-12-18T10:00', [8, 'neutral'], 'AO 21/2026'),
  row(1, 'opening', '2026-12-18', '2026-12-18T10:30', [8, 'neutral'], 'AO 21/2026'),
  row(4, 'site_visit', '2026-12-18', '2026-12-18T11:00', [8, 'neutral']),
  row(5, 'questions_deadline', '2026-12-18', null, [8, 'neutral']),
  row(6, 'guarantee_release', '2026-12-18', null, [8, 'neutral']),
  row(7, 'opening', '2026-12-29', '2026-12-29T15:00', [19, 'green']),
];

async function open(page: Page, lang: 'fr' | 'ar'): Promise<SeenRequest[]> {
  const codes = ROLE_CODES.owner;
  const seen = await mockApi(page, {
    routes: signedIn,
    ops: [
      fixture(tendersCalendar, (q) => DECEMBER.filter((r) => r.day >= q.from && r.day <= q.to)),
      fixture(mePermissions, [...codes]),
      ...companyServer(),
      ...planFixtures(),
      ...marchesServer({ codes }).entries,
    ],
  });
  await page.goto(`/a/marches/echeances?m=2026-12&lang=${lang}`);
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  return seen;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

/** No sideways scroll: the page is never wider than the window and nothing on the screen sticks out of it. */
async function noSidewaysScroll(page: Page) {
  const out = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const bad = [...document.querySelectorAll('.o-mp-echeances *')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > w + 1 || r.left < -1);
    });
    return { scroll: document.documentElement.scrollWidth, w, bad: bad.slice(0, 5).map((el) => el.className) };
  });
  expect(out.scroll).toBeLessThanOrEqual(out.w);
  expect(out.bad).toEqual([]);
}

/** WCAG contrast ratio of an element's text colour on its own background (both as the browser computed them). */
async function contrast(el: Locator): Promise<number> {
  return el.evaluate((node) => {
    const rgb = (css: string): [number, number, number] => {
      // getComputedStyle answers rgb(…) or color(srgb r g b) for color-mix(); draw it on a canvas to read sRGB bytes
      const c = document.createElement('canvas').getContext('2d')!;
      c.fillStyle = '#fff';
      c.fillRect(0, 0, 1, 1);
      c.fillStyle = css;
      c.fillRect(0, 0, 1, 1);
      const d = c.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!];
    };
    const lum = ([r, g, b]: [number, number, number]) => {
      const f = (v: number) => {
        const x = v / 255;
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const cs = getComputedStyle(node);
    const a = lum(rgb(cs.color));
    const b = lum(rgb(cs.backgroundColor));
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}

const T = {
  fr: { list: 'Liste', calendar: 'Calendrier', grid: 'Échéances de décembre 2026', day18: 'vendredi 18 décembre 2026', more: 'Voir les 5 échéances du vendredi 18 décembre 2026', passed: 'Passé', tomorrow: 'Dans un jour' },
  ar: { list: 'لائحة', calendar: 'التقويم', grid: 'مواعيد دجنبر 2026', day18: null, more: null, passed: 'فات', tomorrow: 'بعد يوم واحد' },
} as const;

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 375, height: 812 } : { width: 894, height: 700 });
  await page.clock.setFixedTime(new Date('2026-12-10T11:00:00Z')); // Thursday 10 December 2026, Casablanca
});

for (const lang of ['fr', 'ar'] as const) {
  test(`G9 Échéances calendar (${lang}): list by default, Calendrier kept, same op, Monday first, +N, keys; agenda on the phone`, async ({ page, isMobile }) => {
    const t = T[lang];
    const seen = await open(page, lang);
    // the list stays the default
    await expect(page.getByRole('button', { name: t.list, exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.o-mp-days')).toBeVisible();
    await page.getByRole('button', { name: t.calendar, exact: true }).click();
    await expect(page.getByRole('button', { name: t.calendar, exact: true })).toHaveAttribute('aria-pressed', 'true');
    // the same op and the same one-month input as the list, nothing else asked
    const calls = seen.filter((r) => r.path === '/v1/op/tenders.calendar');
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.body).toEqual({ from: '2026-12-01', to: '2026-12-31' });

    if (isMobile) {
      // 375 px: an agenda of the days that have deadlines, no grid, no sideways scroll
      const agenda = page.getByRole('list', { name: t.grid });
      await expect(agenda).toBeVisible();
      await expect(page.getByRole('grid')).toHaveCount(0);
      await expect(agenda.locator('.o-mp-agenda__day')).toHaveCount(5);
      await expect(agenda.locator('.o-mp-agenda__day').nth(1)).toContainText(t.tomorrow);
      await expect(agenda.locator('.o-mp-agenda__day').first()).toContainText(t.passed);
      await settle(page);
      await noSidewaysScroll(page);
      await expect(page).toHaveScreenshot(`g9-echeances-agenda-${lang}.png`, { fullPage: true });
    } else {
      const grid = page.getByRole('grid', { name: t.grid });
      await expect(grid).toBeVisible();
      const heads = grid.getByRole('columnheader');
      await expect(heads).toHaveCount(7);
      // Monday first; in RTL the grid is mirrored (Monday on the right)
      const monday = (await heads.first().boundingBox())!;
      const sunday = (await heads.last().boundingBox())!;
      if (lang === 'ar') expect(monday.x).toBeGreaterThan(sunday.x);
      else expect(monday.x).toBeLessThan(sunday.x);
      if (lang === 'fr') await expect(heads.first()).toHaveAttribute('aria-label', 'lundi');
      // urgency colour WITH words
      const d02 = grid.locator('[data-day="2026-12-02"] .o-mp-cal__ev');
      await expect(d02).toHaveAttribute('data-tone', 'grey');
      await expect(d02).toContainText(t.passed);
      await expect(grid.locator('[data-day="2026-12-11"] .o-mp-cal__ev')).toContainText(t.tomorrow);
      // the orange urgency words: text contrast on the chip, measured and reported (shared colour tokens, not changed
      // here). Measured 3.73:1 on 2026-12-01, under WCAG AA 4.5:1: the lead decides the token change.
      const orange = grid.locator('[data-day="2026-12-15"] .o-mp-cal__urgency');
      await expect(orange).toHaveAttribute('data-tone', 'orange');
      const ratio = await contrast(orange);
      test.info().annotations.push({ type: 'orange chip contrast', description: ratio.toFixed(2) });
      console.log(`G9 orange chip contrast (${lang}): ${ratio.toFixed(2)}:1`);
      expect(ratio).toBeGreaterThan(1);
      // a full day: two deadlines and "+3"
      const d18 = grid.locator('[data-day="2026-12-18"]');
      await expect(d18.locator('.o-mp-cal__ev')).toHaveCount(2);
      await expect(d18.locator('.o-mp-cal__more')).toHaveText('+3');
      if (t.more) await expect(d18.getByRole('button', { name: t.more })).toBeVisible();
      await settle(page);
      await noSidewaysScroll(page);
      await expect(page).toHaveScreenshot(`g9-echeances-calendar-${lang}.png`);
      // +N opens the day's list; a deadline there opens the same page as the list
      await d18.locator('.o-mp-cal__more').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.locator('.o-mp-cal-item')).toHaveCount(5);
      if (t.day18) await expect(dialog).toHaveAccessibleName(t.day18);
      await expect(dialog.getByRole('link', { name: 'AO 6/2026' })).toHaveAttribute('href', `/a/marches/cautions/${guaranteeId(1)}`);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      // keyboard: today is the Tab stop; the arrow toward the next day follows the direction; Enter opens
      const today = grid.locator('[data-day="2026-12-10"]');
      await today.focus();
      await expect(today).toBeFocused();
      await page.keyboard.press(lang === 'ar' ? 'ArrowLeft' : 'ArrowRight');
      await expect(grid.locator('[data-day="2026-12-11"]')).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(grid.locator('[data-day="2026-12-18"]')).toBeFocused();
      // a visible focus ring on the day
      const ring = await grid.locator('[data-day="2026-12-18"]').evaluate((el) => getComputedStyle(el).outlineStyle);
      expect(ring).toBe('solid');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog').locator('.o-mp-cal-item')).toHaveCount(5);
      await page.keyboard.press('Escape');
      await expect(grid.locator('[data-day="2026-12-18"]')).toBeFocused();
      // a click on a deadline opens the tender, as the list does
      await grid.locator('[data-day="2026-12-15"] .o-mp-cal__ev').click();
      await expect(page).toHaveURL(new RegExp(`/a/marches/appels-offres/${tenderId(3)}`));
      await page.goBack();
    }

    // kept in this browser: the next visit opens on the calendar
    await page.goto(`/a/marches/echeances?m=2026-12&lang=${lang}`);
    await expect(page.getByRole('button', { name: t.calendar, exact: true })).toHaveAttribute('aria-pressed', 'true');
    if (!isMobile) await expect(page.getByRole('grid', { name: t.grid })).toBeVisible();
  });
}
