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
import { pointageServer, POINTAGE_NOW, SITES } from '../src/apps/pointage/fixtures';
import { DEMO_CUSTOMERS } from '../src/apps/ventes/fixtures';
import { FORM_ORDERS } from '../src/apps/ventes/commandes.fixtures';
import { FORM_INVOICES } from '../src/apps/ventes/factures.fixtures';
import { consentRoutes, DEMO_REQ } from '../src/connect/fixtures';
import { expect, test, type Page } from './settled';
import { defaultOps, FORM_QUOTES, mockApi, signedIn } from './mock-api';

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
        await page.locator(':is(.o-cp__start, .o-cp__actions) .o-btn--primary').first().click();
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
        const parent = await textCentre(page, '.o-form-crumbs__parent');
        // a phone's one sheet design names the record in the sheet's heading; the repeat in the trail is read but not
        // drawn, so the buttons are held level with "Rôles"
        const phone = width < 768;
        if (phone) {
          await expect(page.locator('.o-form-crumbs__current')).toHaveCSS('clip-path', 'inset(50%)');
          await expect(page.locator('.o-sheet__title-input')).toHaveValue(lang === 'ar' ? 'المخزن' : 'Magasin'); // a standard role's name is translated
        }
        const current = phone ? parent : await textCentre(page, '.o-form-crumbs__current');
        expect(Math.abs(parent - current), `${lang} ${width}: "Rôles" vs "Magasin" centre (px)`).toBeLessThanOrEqual(2);
        // a "/" between them, drawn on the same line
        const slash = await page.locator('.o-form-crumbs__parent').evaluate((el) => getComputedStyle(el, '::after').content);
        if (phone) expect(slash, `${lang} ${width}: no separator before a name that is not drawn`).toBe('none');
        else expect(slash, `${lang} ${width}: separator`).toContain('/');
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

/** Every two-column `.o-field` row in `scope` with any control (text, select, many2one, textarea, checkbox): the
 * label's first line against the control's first text line (a textarea's first line, a checkbox's box). */
async function anyFieldRows(page: Page, scope: string) {
  return page.locator(scope).first().evaluate((root) => {
    const out: { label: string; kind: string; delta: number }[] = [];
    for (const f of root.querySelectorAll('.o-field')) {
      const lab = f.querySelector(':scope > .o-field__label, :scope > .o-field__head .o-field__label, :scope > label');
      const ctl = f.querySelector('textarea, input:not([type=hidden]):not([type=file]):not([type=radio]), select');
      if (!lab || !ctl) continue;
      const l = lab.getBoundingClientRect();
      const c = ctl.getBoundingClientRect();
      if (!l.width || !c.width || lab.contains(ctl)) continue;
      if (l.bottom <= c.top + 2) continue; // stacked (phone, or a label above): measured elsewhere
      const range = document.createRange();
      const walk = document.createTreeWalker(lab, NodeFilter.SHOW_TEXT);
      let line: DOMRect | undefined;
      for (let n = walk.nextNode(); n && !line; n = walk.nextNode()) {
        if (!n.textContent?.trim()) continue;
        range.selectNodeContents(n);
        line = [...range.getClientRects()].find((r) => r.width > 0);
      }
      if (!line) continue;
      const cs = getComputedStyle(ctl);
      let mid = (c.top + c.bottom) / 2;
      let kind = ctl.getAttribute('role') === 'combobox' || ctl.closest('.o-m2o') ? 'many2one' : ctl.tagName.toLowerCase();
      if (ctl instanceof HTMLInputElement && ctl.type === 'checkbox') kind = 'checkbox';
      if (ctl.tagName === 'TEXTAREA') {
        const lh = cs.lineHeight === 'normal' ? parseFloat(cs.fontSize) * 1.2 : parseFloat(cs.lineHeight);
        mid = c.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop) + lh / 2;
      }
      out.push({ label: (lab.textContent ?? '').trim().slice(0, 30), kind, delta: Math.round(((line.top + line.bottom) / 2 - mid) * 10) / 10 });
    }
    return out;
  });
}

function expectRowsOnLevel(rows: { label: string; kind: string; delta: number }[], what: string, kinds: string[]) {
  for (const k of kinds) expect(rows.some((r) => r.kind === k), `${what}: a ${k} row was measured (${JSON.stringify(rows)})`).toBe(true);
  // checkbox: the box is not text, so 3 px (its baseline is its bottom edge); text controls: 2 px
  for (const r of rows) expect(Math.abs(r.delta), `${what}: "${r.label}" (${r.kind}) label line vs control line (px)`).toBeLessThanOrEqual(r.kind === 'checkbox' ? 3 : 2);
}

test.describe('T3 baseline rows: textarea, many2one, checkbox (review of #826)', () => {
  test('Paramètres role (checkbox), Pointage dialogs (textarea, select), Nouvelle facture, Chantiers dialog, Inventaire réception (many2one)', async ({ page, isMobile }) => {
    test.skip(isMobile, 'two-column rows exist from 48em only');
    for (const width of [1280, 894]) {
      await page.setViewportSize({ width, height: 800 });
      const s = adminServer({});
      await mockApi(page, { ops: [fixture(mePermissions, ALL), ...companyServer({ isOwner: true }), ...s.entries, ...demoFixtures().filter((f) => f.op !== mePermissions)], routes: { ...signedIn, ...s.routes } });
      await page.goto(`/a/parametres/roles/${ROLE.magasin}`);
      await settle(page, 'fr');
      // the one sheet design: the field's label stands above its box, both on the same start edge, and each permission
      // box is level with its name
      const field = page.locator('.o-sheet__group .o-field:has(input[type=checkbox])').first();
      const [lab, check] = [(await field.locator('.o-field__label').boundingBox())!, (await field.locator('input').boundingBox())!];
      expect(check.y - (lab.y + lab.height), `role ${width}: box under its label (px)`).toBeGreaterThanOrEqual(0);
      expect(check.y - (lab.y + lab.height), `role ${width}: box close to its label (px)`).toBeLessThanOrEqual(12);
      expect(Math.abs(check.x - lab.x), `role ${width}: box and label start together (px)`).toBeLessThanOrEqual(2);
      const offs = await page.locator('.mo-admin__code').evaluateAll((els) => els.map((e) => {
        const [box, name] = [e.querySelector('input')!.getBoundingClientRect(), e.querySelector('label')!.getBoundingClientRect()];
        return Math.abs((name.top + name.bottom) / 2 - (box.top + box.bottom) / 2);
      }));
      expect(offs.length, `role ${width}: permission rows`).toBeGreaterThan(5);
      expect(Math.max(...offs), `role ${width}: each box level with its name (px)`).toBeLessThanOrEqual(3);
      await page.unrouteAll({ behavior: 'ignoreErrors' });

      await mockApi(page);
      await page.goto('/a/ventes/factures');
      await settle(page, 'fr');
      await page.locator(':is(.o-cp__start, .o-cp__actions) .o-btn--primary').first().click();
      await expect(page.locator('[role=dialog] .o-field').first()).toBeVisible();
      expectRowsOnLevel(await anyFieldRows(page, '[role=dialog]'), `facture ${width}`, ['input']);
      await page.unrouteAll({ behavior: 'ignoreErrors' });

      await page.clock.setFixedTime(new Date(POINTAGE_NOW));
      const ops = [fixture(mePermissions, ['attendance.draft', 'sites.view', 'attendance.approve', 'employees.view', 'employees.edit', 'sites.view_all', 'drive.view']), ...demoFixtures().filter((f) => f.op !== mePermissions), ...pointageServer({}).entries];
      await mockApi(page, { ops, routes: { ...signedIn } });
      await page.goto('/a/pointage/appel');
      await settle(page, 'fr');
      await page.getByRole('combobox', { name: 'Chantier' }).selectOption(SITES.anfa.id);
      await page.getByRole('button', { name: 'Ajouter un journalier' }).click();
      await expect(page.locator('[role=dialog] .o-field').first()).toBeVisible();
      expectRowsOnLevel(await anyFieldRows(page, '[role=dialog]'), `pointage journalier ${width}`, []);
      await page.unrouteAll({ behavior: 'ignoreErrors' });

      await mockApi(page, { ops, routes: { ...signedIn } });
      await page.goto('/a/pointage/journaliers');
      await settle(page, 'fr');
      await page.locator('.o-pt-proposal__buttons').getByRole('button', { name: 'Refuser' }).first().click();
      await expect(page.locator('[role=dialog] textarea').first()).toBeVisible();
      expectRowsOnLevel(await anyFieldRows(page, '[role=dialog]'), `pointage refus ${width}`, []);
      await page.unrouteAll({ behavior: 'ignoreErrors' });

      const codes = ROLE_CODES.owner;
      await mockApi(page, { routes: { ...signedIn }, ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...chantiersServer({ codes }).entries, ...chatterServer({ items: [] }).entries] });
      await page.goto('/a/chantiers/chantiers?new=1');
      await expect(page.locator('[role=dialog] .o-field').first()).toBeVisible();
      expectRowsOnLevel(await anyFieldRows(page, '[role=dialog]'), `chantier ${width}`, ['select']);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      // a form sheet with a two-column many2one row: Inventaire, new receipt ("Réception de")
      await mockApi(page, { permissions: ALL, ops: defaultOps({ permissions: ALL }) });
      await page.goto('/a/inventaire/receptions/new');
      await expect(page.locator('.o-sheet .o-m2o').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      // stacked like every sheet: the label above its box, on the same start edge
      const receipt = page.locator('.o-sheet .o-field:has(.o-m2o)').first();
      const [name, m2o] = [(await receipt.locator('.o-field__label').boundingBox())!, (await receipt.locator('.o-m2o').boundingBox())!];
      expect(m2o.y - (name.y + name.height), `réception ${width}: many2one under its label (px)`).toBeGreaterThanOrEqual(0);
      expect(m2o.y - (name.y + name.height), `réception ${width}: many2one close to its label (px)`).toBeLessThanOrEqual(12);
      expect(Math.abs(m2o.x - name.x), `réception ${width}: many2one and label start together (px)`).toBeLessThanOrEqual(2);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });
});

test.describe('T3 smart tiles at 320 and 375 px (review of #826)', () => {
  for (const lang of LANGS) {
    test(`record screens: tiles stay inside the screen, wrap instead of overflowing (${lang})`, async ({ page, isMobile }) => {
      test.skip(!isMobile, 'phone frame');
      const screens = [`/a/ventes/devis/${FORM_QUOTES.accepted}`, `/a/ventes/commandes/${FORM_ORDERS.invoiced}`, `/a/ventes/factures/${FORM_INVOICES.posted}`, `/a/ventes/clients/${DEMO_CUSTOMERS[0]!.id}`];
      for (const width of [320, 375]) {
        await page.setViewportSize({ width, height: 800 });
        for (const path of screens) {
          await mockApi(page, { invoicingLive: true, permissions: ALL, ops: defaultOps({ permissions: ALL }) });
          await page.goto(withLang(path, lang));
          await settle(page, lang);
          await expect(page.locator('.o-sheet').first()).toBeVisible();
          const r = await page.evaluate(() => {
            const tiles = [...document.querySelectorAll('.o-smart-buttons > .o-smart')].map((t) => t.getBoundingClientRect()).filter((b) => b.width > 0);
            return { n: tiles.length, out: tiles.filter((b) => b.left < -0.5 || b.right > innerWidth + 0.5).length, sideways: document.documentElement.scrollWidth - innerWidth };
          });
          expect(r.out, `${path} ${lang} ${width}: tiles outside the screen (of ${r.n})`).toBe(0);
          expect(r.sideways, `${path} ${lang} ${width}: page scrolls sideways (px)`).toBeLessThanOrEqual(1);
          await page.unrouteAll({ behavior: 'ignoreErrors' });
        }
      }
    });
  }
});

test('fabrication product at 320 px: smart tiles inside the screen', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone frame');
  await page.setViewportSize({ width: 320, height: 800 });
  await mockApi(page, { routes: { ...signedIn }, ops: [fixture(mePermissions, ['production.manage', 'catalog.edit']), ...companyServer(), ...planFixtures(), ...fabricationServer().entries, ...chatterServer().entries] });
  await page.goto('/a/fabrication/fiches');
  await settle(page, 'fr');
  await page.getByText('Table chêne 180').first().click();
  await expect(page.locator('.o-smart-buttons > .o-smart').first()).toBeVisible();
  const out = await page.evaluate(() => [...document.querySelectorAll('.o-smart-buttons > .o-smart')].filter((t) => { const b = t.getBoundingClientRect(); return b.left < -0.5 || b.right > innerWidth + 0.5; }).length);
  expect(out).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
