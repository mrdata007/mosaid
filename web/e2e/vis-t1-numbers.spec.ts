// Visual audit T1 (2026-12-18, docs/launch/visual-audit-2026-12-18): numbers, identifiers and truncation, measured in the
// built app at 375, 768, 894, 1024 and 1280 px, French and Arabic. A number never breaks inside itself or away from its
// unit ("500 / 000 DH", "11 / j"); a document number is never cut ("DV-202…", "FA-2026-…"); a name never breaks inside
// a word ("Céramiqu / e", "Brahi / m…"); the trial strip says its whole sentence on a phone; a sideways chip row shows
// that it scrolls. Geometry only: no baseline here (Neon redraws the gate 3 pictures). With VIS_T1_SHOTS=<folder> each
// screen is also saved there, to look at.
import { mePermissions } from '@erp/contract';
import { expect, test, type Page } from './settled';
import { fixture } from '../src/api/transport';
import { demoFixtures, demoPlan, planFixtures, companyServer, DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { pointageServer, POINTAGE_NOW, SITES } from '../src/apps/pointage/fixtures';
import { demoWorkers, drawnAvatarSvg, workerId, workersServer } from '../src/apps/employes/fixtures';
import { analyseServer } from '../src/apps/marches/analyse-fixtures';
import { ROLE_CODES } from '../src/apps/marches/fixtures';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { mockApi, signedIn } from './mock-api';

const WIDTHS = [375, 768, 894, 1024, 1280] as const;
const LANGS = ['fr', 'ar'] as const;
const SHOTS = process.env.VIS_T1_SHOTS;

const url = (path: string, lang: string) => (lang === 'ar' ? `${path}${path.includes('?') ? '&' : '?'}lang=ar` : path);

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

async function shot(page: Page, name: string, w: number, lang: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${w}-${lang}.png` });
}

/**
 * Number runs ("500 000 DH", "6 426,54 DH", "11 j", "0 %", "40 × 40 mm") inside `scope` that are drawn on more than
 * one line. Each run is a Range over one text node; its rectangles must all sit on one line.
 */
async function splitNumbers(page: Page, scope: string): Promise<string[]> {
  return page.evaluate((sel) => {
    const out: string[] = [];
    const sp = '[ \\u00A0\\u202F]';
    const unit = '(?:DH|MAD|درهم|%|j|jours?|h|m|mm|cm|kg)(?![\\p{L}])';
    const run = new RegExp(`\\d+(?:${sp}\\d{3})+(?:,\\d+)?(?:${sp}${unit})?|\\d+(?:,\\d+)?${sp}${unit}|\\d+(?:${sp}(?:m|mm|cm))?${sp}×${sp}\\d+(?:${sp}(?:m|mm|cm))?`, 'gu');
    for (const root of Array.from(document.querySelectorAll(sel))) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const text = n.textContent ?? '';
        for (const m of text.matchAll(run)) {
          const r = document.createRange();
          r.setStart(n, m.index!);
          r.setEnd(n, m.index! + m[0].length);
          const tops = new Set(Array.from(r.getClientRects()).filter((b) => b.width > 0).map((b) => Math.round(b.bottom / 4)));
          if (tops.size > 1) out.push(m[0]);
        }
      }
    }
    return out;
  }, scope);
}

/** Words (runs without a breakable space) of `sel` that are drawn on more than one line: a word cut in its middle. */
async function splitWords(page: Page, sel: string): Promise<string[]> {
  return page.evaluate((s) => {
    const out: string[] = [];
    for (const root of Array.from(document.querySelectorAll(s))) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const text = n.textContent ?? '';
        for (const m of text.matchAll(/[^ \t\n]+/g)) {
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

/** Elements of `sel` whose text is cut (wider than the box that shows it): the text of each. */
async function cut(page: Page, sel: string): Promise<string[]> {
  return page.locator(sel).evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent ?? ''));
}

/**
 * The written activity ("Activité planifiée") of every kanban card: drawn whole inside its card (never removed, never cut
 * to nothing), and its clock keeps its accessible name.
 */
async function activityShown(page: Page): Promise<{ written: boolean; hidden: string[]; named: boolean }> {
  return page.evaluate(() => {
    const texts = Array.from(document.querySelectorAll<HTMLElement>('.o-kanban__card .o-kanban__sub > .o-activity-text'));
    const hidden = texts
      .filter((t) => {
        const r = t.getBoundingClientRect();
        const card = t.closest('.o-kanban__card')!.getBoundingClientRect();
        const inside = r.left >= card.left - 0.5 && r.right <= card.right + 0.5 && r.top >= card.top - 0.5 && r.bottom <= card.bottom + 0.5;
        return getComputedStyle(t).display === 'none' || r.width < 1 || !inside || t.scrollWidth > t.clientWidth + 1;
      })
      .map((t) => t.textContent ?? '');
    const clocks = Array.from(document.querySelectorAll('.o-kanban__card .o-kanban__sub > .o-activity-clock'));
    return { written: texts.length > 0, hidden, named: clocks.length > 0 && clocks.every((c) => (c.getAttribute('aria-label') ?? '').length > 0) };
  });
}

for (const lang of LANGS) {
  test.describe(`T1 320 px ${lang}`, () => {
    test.use({ viewport: { width: 320, height: 700 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    test.beforeEach(({}, info) => {
      test.skip(info.project.name !== 'desktop', 'the widths are set here: one project is enough');
    });
    test('A2 devis kanban: the written activity stays on the card, whole', async ({ page }) => {
      await page.clock.setFixedTime(new Date('2026-10-20T10:00:00Z'));
      await mockApi(page);
      await page.goto(url('/a/ventes/devis?view=kanban', lang));
      await expect(page.locator('.o-kanban__card').first()).toBeVisible();
      await settle(page);
      await shot(page, 'devis-kanban', 320, lang);
      expect(await cut(page, '.o-kanban__sub > [dir]')).toEqual([]);
      expect(await activityShown(page)).toEqual({ written: true, hidden: [], named: true });
    });
  });
}

for (const w of WIDTHS) {
  for (const lang of LANGS) {
    test.describe(`T1 ${w} px ${lang}`, () => {
      test.use({ viewport: { width: w, height: w < 768 ? 812 : 700 }, deviceScaleFactor: 1, isMobile: w < 768, hasTouch: w < 768 });
      test.beforeEach(({}, info) => {
        test.skip(info.project.name !== 'desktop', 'the widths are set here: one project is enough');
      });

      test('A1 the trial strip says the whole sentence (days never cut)', async ({ page }) => {
        await page.clock.setFixedTime(new Date(POINTAGE_NOW));
        const ops = [...planFixtures(demoPlan({ daysLeft: 12 })), fixture(mePermissions, ['attendance.draft', 'sites.view']), ...demoFixtures().filter((f) => f.op !== mePermissions), ...pointageServer().entries];
        await mockApi(page, { ops, routes: { ...signedIn } });
        await page.goto(url(`/a/pointage/appel?site=${SITES.anfa.id}`, lang));
        await expect(page.locator('.o-plan-strip__text')).toBeVisible();
        await settle(page);
        await shot(page, 'trial-strip', w, lang);
        expect(await cut(page, '.o-plan-strip__text')).toEqual([]);
        if (w < 768) expect((await page.locator('.o-plan-strip').boundingBox())!.height).toBeLessThanOrEqual(36);
      });

      test('A2 devis kanban: the document number is never cut, flat and grouped', async ({ page }) => {
        test.setTimeout(90_000); // two screens in one test
        await page.clock.setFixedTime(new Date('2026-10-20T10:00:00Z'));
        await mockApi(page);
        for (const path of ['/a/ventes/devis?view=kanban', '/a/ventes/devis?view=kanban&g=status&f=']) {
          await page.goto(url(path, lang));
          await expect(page.locator('.o-kanban__card').first()).toBeVisible();
          await settle(page);
          await shot(page, path.includes('g=') ? 'devis-kanban-grouped' : 'devis-kanban', w, lang);
          // the number and date line: never cut, never broken inside the number or the date
          expect(await cut(page, '.o-kanban__sub > [dir]')).toEqual([]);
          expect(await splitWords(page, '.o-kanban__sub > [dir]')).toEqual([]);
          expect(await splitNumbers(page, '.o-kanban__card')).toEqual([]);
          expect(await activityShown(page)).toEqual({ written: true, hidden: [], named: true });
        }
      });

      test('E1 contacts kanban: a name never breaks inside a word', async ({ page }) => {
        await mockApi(page, { permissions: ['partners.view', 'partners.edit', 'sales.view', 'purchases.view', 'purchase_prices.view'] });
        await page.goto(url('/a/contacts/contacts', lang));
        await expect(page.locator('.o-kanban__card').first()).toBeVisible();
        await settle(page);
        await shot(page, 'contacts-kanban', w, lang);
        expect(await splitWords(page, '.o-directory-id .o-kanban__title')).toEqual([]);
      });

      test('B07 invoice list: the invoice number is never cut', async ({ page }) => {
        test.setTimeout(90_000); // the list, then the dialog over it
        await page.clock.setFixedTime(new Date('2026-12-01T10:00:00Z'));
        await mockApi(page, { permissions: [...DEMO_PERMISSIONS, 'payments.view', 'partners.view', 'company.edit'] });
        await page.goto(url('/a/ventes/factures', lang));
        await expect(page.locator('.o-list__row').first()).toBeVisible();
        await settle(page);
        await shot(page, 'factures-list', w, lang);
        expect(await cut(page, '.o-list__row > [data-col="number"]')).toEqual([]);
        expect(await splitWords(page, '.o-list__row > [data-col="number"]')).toEqual([]);
        expect(await splitNumbers(page, '.o-list__row')).toEqual([]);
        // the audit saw the list cut behind the Nouvelle facture dialog (fw1 new-invoice-leave at 894 px)
        await page.locator(':is(.o-cp__start, .o-cp__actions) .o-btn--primary').first().click();
        await expect(page.getByRole('dialog')).toHaveCount(1);
        await settle(page);
        await shot(page, 'factures-list-dialog', w, lang);
        expect(await cut(page, '.o-list__row > [data-col="number"]')).toEqual([]);
        expect(await splitWords(page, '.o-list__row > [data-col="number"]')).toEqual([]);
      });

      test('D02 employee form: the record name in the trail never breaks inside a word', async ({ page }) => {
        const perms = ['employees.view', 'employees.edit', 'wages.view', 'wages.edit'];
        const ws = workersServer({ permissions: perms, workers: demoWorkers() });
        const own = [fixture(mePermissions, perms), ...demoFixtures().filter((f) => f.op !== mePermissions), ...ws.entries];
        await mockApi(page, { ops: [...own, ...chatterServer({ items: [] }).entries.filter((e) => !own.some((x) => x.op === e.op))], routes: { ...signedIn } });
        await page.route('**/v1/files/*', (r) => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: drawnAvatarSvg('Brahim Démo', 0) }));
        await page.goto(url(`/a/employes/employes/${workerId(1)}`, lang));
        await expect(page.locator('.o-form-crumbs__current')).toBeVisible();
        await settle(page);
        await shot(page, 'employe-form', w, lang);
        expect(await splitWords(page, '.o-form-crumbs__current')).toEqual([]);
      });

      test('D03 / D14 pointage: a chip row that scrolls shows it; "11 j" stays on one line', async ({ page }) => {
        test.setTimeout(90_000); // two screens in one test on a loaded machine
        await page.clock.setFixedTime(new Date(POINTAGE_NOW));
        const office = ['attendance.approve', 'employees.view', 'employees.edit', 'sites.view', 'sites.view_all', 'drive.view', 'wages.view'];
        const ops = [fixture(mePermissions, office), ...demoFixtures().filter((f) => f.op !== mePermissions), ...pointageServer({ wagesView: true }).entries];
        await mockApi(page, { ops, routes: { ...signedIn } });
        await page.goto(url('/a/pointage/a-valider', lang));
        await expect(page.locator('.o-pt-tabs')).toBeVisible();
        await settle(page);
        await shot(page, 'pointage-sheets', w, lang);
        const row = await page.locator('.o-pt-tabs').evaluate((el) => {
          const box = el.getBoundingClientRect();
          const first = el.querySelector('button')!.getBoundingClientRect();
          const bg = getComputedStyle(el).backgroundImage;
          return { scrolls: el.scrollWidth > el.clientWidth + 1, cue: bg.includes('gradient'), firstIn: first.left >= box.left - 0.5 && first.right <= box.right + 0.5 };
        });
        expect(row.firstIn).toBe(true);
        if (row.scrolls) expect(row.cue).toBe(true);
        await page.goto(url('/a/pointage/mois', lang));
        await expect(page.locator('.o-pt-sites, table').first()).toBeVisible();
        await settle(page);
        await shot(page, 'pointage-month', w, lang);
        expect(await splitNumbers(page, 'main, .o-action-manager')).toEqual([]);
      });

      test('C01 tender analysis: an amount band never breaks inside the number', async ({ page }) => {
        const codes = ROLE_CODES.owner;
        await mockApi(page, { routes: signedIn, ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...analyseServer({ codes }).entries] });
        await page.goto(url('/a/marches/analyse?tab=resultats', lang));
        await expect(page.locator('table').first()).toBeVisible();
        await settle(page);
        await shot(page, 'marches-analyse', w, lang);
        expect(await splitNumbers(page, 'table')).toEqual([]);
      });
    });
  }
}
