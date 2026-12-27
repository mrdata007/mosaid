// Visual audit T2 (2026-12-18): tables and line grids never run off the edge of their box on a phone (375 px) or a
// tablet (894 px), in French and Arabic. Geometry only (no baseline): for every table cell, field and button of the
// screens the audit found cut (B04 B05 B06 B11 C02 C03 D04 D05 D06 E5 E6),
//   - its box stays inside the first ancestor that clips it, UNLESS that ancestor is the shared sideways-scroll box
//     `.mo-tfit` (styles/table-fit.css) which shows the scroll cue (edge shadows) - never cut silently;
//   - in a dialog, a data-entry field (quantity, lot, date, location) is fully inside the dialog (no sideways scroll
//     needed to type in it).
// The phone project measures 375 px, the desktop project 894 px. TFIT_SHOTS=<folder> also saves a picture of each
// screen at 375, 768, 894, 1024 and 1280 px (desktop project) for a human look; nothing is compared.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { locationsList, mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { DEMO_PERMISSIONS, companyServer, demoFixtures, planFixtures } from '../src/apps/fixtures';
import { inboxServer, OFFICE } from '../src/apps/inbox/fixtures';
import { FORM_POS } from '../src/apps/achats/fixtures';
import { INV_DELIVERIES, INV_LOCATIONS, inventaireServer } from '../src/apps/inventaire/fixtures';
import { analyseServer } from '../src/apps/marches/analyse-fixtures';
import { ROLE_CODES } from '../src/apps/marches/fixtures';
import { FORM_ORDERS } from '../src/apps/ventes/commandes.fixtures';
import { FORM_INVOICES } from '../src/apps/ventes/factures.fixtures';
import { expect, test, type Locator, type Page } from './settled';
import { FORM_QUOTES, mockApi, signedIn } from './mock-api';

type Lang = 'fr' | 'ar';
const T = (lang: Lang, fr: string, ar: string) => (lang === 'ar' ? ar : fr);
const withLang = (url: string, lang: Lang) => (lang === 'ar' ? `${url}${url.includes('?') ? '&' : '?'}lang=ar` : url);

const BUYER = ['sales.view', 'partners.view', 'partners.edit', 'catalog.edit', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'supplier_payments.view'];
const STOCK_OFFICE = ['stock.view_movements', 'sales.view', 'sales.manage', 'sales.post', 'partners.view'];
const DRIVE_OWNER = ['drive.view', 'drive.upload', 'drive.manage', 'employees.view', 'audit.view', 'sales.view'];
const INVOICES = [...DEMO_PERMISSIONS, 'payments.view', 'partners.view', 'company.edit'];

// the screens' code is loaded on demand: on a busy PC the first paint can take longer than the default 15 s
const slow = expect.configure({ timeout: 45_000 });

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  // the scroll cue fades in: a table that starts to overflow at this width is judged once the fade has ended
  await page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => undefined)));
  });
}

interface Screen {
  id: string;
  /** audit ids this screen proves */
  audit: string;
  /** opens the screen; returns the box measured (a dialog or the table area) */
  open(page: Page, lang: Lang): Promise<Locator>;
  /** data-entry fields that must sit fully inside the dialog */
  fields?: string;
  /** fields whose whole text must show (short fixture texts: a product name, a description) */
  textFits?: string;
}

const SCREENS: Screen[] = [
  {
    id: 'apercu-devis',
    audit: 'B04',
    async open(page, lang) {
      await mockApi(page);
      await page.goto(withLang(`/a/ventes/devis/${FORM_QUOTES.draft}/apercu`, lang));
      const doc = page.locator('article.o-portal__doc');
      await slow(doc.locator('table')).toBeVisible();
      return doc;
    },
  },
  {
    id: 'apercu-commande',
    audit: 'B04',
    async open(page, lang) {
      await mockApi(page);
      await page.goto(withLang(`/a/ventes/commandes/${FORM_ORDERS.open}/apercu`, lang));
      const doc = page.locator('article.o-portal__doc');
      await slow(doc.locator('table')).toBeVisible();
      return doc;
    },
  },
  {
    id: 'devis-lignes',
    audit: 'B05 E5',
    async open(page, lang) {
      await mockApi(page);
      await page.goto(withLang(`/a/ventes/devis/${FORM_QUOTES.draft}`, lang));
      await slow(page.locator('.o-lines__row').first()).toBeVisible();
      await slow(page.locator('.o-lines__row [data-col="product"] input').first()).toHaveValue(/\S/);
      return page.locator('.o-lines').first();
    },
    textFits: '.o-lines__row :is([data-col="product"], [data-col="description"]) input',
  },
  {
    id: 'facture-lignes',
    audit: 'B06',
    async open(page, lang) {
      await mockApi(page, { permissions: INVOICES });
      await page.goto(withLang(`/a/ventes/factures/${FORM_INVOICES.draft}`, lang));
      await slow(page.locator('.o-lines__row').first()).toBeVisible();
      return page.locator('.o-lines').first();
    },
  },
  {
    id: 'nouvelle-facture',
    audit: 'B11',
    async open(page, lang) {
      await mockApi(page, { permissions: INVOICES });
      await page.goto(withLang('/a/ventes/factures', lang));
      await page.locator(':is(.o-cp__start, .o-cp__actions) .o-btn--primary').first().click();
      const dialog = page.getByRole('dialog').first();
      await slow(dialog.locator('.o-new-invoice__line').nth(1)).toBeVisible();
      return dialog;
    },
    fields: '.o-new-invoice__line:not(.o-new-invoice__head) :is(input, select)',
  },
  {
    id: 'analyse-resultats',
    audit: 'C02',
    async open(page, lang) {
      const codes = ROLE_CODES.owner;
      await mockApi(page, { routes: signedIn, ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...analyseServer({ codes }).entries] });
      await page.goto(withLang('/a/marches/analyse?tab=resultats', lang));
      await slow(page.locator('main table').first()).toBeVisible();
      return page.locator('main');
    },
  },
  {
    id: 'analyse-anciens',
    audit: 'C03',
    async open(page, lang) {
      const codes = ROLE_CODES.owner;
      await mockApi(page, { routes: signedIn, ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...analyseServer({ codes }).entries] });
      await page.goto(withLang('/a/marches/analyse?tab=resultats', lang));
      await page.getByRole('tab').last().click();
      await slow(page.getByText('Réfection de la voirie du quartier Bettana')).toBeVisible();
      return page.locator('main');
    },
  },
  {
    id: 'espace-etiquettes',
    audit: 'D04',
    async open(page, lang) {
      await mockApi(page, { permissions: DRIVE_OWNER });
      await page.goto(withLang('/a/documents/espaces', lang));
      await page.getByRole('row', { name: /Société|الشركة/ }).first().click();
      await slow(page.getByText('Attestation fiscale, CNSS')).toBeVisible();
      return page.locator('.o-form-view .o-notebook, .o-form-view').first();
    },
  },
  {
    id: 'recevoir-produits',
    audit: 'D05',
    async open(page, lang) {
      await mockApi(page, { permissions: BUYER, first: [fixture(locationsList, INV_LOCATIONS)] });
      await page.goto(withLang(`/a/achats/bons/${FORM_POS.late}`, lang));
      await page.getByRole('button', { name: T(lang, 'Recevoir les produits', 'استلام المنتجات') }).click();
      const dialog = page.getByRole('dialog');
      await slow(dialog.locator('table input').first()).toBeVisible();
      return dialog;
    },
    fields: 'table :is(input, select)',
  },
  {
    id: 'retourner-produits',
    audit: 'D06',
    async open(page, lang) {
      await mockApi(page, {
        routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
        ops: [fixture(mePermissions, STOCK_OFFICE), ...companyServer(), ...planFixtures(), ...inventaireServer().entries, ...chatterServer().entries],
      });
      await page.goto(withLang(`/a/inventaire/livraisons/${INV_DELIVERIES.postedTen}`, lang));
      // B12: a phone's bar keeps the main button and one other; Retourner may be in the "Actions" menu
      const name = T(lang, 'Retourner', 'إرجاع');
      const button = page.getByRole('button', { name, exact: true });
      const menu = page.getByRole('button', { name: T(lang, 'Actions', 'إجراءات'), exact: true });
      await slow(button.or(menu).first()).toBeVisible();
      if (await button.isVisible()) await button.click();
      else {
        await menu.click();
        await page.getByRole('menuitem', { name, exact: true }).click();
      }
      const dialog = page.getByRole('dialog');
      await slow(dialog.locator('table input').first()).toBeVisible();
      return dialog;
    },
    fields: 'table :is(input, select)',
  },
  {
    id: 'boite-reception',
    audit: 'E6',
    async open(page, lang) {
      const inbox = inboxServer({ permissions: OFFICE });
      await mockApi(page, { ops: [fixture(mePermissions, OFFICE), ...demoFixtures().filter((f) => f.op !== mePermissions), ...inbox.entries] });
      await page.goto(withLang('/a/inbox/boite', lang));
      await slow(page.locator('table.o-inbox__list tbody tr').first()).toBeVisible();
      return page.locator('.o-inbox__main');
    },
  },
];

interface Cut { el: string; text: string; detail: string }

/** Runs in the page: every table part, field and button of `root` inside its first clipping ancestor or the cue box. */
async function cuts(root: Locator, fields?: string, textFits?: string): Promise<Cut[]> {
  return root.evaluate((box, [fieldSel, textSel]) => {
    const out: { el: string; text: string; detail: string }[] = [];
    const vw = document.documentElement.clientWidth;
    const name = (el: Element) => `${el.tagName.toLowerCase()}${typeof (el as HTMLElement).className === 'string' && (el as HTMLElement).className ? '.' + (el as HTMLElement).className.trim().split(/\s+/)[0] : ''}`;
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      for (let p: Element | null = el; p; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        if (cs.position === 'absolute' && (cs.clip !== 'auto' || cs.clipPath !== 'none')) return false; // visually hidden text for screen readers
      }
      return true;
    };
    const items = box.querySelectorAll('table, th, td, input, select, textarea, button, [role="row"], .o-new-invoice__line > *');
    for (const el of items) {
      if (!shown(el)) continue;
      const r = el.getBoundingClientRect();
      let clipper: HTMLElement | null = null;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (getComputedStyle(p).overflowX !== 'visible') { clipper = p; break; }
      }
      const c = clipper ? clipper.getBoundingClientRect() : { left: 0, right: vw };
      const beyond = Math.max(r.right - c.right, c.left - r.left);
      if (beyond <= 1) continue;
      // a sideways scroll box is fine only if it is the shared one and shows its cue (a shade, or the fallback shadows)
      if (clipper && clipper.classList.contains('mo-tfit') && /(auto|scroll)/.test(getComputedStyle(clipper).overflowX)) {
        const shade = (pseudo: string) => getComputedStyle(clipper, pseudo).opacity === '1';
        if (shade('::after') || shade('::before') || getComputedStyle(clipper).backgroundImage.includes('gradient')) continue;
      }
      out.push({ el: name(el), text: (el.textContent || (el as HTMLInputElement).value || el.getAttribute('aria-label') || '').trim().slice(0, 40), detail: `${Math.round(beyond)} px beyond ${clipper ? name(clipper) : 'the window'}` });
    }
    // a field never spills out of its own cell, and a cell never hides part of its own text
    for (const el of box.querySelectorAll('td :is(input, select, textarea)')) {
      if (!shown(el)) continue;
      const r = el.getBoundingClientRect();
      const td = el.closest('td')!.getBoundingClientRect();
      const beyond = Math.max(r.right - td.right, td.left - r.left);
      if (beyond > 1) out.push({ el: `field ${name(el)}`, text: el.getAttribute('aria-label') || '', detail: `${Math.round(beyond)} px outside its cell` });
    }
    for (const el of box.querySelectorAll('th, td')) {
      if (!shown(el) || getComputedStyle(el).overflowX === 'visible') continue;
      const h = el as HTMLElement;
      if (h.scrollWidth > h.clientWidth + 1) out.push({ el: name(el), text: (el.textContent || '').trim().slice(0, 40), detail: `text cut: ${h.scrollWidth} px in ${h.clientWidth} px` });
    }
    if (textSel) {
      for (const el of box.querySelectorAll(textSel)) {
        const h = el as HTMLInputElement;
        if (shown(el) && h.scrollWidth > h.clientWidth + 1) out.push({ el: `field ${name(el)}`, text: h.value.slice(0, 40), detail: `text cut: ${h.scrollWidth} px in ${h.clientWidth} px` });
      }
    }
    if (fieldSel) {
      const d = box.getBoundingClientRect();
      for (const el of box.querySelectorAll(fieldSel)) {
        if (!shown(el)) continue;
        const r = el.getBoundingClientRect();
        const beyond = Math.max(r.right - d.right, d.left - r.left, r.right - vw, -r.left);
        if (beyond > 1) out.push({ el: `field ${name(el)}`, text: el.getAttribute('aria-label') || '', detail: `${Math.round(beyond)} px outside the dialog` });
      }
    }
    return out;
  }, [fields ?? '', textFits ?? ''] as const);
}

const SHOTS = process.env.TFIT_SHOTS;
const SHOT_WIDTHS = [375, 768, 894, 1024, 1280];

// phone project: 320, 375 and 480 px (480 = the last width with cards); desktop project: 850, 894 and 1024 px
const WIDTHS = { phone: [320, 375, 480], desktop: [850, 894, 1024] } as const;

/** In the sales forms the lines box is an inline-size container: it must keep its parent's width (never collapse). */
async function linesKeepWidth(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.o-lines')].flatMap((el) => {
      const w = el.getBoundingClientRect().width;
      const parent = el.parentElement!.getBoundingClientRect().width;
      return w > 0 && w >= parent - 1 ? [] : [`.o-lines ${Math.round(w)} px in a ${Math.round(parent)} px parent`];
    }),
  );
}

for (const s of SCREENS) {
  for (const lang of ['fr', 'ar'] as const) {
    test(`${s.audit} ${s.id} (${lang}): no table part or field cut without a scroll cue`, async ({ page }, info) => {
      test.setTimeout(180_000);
      const widths = info.project.name === 'phone' ? WIDTHS.phone : WIDTHS.desktop;
      await page.setViewportSize({ width: widths[1], height: 760 });
      const root = await s.open(page, lang);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 760 });
        await settle(page);
        expect(await cuts(root, s.fields, s.textFits), `${s.id} ${lang} at ${width} px`).toEqual([]);
        expect(await linesKeepWidth(page), `${s.id} ${lang} at ${width} px`).toEqual([]);
      }
    });
  }
}

// Dark theme: the same geometry, and the kept first column takes the dark surface (not a white block)
for (const id of ['apercu-commande', 'devis-lignes', 'recevoir-produits', 'analyse-resultats']) {
  test(`dark theme: ${id} fits and its kept column is not white`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const s = SCREENS.find((x) => x.id === id)!;
    await page.setViewportSize({ width: info.project.name === 'phone' ? 375 : 894, height: 760 });
    const root = await s.open(page, 'fr');
    // what the Mode sombre button does (styles/appearance.ts selectTheme), without reaching under an open dialog
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await settle(page);
    expect(await cuts(root, s.fields, s.textFits)).toEqual([]);
    const kept = await page.evaluate(() => [...document.querySelectorAll('.mo-tfit[data-sticky-first] tbody tr > :first-child')].map((td) => getComputedStyle(td).backgroundColor));
    for (const bg of kept) expect(bg).not.toBe('rgb(255, 255, 255)');
  });
}

// The one sideways scroller of a table is focusable: Tab reaches it and the arrow keys scroll it (read-only boxes too)
// the width where the box still scrolls: the preview lines are cards up to 480 px and a few px too wide just above.
// The old tender results (C03) and the workspace tags (D04) are cards on phone and fit above: no scroller left.
for (const { id, width } of [{ id: 'apercu-commande', width: 481 }]) {
  test(`keyboard: the ${id} scroll box takes the focus and scrolls with the arrow keys`, async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'one run is enough');
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 760 });
    const root = await SCREENS.find((x) => x.id === id)!.open(page, 'fr');
    await settle(page);
    const box = root.locator('.mo-tfit[role="region"][tabindex="0"]').filter({ has: page.locator('table') }).first();
    await expect(box).toHaveAttribute('aria-label', /\S/);
    // only one scroller: no ancestor of the box scrolls sideways itself
    expect(await box.evaluate((el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth + 1) return p.className; return null; })).toBeNull();
    expect(await box.evaluate((el) => el.scrollWidth > el.clientWidth + 1)).toBe(true);
    await box.focus();
    await expect(box).toBeFocused();
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(() => box.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  });
}

// The kept first column shows the row's own colour: a striped row and a selected row (set here as a table would)
test('sticky first column keeps the striped and the selected row colours', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'one run is enough');
  test.setTimeout(120_000);
  // above 480 px the preview lines are still a table (below, they are cards)
  await page.setViewportSize({ width: 600, height: 760 });
  await SCREENS.find((x) => x.id === 'apercu-commande')!.open(page, 'fr');
  await settle(page);
  // CSSOM rules (the page's CSP refuses inline style tags): a striped row on the tr, a selected row on its cells
  await page.evaluate(() => {
    const sheet = [...document.styleSheets].find((x) => { try { return x.cssRules.length >= 0; } catch { return false; } })!;
    sheet.insertRule('.o-portal__lines tbody tr:nth-child(even) { background-color: rgb(240, 240, 200); }', sheet.cssRules.length);
    sheet.insertRule('.o-portal__lines tbody tr[aria-selected="true"] > td { background-color: rgb(200, 220, 255); }', sheet.cssRules.length);
  });
  await page.locator('.o-portal__lines tbody tr').first().evaluate((tr) => tr.setAttribute('aria-selected', 'true'));
  const bg = await page.locator('.o-portal__lines tbody tr').evaluateAll((rows) => rows.map((tr) => getComputedStyle(tr.firstElementChild!).backgroundColor));
  expect(bg[0]).toBe('rgb(200, 220, 255)');
  expect(bg[1]).toBe('rgb(240, 240, 200)');
  // and with no colour of its own the cell is opaque (the box colour), never see-through
  await page.locator('.o-portal__lines tbody tr').first().evaluate((tr) => tr.removeAttribute('aria-selected'));
  expect(await page.locator('.o-portal__lines tbody tr').first().evaluate((tr) => getComputedStyle(tr.firstElementChild!).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
});

test.describe('pictures for a human look (TFIT_SHOTS)', () => {
  test.skip(!SHOTS, 'set TFIT_SHOTS=<folder>');
  for (const s of SCREENS) {
    test(`shots ${s.id}`, async ({ page }, info) => {
      test.skip(info.project.name !== 'desktop', 'one run is enough');
      test.setTimeout(180_000);
      mkdirSync(SHOTS!, { recursive: true });
      for (const lang of ['fr', 'ar'] as const) {
        await page.setViewportSize({ width: 1280, height: 800 });
        const root = await s.open(page, lang);
        for (const w of SHOT_WIDTHS) {
          await page.setViewportSize({ width: w, height: 900 });
          await settle(page);
          // the table at the top of the window (a dialog is already in view)
          await root.evaluate((el) => { if (!el.closest('dialog, [role="dialog"]')) (el.querySelector('table') ?? el).scrollIntoView({ block: 'start' }); });
          const widths = await root.evaluate((el) => [...el.querySelectorAll('thead th')].map((th) => `${(th.textContent || '').trim().slice(0, 12) || '-'}:${Math.round(th.getBoundingClientRect().width)}`).join(' '));
          console.log(`${s.id} ${lang} ${w}: ${widths}`);
          await page.screenshot({ path: path.join(SHOTS!, `${s.id}-${lang}-${w}.png`) });
        }
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });
  }
});
