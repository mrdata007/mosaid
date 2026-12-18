// Visual audit T3 (2026-12-18, Ali's bug #1 "the name field sat lower than quantity/unit/price"): things that
// belong on one level are on one level. Measured boxes, not pictures, at 1280 and 894 px (desktop frame) and
// 375 px (phone frame), French and Arabic:
// - a label beside its field: the label's first line on the field's centre line (within 2 px); a label above its
//   field: at most 8 px above it (B09 B10 D10 Nouvelle facture / Nouveau chantier, B28 Balance âgée "Trier par",
//   D09 "Nom du produit");
// - the form trail "Rôles / Magasin": parent, "/", current and the Actions button on one line (E9, A10);
// - buttons of one row: same height, same font, same centre line (E3 Autoriser / Refuser);
// - smart-button tiles never touch (B14), the active view button shows a mark that is not only a colour (A9);
// - calendar: the week number never covers the day number (A4); French text in a mirrored calendar keeps its order (A6);
// - Pointage new workers: "Voir la carte" the size and font of Accepter / Refuser (D24).
import { mePermissions, payablesAging, receivablesAging } from '@erp/contract';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { chantiersServer, ROLE_CODES } from '../src/apps/chantiers/fixtures';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, demoFixtures, planFixtures } from '../src/apps/fixtures';
import { fabricationServer } from '../src/apps/fabrication/fixtures';
import { adminServer, ROLE } from '../src/apps/parametres/fixtures';
import { PERMISSION_CODES } from '../src/apps/permissions';
import { pointageServer, POINTAGE_NOW } from '../src/apps/pointage/fixtures';
import { consentRoutes, DEMO_REQ } from '../src/connect/fixtures';
import { expect, test, type Page } from './settled';
import { defaultOps, mockApi, signedIn } from './mock-api';

type Lang = 'fr' | 'ar';
const LANGS: Lang[] = ['fr', 'ar'];
const ALL = [...PERMISSION_CODES];
// each test walks two widths with fresh mocks: more than the default 30 s on a loaded runner
test.describe.configure({ timeout: 120_000 });
/** Balance âgée: two invented customers (the sort field shows once there are rows). */
const AGING = ['Atelier Atlas', 'Céramique Safi'].map((partnerName, i) => ({
  partnerId: `00000000-0000-4000-8000-0000000073${String(i).padStart(2, '0')}`,
  partnerName,
  totalOpenCentimes: 1_234_500,
  notDueCentimes: 1_000_000,
  d1To30Centimes: 234_500,
  d31To60Centimes: 0,
  d61To90Centimes: 0,
  d90PlusCentimes: 0,
  pendingInstrumentsCentimes: 0,
  unallocatedCentimes: 0,
  creditCentimes: 0,
}));

const widths = () => (test.info().project.name === 'phone' ? [375] : [1280, 894]);
const withLang = (path: string, lang: Lang) => `${path}${path.includes('?') ? '&' : '?'}lang=${lang}`;

async function settle(page: Page, lang: Lang) {
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

interface LabelGap {
  label: string;
  beside: boolean;
  /** beside: label first-line centre minus field centre; above: field top minus label bottom */
  delta: number;
}

/** Every visible label with its own text field / select inside `scope`: where its first line sits against the field. */
async function labelGaps(page: Page, scope: string): Promise<LabelGap[]> {
  return page.locator(scope).first().evaluate((root) => {
    const shown = (e: Element) => {
      const b = e.getBoundingClientRect();
      return b.width > 0 && b.height > 0;
    };
    const out: LabelGap[] = [];
    for (const lab of root.querySelectorAll('label, .o-field__label, .o-sheet__title-label')) {
      if (!shown(lab)) continue;
      let ctl: Element | null = (lab as HTMLLabelElement).control ?? null;
      ctl ??= lab.closest('.o-field')?.querySelector('input:not([type=hidden]), select, [role=combobox]') ?? null;
      if (lab.classList.contains('o-sheet__title-label')) ctl = lab.parentElement?.querySelector('.o-sheet__title-input') ?? null;
      if (!ctl || !shown(ctl) || ctl.tagName === 'TEXTAREA') continue;
      if (ctl instanceof HTMLInputElement && ['checkbox', 'radio', 'file'].includes(ctl.type)) continue;
      // the label's own words (a label may wrap its field)
      const range = document.createRange();
      const walk = document.createTreeWalker(lab, NodeFilter.SHOW_TEXT);
      let line: DOMRect | undefined;
      for (let n = walk.nextNode(); n && !line; n = walk.nextNode()) {
        if (ctl.contains(n) || !n.textContent?.trim()) continue;
        range.selectNodeContents(n);
        line = [...range.getClientRects()].find((r) => r.width > 0);
      }
      if (!line) continue;
      const c = ctl.getBoundingClientRect();
      const beside = line.bottom > c.top + 2;
      out.push({
        label: (lab.textContent ?? '').trim().slice(0, 40),
        beside,
        delta: Math.round(beside ? (line.top + line.bottom) / 2 - (c.top + c.bottom) / 2 : c.top - line.bottom),
      });
    }
    return out;
  });
}

function expectOnLevel(gaps: LabelGap[], what: string, min = 1) {
  expect(gaps.length, `${what}: labels measured`).toBeGreaterThanOrEqual(min);
  for (const g of gaps) {
    if (g.beside) expect(Math.abs(g.delta), `${what}: "${g.label}" first line vs field centre (px)`).toBeLessThanOrEqual(2);
    else expect(g.delta, `${what}: "${g.label}" gap above its field (px)`).toBeLessThanOrEqual(8);
  }
}

/** Vertical centre of the first line of text of an element. */
const textCentre = (page: Page, sel: string) =>
  page.locator(sel).first().evaluate((el) => {
    const range = document.createRange();
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent?.trim()) continue;
      range.selectNodeContents(n);
      const r = [...range.getClientRects()].find((x) => x.width > 0);
      if (r) return (r.top + r.bottom) / 2;
    }
    const b = el.getBoundingClientRect();
    return (b.top + b.bottom) / 2;
  });
const boxCentre = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => { const b = el.getBoundingClientRect(); return (b.top + b.bottom) / 2; });

test.describe('T3 labels on the level of their fields', () => {
  for (const lang of LANGS) {
    test(`Nouvelle facture and Nouveau chantier dialogs (${lang})`, async ({ page }) => {
      for (const width of widths()) {
        await page.setViewportSize({ width, height: 800 });
        await mockApi(page);
        await page.goto(withLang('/a/ventes/factures', lang));
        await settle(page, lang);
        await page.locator('.o-cp__start .o-btn--primary').first().click();
        await expect(page.locator('[role=dialog] .o-field').first()).toBeVisible();
        expectOnLevel(await labelGaps(page, '[role=dialog]'), `facture ${lang} ${width}`, 3);
        await page.unrouteAll({ behavior: 'ignoreErrors' });

        const codes = ROLE_CODES.owner;
        await mockApi(page, { routes: { ...signedIn }, ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...chantiersServer({ codes }).entries, ...chatterServer({ items: [] }).entries] });
        await page.goto(withLang('/a/chantiers/chantiers?new=1', lang));
        await settle(page, lang);
        await expect(page.locator('[role=dialog] .o-field').first()).toBeVisible();
        expectOnLevel(await labelGaps(page, '[role=dialog]'), `chantier ${lang} ${width}`, 3);
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });

    test(`Balance âgée "Trier par" and the product name (${lang})`, async ({ page }) => {
      for (const width of widths()) {
        await page.setViewportSize({ width, height: 800 });
        const mine: FixtureEntry[] = [fixture(receivablesAging, AGING), fixture(payablesAging, AGING)];
        await mockApi(page, { permissions: ALL, ops: [...mine, ...defaultOps({ permissions: ALL }).filter((e) => e.op !== receivablesAging && e.op !== payablesAging)] });
        await page.goto(withLang('/a/comptabilite/balance-clients', lang));
        await settle(page, lang);
        await expect(page.locator('.o-rp-sort .o-field').first()).toBeVisible();
        expectOnLevel(await labelGaps(page, '.o-rp-sort'), `balance ${lang} ${width}`);
        await page.unrouteAll({ behavior: 'ignoreErrors' });

        await mockApi(page, { routes: { ...signedIn }, ops: [fixture(mePermissions, ['production.manage', 'catalog.edit']), ...companyServer(), ...planFixtures(), ...fabricationServer().entries, ...chatterServer().entries] });
        await page.goto(withLang('/a/fabrication/fiches', lang));
        await settle(page, lang);
        await page.getByText('Table chêne 180').first().click();
        await expect(page.locator('.o-sheet__title-input')).toBeVisible();
        await settle(page, lang);
        expectOnLevel(await labelGaps(page, '.o-sheet'), `produit ${lang} ${width}`);
        // D09: "Nom du produit" right above its name field (it was about 80 px above, under the photo box)
        const nameGap = await page.locator('.o-sheet').first().evaluate((s) => {
          const l = s.querySelector('.o-sheet__title-label')!.getBoundingClientRect();
          const f = s.querySelector('.o-sheet__title-input')!.getBoundingClientRect();
          return Math.round(f.top - l.bottom);
        });
        expect(nameGap, `produit ${lang} ${width}: name label to field (px)`).toBeGreaterThanOrEqual(0);
        expect(nameGap, `produit ${lang} ${width}: name label to field (px)`).toBeLessThanOrEqual(8);
        // B14: the smart-button tiles never touch and share one height
        const tiles = await page.locator('.o-smart-buttons > .o-smart').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((b) => ({ top: b.top, bottom: b.bottom, left: b.left, right: b.right })));
        expect(tiles.length, 'smart buttons').toBeGreaterThanOrEqual(2);
        for (let i = 1; i < tiles.length; i++) {
          const [a, b] = [tiles[i - 1]!, tiles[i]!];
          if (Math.abs(a.top - b.top) > 2) continue; // wrapped onto the next row
          const gap = lang === 'ar' ? a.left - b.right : b.left - a.right;
          expect(gap, `smart buttons ${lang} ${width}: gap between tiles ${i} and ${i + 1} (px)`).toBeGreaterThanOrEqual(4);
          expect(Math.abs(a.bottom - a.top - (b.bottom - b.top)), `smart buttons ${lang} ${width}: equal heights`).toBeLessThanOrEqual(1);
        }
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });
  }
});

test.describe('T3 one line for the form trail and its buttons (E9 / A10)', () => {
  for (const lang of LANGS) {
    test(`Paramètres role page: parent / current / Actions / Nouveau on one level (${lang})`, async ({ page }) => {
      for (const width of widths()) {
        await page.setViewportSize({ width, height: 800 });
        const s = adminServer({});
        const demo = demoFixtures().filter((f) => f.op !== mePermissions);
        await mockApi(page, { ops: [fixture(mePermissions, ALL), ...companyServer({ isOwner: true }), ...s.entries, ...demo], routes: { ...signedIn, ...s.routes } });
        await page.goto(withLang(`/a/parametres/roles/${ROLE.magasin}`, lang));
        await settle(page, lang);
        await expect(page.locator('.o-form-crumbs__parent')).toBeVisible();
        const current = await textCentre(page, '.o-form-crumbs__current');
        const parent = await textCentre(page, '.o-form-crumbs__parent');
        expect(Math.abs(parent - current), `${lang} ${width}: "Rôles" vs "Magasin" centre (px)`).toBeLessThanOrEqual(2);
        // a "/" between them, drawn on the same line
        const slash = await page.locator('.o-form-crumbs__parent').evaluate((el) => getComputedStyle(el, '::after').content);
        expect(slash, `${lang} ${width}: separator`).toContain('/');
        const actions = page.locator('.o-form-crumbs__row :is(.o-btn, .o-cp__gear)').first();
        if (await actions.count()) expect(Math.abs((await boxCentre(page, '.o-form-crumbs__row :is(.o-btn, .o-cp__gear)')) - current), `${lang} ${width}: Actions vs title centre (px)`).toBeLessThanOrEqual(2);
        const nouveau = page.locator('.o-cp__start > .o-btn').first();
        if (await nouveau.count()) expect(Math.abs((await boxCentre(page, '.o-cp__start > .o-btn')) - current), `${lang} ${width}: Nouveau vs title centre (px)`).toBeLessThanOrEqual(2);
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });
  }
});

test.describe('T3 buttons of one row', () => {
  for (const lang of LANGS) {
    test(`Connecteurs: Autoriser and Refuser same height, font and line (${lang})`, async ({ page }) => {
      for (const width of widths()) {
        await page.setViewportSize({ width, height: 900 });
        await mockApi(page, { routes: { ...signedIn, ...consentRoutes({}) } });
        await page.goto(withLang(`/connecteurs/autoriser?req=${DEMO_REQ}`, lang));
        await settle(page, lang);
        const buttons = page.locator('.mo-consent__actions > button');
        await expect(buttons).toHaveCount(2);
        const [a, b] = await buttons.evaluateAll((els) =>
          els.map((e) => {
            const r = e.getBoundingClientRect();
            const cs = getComputedStyle(e);
            return { top: r.top, h: r.height, font: `${cs.fontFamily} ${cs.fontSize} ${cs.fontWeight}` };
          }),
        );
        expect(Math.abs(a!.h - b!.h), `${lang} ${width}: heights ${a!.h} / ${b!.h}`).toBeLessThanOrEqual(1);
        expect(b!.font, `${lang} ${width}: font`).toBe(a!.font);
        if (Math.abs(a!.top - b!.top) < a!.h) expect(Math.abs(a!.top - b!.top), `${lang} ${width}: same line`).toBeLessThanOrEqual(1);
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });
  }
});

test('Pointage new workers: Voir la carte, Accepter, Refuser of one height and font (D24)', async ({ page }) => {
  await page.clock.setFixedTime(new Date(POINTAGE_NOW));
  for (const width of widths()) {
    await page.setViewportSize({ width, height: 800 });
    const ops = [fixture(mePermissions, ['attendance.approve', 'employees.view', 'employees.edit', 'sites.view', 'sites.view_all', 'drive.view']), ...demoFixtures().filter((f) => f.op !== mePermissions), ...pointageServer({}).entries];
    await mockApi(page, { ops, routes: { ...signedIn } });
    await page.goto('/a/pointage/journaliers');
    await settle(page, 'fr');
    const rows = page.locator('.o-pt-proposal__buttons');
    await expect(rows.first()).toBeVisible();
    const bad = await rows.evaluateAll((els) =>
      els.flatMap((row) => {
        const bs = [...row.querySelectorAll(':scope > .o-btn')].map((b) => ({ h: Math.round(b.getBoundingClientRect().height), f: getComputedStyle(b).fontSize, t: b.textContent?.trim() }));
        return bs.some((b) => b.h !== bs[0]!.h || b.f !== bs[0]!.f) ? [JSON.stringify(bs)] : [];
      }),
    );
    expect(bad, `${width}: buttons of one row`).toEqual([]);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test.describe('T3 views', () => {
  test('the active view button carries a mark that is not only a colour (A9)', async ({ page, isMobile }) => {
    test.skip(isMobile, 'phones show one labelled view button, not the group');
    for (const width of widths()) {
      await page.setViewportSize({ width, height: 800 });
      await mockApi(page);
      await page.goto('/a/ventes/devis?view=kanban');
      await settle(page, 'fr');
      const marks = await page.locator('.o-switcher__btn').evaluateAll((els) =>
        els.map((e) => {
          const after = getComputedStyle(e, '::after');
          return { pressed: e.getAttribute('aria-pressed') === 'true', mark: after.content !== 'none' && parseFloat(after.blockSize || after.height) >= 2 };
        }),
      );
      expect(marks.filter((m) => m.pressed)).toEqual([{ pressed: true, mark: true }]);
      expect(marks.filter((m) => !m.pressed && m.mark), `${width}: only the active one is marked`).toEqual([]);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  test('calendar: the week number never covers a day number; mirrored French keeps its order (A4 / A6)', async ({ page, isMobile }) => {
    await page.clock.setFixedTime(new Date('2026-10-15T10:00:00Z'));
    for (const width of widths()) {
      await page.setViewportSize({ width, height: 800 });
      await mockApi(page);
      await page.goto('/a/ventes/devis?view=calendar');
      await settle(page, 'fr');
      await expect(page.locator('.o-cal__week-no').first()).toBeVisible();
      const overlaps = await page.locator('.o-cal__cell:has(> .o-cal__week-no)').evaluateAll((cells) =>
        cells.flatMap((c) => {
          const w = c.querySelector('.o-cal__week-no')!.getBoundingClientRect();
          const d = c.querySelector('.o-cal__day-no')?.getBoundingClientRect();
          if (!d) return [];
          const x = Math.min(w.right, d.right) - Math.max(w.left, d.left);
          const y = Math.min(w.bottom, d.bottom) - Math.max(w.top, d.top);
          return x > 0.5 && y > 0.5 ? [`${c.textContent?.slice(0, 12)}: ${Math.round(x)} x ${Math.round(y)}`] : [];
        }),
      );
      expect(overlaps, `${width}: week number over the day number`).toEqual([]);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
    test.skip(isMobile, 'the mirrored calendar is checked on the desktop frame');
    await mockApi(page);
    await page.goto('/a/ventes/devis?view=calendar&rtl=1');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('.o-cal__day-head').first()).toBeVisible();
    // "DIM." : the full stop stays after the letters (to their right), not before them
    const order = await page.locator('.o-cal__day-head').first().evaluate((el) => {
      const t = el.firstChild as Text;
      const s = t.textContent ?? '';
      const at = (i: number) => { const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + 1); return r.getBoundingClientRect().left; };
      return { text: s, dotAfter: at(s.length - 1) > at(0) };
    });
    expect(order.text).toMatch(/\.$/);
    expect(order.dotAfter, `"${order.text}" drawn in reading order`).toBe(true);
  });
});
