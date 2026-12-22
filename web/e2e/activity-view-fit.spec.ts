// Planned activities can be read (2026-12-22): Ventes > Devis > Activité drew its table in columns a few pixels wide on a phone
// (a title stacked one letter per line, the dates off the screen) and the clock menu named nothing. Measured in the built app,
// French and Arabic, from a phone to a desk: every name, type and date is on the screen, whole. Geometry only: no baseline here.
// With ACTIVITY_SHOTS=<folder> each screen is also saved there, to look at.
import { activitiesMine, activitiesMySummary, activityTypesList } from '@erp/contract';
import { expect, test, type Page } from './settled';
import { fixture } from '../src/api/transport';
import { DEMO_ACTIVITY_TYPES } from '../src/apps/chatter-fixtures';
import { defaultOps, mockApi } from './mock-api';

// phones, the edge of the phone layout (767 / 768), tablets, a laptop
const WIDTHS = [360, 390, 767, 768, 1024, 1280] as const;
const LANGS = ['fr', 'ar'] as const;
const SHOTS = process.env.ACTIVITY_SHOTS;

const url = (path: string, lang: string) => (lang === 'ar' ? `${path}${path.includes('?') ? '&' : '?'}lang=ar` : path);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LONG = 'Groupe Immobilier et Touristique Atlantique Méditerranée Holding SA';
const LONG_AR = 'مقاولة الأطلس الكبير للبناء والأشغال العمومية وتجهيز المباني بالدار البيضاء';

const act = (n: number, recordType: 'quote' | 'opportunity', record: number, recordLabel: string | null, typeKey: string, dueDate: string, dueState: 'overdue' | 'today' | 'planned') => {
  const type = DEMO_ACTIVITY_TYPES.find((x) => x.key === typeKey)!;
  return {
    id: uuid(7000 + n), recordType, recordId: uuid(7100 + record), recordLabel, activityTypeId: type.id, typeKey, typeName: type.name, typeIcon: null,
    summary: 'Relancer', dueDate, dueState,
  };
};
// a sent quote with two activities, two drafts (their customer), one record the person may not name, one opportunity
const ROWS = [
  act(1, 'quote', 1, 'DV-2026-0086', 'call', '2026-10-18', 'overdue'),
  act(2, 'quote', 1, 'DV-2026-0086', 'upload', '2026-10-26', 'planned'),
  act(3, 'quote', 2, LONG, 'email', '2026-10-20', 'today'),
  act(4, 'quote', 3, LONG_AR, 'meeting', '2026-10-28', 'planned'),
  act(5, 'quote', 4, null, 'todo', '2026-10-30', 'planned'),
  act(6, 'opportunity', 5, 'Portail coulissant', 'call', '2026-10-21', 'planned'),
];

async function open(page: Page, path: string, lang: string, types = DEMO_ACTIVITY_TYPES) {
  await page.clock.setFixedTime(new Date('2026-10-20T10:00:00Z'));
  const own = [
    fixture(activitiesMine, { rows: ROWS, total: ROWS.length, groups: [], totals: null }),
    fixture(activitiesMySummary, [
      { recordType: 'opportunity', overdue: 0, today: 0, planned: 1 },
      { recordType: 'quote', overdue: 1, today: 1, planned: 3 },
    ]),
    fixture(activityTypesList, types),
  ];
  // in place of the demo answers, not before them: two answers to one op are a queue, and a slow page asks twice
  await mockApi(page, { ops: [...own, ...defaultOps().filter((e) => !own.some((o) => o.op.name === e.op.name))] });
  await page.goto(url(path, lang));
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

async function shot(page: Page, name: string, w: number, lang: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${w}-${lang}.png` });
}

/** Words (dates and numbers too) of `sel` drawn on more than one line: a word cut in its middle. */
async function splitWords(page: Page, sel: string): Promise<string[]> {
  return page.evaluate((s) => {
    const out: string[] = [];
    for (const root of Array.from(document.querySelectorAll(s))) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        for (const m of (n.textContent ?? '').matchAll(/[^ \t\n]+/g)) {
          const r = document.createRange();
          r.setStart(n, m.index!);
          r.setEnd(n, m.index! + m[0].length);
          const tops = new Set(Array.from(r.getClientRects()).filter((b) => b.width > 0).map((b) => Math.round(b.bottom / 4)));
          if (tops.size > 1) out.push(m[0]);
        }
      }
    }
    return out;
  }, sel);
}

/** Elements of `sel` that stick out of their own cell (drawn over the next one): the text of each. */
async function overCell(page: Page, sel: string): Promise<string[]> {
  return page.locator(sel).evaluateAll((els) =>
    els
      .filter((e) => {
        const [r, cell] = [e.getBoundingClientRect(), e.closest('td, th')!.getBoundingClientRect()];
        return r.left < cell.left - 0.5 || r.right > cell.right + 0.5;
      })
      .map((e) => e.textContent ?? ''),
  );
}

/** Elements of `sel` that are not on the screen in full, sideways: the text of each. */
async function offScreen(page: Page, sel: string): Promise<string[]> {
  return page.locator(sel).evaluateAll((els) =>
    els
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width === 0 || r.left < -0.5 || r.right > window.innerWidth + 0.5;
      })
      .map((e) => e.textContent ?? ''),
  );
}

/** The lowest WCAG contrast of the elements' text on what is painted behind them (4.5 is the least that can be read). */
async function lowestContrast(page: Page, sel: string): Promise<number> {
  return page.locator(sel).evaluateAll((els) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const paint = (css: string[]) => {
      ctx.clearRect(0, 0, 1, 1);
      for (const c of css) {
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 1, 1);
      }
      const d = ctx.getImageData(0, 0, 1, 1).data;
      const f = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(d[0]!) + 0.7152 * f(d[1]!) + 0.0722 * f(d[2]!);
    };
    return Math.min(
      ...els.map((e) => {
        const behind: string[] = [];
        for (let p: Element | null = e; p; p = p.parentElement) behind.unshift(getComputedStyle(p).backgroundColor);
        const [a, b] = [paint([...behind, getComputedStyle(e).color]), paint(behind)];
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      }),
    );
  });
}

for (const w of WIDTHS) {
  for (const lang of LANGS) {
    test.describe(`activities ${w} px ${lang}`, () => {
      const phone = w < 768;
      test.use({ viewport: { width: w, height: phone ? 844 : 760 }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone });
      test.beforeEach(({}, info) => {
        test.skip(info.project.name !== 'desktop', 'the widths are set here: one project is enough');
      });

      test('the activity view: names, types and dates are whole and on the screen, and can be read', async ({ page }) => {
        await open(page, '/a/ventes/devis?view=activity', lang);
        const record = page.locator('.o-activity__record');
        await expect(record).toHaveCount(4);
        await settle(page);
        await shot(page, 'activity-view', w, lang);

        await expect(page.locator('.o-activity__chip')).toHaveCount(5);
        expect(await offScreen(page, '.o-activity__record button, .o-activity__chip')).toEqual([]);
        expect(await overCell(page, '.o-activity__record button, .o-activity__chip')).toEqual([]);
        // on a phone the header row is only there for screen readers (each line says its type instead)
        expect(await splitWords(page, phone ? '.o-activity tbody' : '.o-activity')).toEqual([]);
        // nothing hides sideways: neither the page, nor the content, nor the table's own box
        const hidden = await page.evaluate(() => [document.documentElement, ...Array.from(document.querySelectorAll('.o-activity-content, .o-activity-content > *'))].filter((e) => e.scrollWidth > e.clientWidth + 1).length);
        expect(hidden).toBe(0);
        // the name in full; a record the person may not name says what it is
        await expect(record.nth(0)).toHaveText('DV-2026-0086');
        await expect(record.nth(1)).toHaveText(LONG);
        await expect(record.nth(3)).toHaveText(lang === 'ar' ? 'عرض أثمان' : 'Devis');

        if (phone) {
          // one block per record: the name first (a finger's 44 px), then each activity on its own line, type and date
          for (const box of await record.locator('button').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);
          const first = page.locator('.o-activity__row').first();
          await expect(first.locator('.o-activity__cell:visible')).toHaveCount(2);
          const caption = await first.locator('.o-activity__cell:visible').first().evaluate((e) => getComputedStyle(e, '::before').content);
          expect(caption).toBe(lang === 'ar' ? '"اتصال هاتفي"' : '"Appeler"');
        }

        // the due words are colours on the page: late, today and planned are all readable, light and dark
        for (const theme of ['light', 'dark']) {
          await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), theme);
          expect(await lowestContrast(page, '.o-activity__chip'), theme).toBeGreaterThanOrEqual(4.5);
          if (theme === 'dark') await shot(page, 'activity-view-dark', w, lang);
        }
      });

      test('the clock lists each record by its name', async ({ page }) => {
        test.skip(w !== 390 && w !== 1280, 'one phone, one desk');
        await open(page, '/a/ventes/devis', lang);
        const activities = lang === 'ar' ? 'الأنشطة' : 'Activités';
        if (phone) {
          await page.getByRole('button', { name: lang === 'ar' ? /^قائمة المستخدم/ : /^Menu utilisateur/ }).click();
          await page.locator('.design-header .o-dropdown__menu').getByRole('menuitem', { name: activities }).click();
        } else await page.locator('.design-header').getByRole('button', { name: activities }).click();
        const names = page.locator('.o-activity-menu__record');
        await expect(names).toHaveText(['Portail coulissant', 'DV-2026-0086', LONG, LONG_AR, lang === 'ar' ? 'عرض أثمان' : 'Devis']);
        await settle(page);
        await shot(page, 'activity-menu', w, lang);
        expect(await offScreen(page, '.o-activity-menu__record')).toEqual([]);
        // one line per name: a long one is cut at its own end, its first word is always there (French in Arabic, and the reverse)
        const lost = await names.evaluateAll((els) =>
          els
            .filter((e) => {
              const text = document.createTreeWalker(e, NodeFilter.SHOW_TEXT).nextNode()!;
              const word = document.createRange();
              word.setStart(text, 0);
              word.setEnd(text, text.textContent!.split(' ')[0]!.length);
              const [r, box] = [word.getBoundingClientRect(), e.getBoundingClientRect()];
              return r.left < box.left - 0.5 || r.right > box.right + 0.5;
            })
            .map((e) => e.textContent),
        );
        expect(lost).toEqual([]);
      });
    });
  }
}

test.describe('a company with more activity types than the table can hold', () => {
  test.use({ viewport: { width: 1280, height: 760 } });
  test('the table scrolls inside its own box, the record\'s name stays in view, no column runs over the next', async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'one project is enough');
    const own = ['Recouvrement', 'Déplacement sur chantier', 'Commande fournisseur', 'Contrôle qualité'].map((name, i) => ({ ...DEMO_ACTIVITY_TYPES[0]!, id: uuid(3200 + i), key: `own_${i}`, name, sort: 100 + i }));
    await open(page, '/a/ventes/devis?view=activity', 'fr', [...DEMO_ACTIVITY_TYPES, ...own]);
    await expect(page.locator('.o-activity__record')).toHaveCount(4);
    await settle(page);
    const box = page.locator('.o-activity-content .mo-tfit');
    expect(await box.evaluate((e) => e.scrollWidth > e.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await splitWords(page, '.o-activity')).toEqual([]);
    expect(await overCell(page, '.o-activity__record button, .o-activity__chip')).toEqual([]);
    // the name column shows its edge only while something is hidden under it
    const edge = () => page.locator('.o-activity__record').first().evaluate((e) => getComputedStyle(e, '::after').content);
    expect(await edge()).toBe('none');
    await box.evaluate((e) => e.scrollTo({ left: e.scrollWidth }));
    await expect(page.locator('.o-activity__type').last()).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.o-activity__record').first()).toBeInViewport({ ratio: 1 });
    await expect.poll(edge).toBe('""');
    if (SHOTS) await page.waitForTimeout(600); // the edge shades fade in
    await shot(page, 'activity-view-many-types', 1280, 'fr');
  });
});
