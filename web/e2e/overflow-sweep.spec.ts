// Desktop overflow sweep (owner test 2026-12-10, real 1280 x 631 window at Windows 150 %): every screen the app
// can reach, in French and Arabic (RTL), with a long company name and a long user name, must
//   - never scroll the page sideways (document, body, the shell's scrolling content),
//   - keep the top bar, the section bar and the page header inside the window (no element past the right edge,
//     past the left edge in RTL), and
//   - keep every dialog it opens inside the window (its own scroll when it is taller).
// It also lists clipped texts (overflow hidden, no ellipsis) as advice. `SWEEP_WRITE=1 npx playwright test
// overflow-sweep --project=desktop` writes test-results/overflow-sweep.md (its table is copied into docs/launch/desktop-overflow-sweep-2026-12-10.md); SWEEP_ALL=1 walks every screen, SWEEP_ONLY=a/x/y,b/z a few; SWEEP_SHOTS=1 saves pictures.
// Mock data only: the company and user names are long here; other names and amounts are the screens' own fixtures.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { meCompany } from '@erp/contract';
import { PERMISSION_CODES } from '../src/apps/permissions';
import { expect, test, type Page } from './settled';
import { SESSION_PROOF_HEADER } from '../src/onboarding/eligibility';
import { GUIDE_TEST_PROOF, guideServer } from '../src/onboarding/fixtures';
import { defaultOps, mockApi, type MockOptions } from './mock-api';

const ALL = [...PERMISSION_CODES];
const LONG_COMPANY = 'Société Marocaine des Travaux Publics et du Bâtiment SARL';
const LONG_USER = 'Propriétaire Abdelkarim Benali-Chraïbi El Idrissi';

type Kind = 'doc-overflow' | 'offscreen' | 'dialog' | 'clipped';
interface Finding { screen: string; lang: string; kind: Kind; element: string; detail: string }

async function open(page: Page, url: string, lang: 'fr' | 'ar') {
  // The first-day guide answers like a new company's (six open steps, owner), and the session carries the proof the
  // guide checks. Before 2026-12-14 the sweep had no onboarding.status answer: /premiers-pas showed only its short
  // error card, fit the window, and the cut-off guide of a real new company (live, 1280 x 631) passed unseen.
  const base = defaultOps({ permissions: ALL, first: guideServer() } as MockOptions);
  const ops = base.map((e) =>
    e.op.name === meCompany.name
      ? { op: e.op, answer: (i: unknown) => { const r = e.answer(i) as { body: { data?: { name?: string } } }; if (r.body?.data) r.body.data.name = LONG_COMPANY; return r as ReturnType<typeof e.answer>; } }
      : e,
  );
  await mockApi(page, {
    ops,
    routes: {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: LONG_USER }, headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }) },
      'POST /v1/web/logout': { status: 200, body: { ok: true } },
    },
  });
  await page.goto(`${url}${url.includes('?') ? '&' : '?'}lang=${lang}`);
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  await page.evaluate(() => document.fonts.ready);
}

/** Runs inside the page. Returns raw findings for what is on screen now (page and, if open, dialogs). */
const MEASURE = () => {
  const rtl = document.documentElement.dir === 'rtl';
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const out: { kind: string; element: string; detail: string }[] = [];
  const name = (el: Element) => {
    const e = el as HTMLElement;
    const cls = typeof e.className === 'string' ? e.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${e.getAttribute('role') ? `[role=${e.getAttribute('role')}]` : ''}`;
  };
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  };
  const de = document.documentElement;
  if (de.scrollWidth > de.clientWidth + 1) out.push({ kind: 'doc-overflow', element: 'html', detail: `scrollWidth ${de.scrollWidth} > ${de.clientWidth}` });
  if (document.body.scrollWidth > document.body.clientWidth + 1) out.push({ kind: 'doc-overflow', element: 'body', detail: `scrollWidth ${document.body.scrollWidth} > ${document.body.clientWidth}` });
  const content = document.querySelector<HTMLElement>('.o-content');
  if (content && content.scrollWidth > content.clientWidth + 1) out.push({ kind: 'doc-overflow', element: '.o-content', detail: `scrollWidth ${content.scrollWidth} > ${content.clientWidth}` });
  // the page body (main) must scroll itself when it is taller than the window: the shell clips what is below (installer page, 2026-12-10)
  const main = document.querySelector<HTMLElement>('main');
  if (main && main.scrollHeight > main.clientHeight + 1 && !/(auto|scroll)/.test(getComputedStyle(main).overflowY)) {
    out.push({ kind: 'doc-overflow', element: 'main', detail: `page cut at the bottom: content ${main.scrollHeight} > window ${main.clientHeight}, no scroll` });
  }
  // a scroll container ancestor (other than html/body) holds the overflow inside itself: the container is what is measured
  const scrolls = (el: Element) => {
    for (let p = el.parentElement; p && p !== document.body && p !== de; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/(auto|scroll)/.test(cs.overflowX)) return true;
    }
    return false;
  };
  const seen = new Set<string>();
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    if (!visible(el) || /^(svg|path|g|circle|rect|line|use|defs|clippath|text|tspan|polygon|polyline|ellipse)$/i.test(el.tagName) || el.closest('svg')) continue;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (!scrolls(el) && (rtl ? r.left < -1 : r.right > vw + 1)) {
      const key = name(el) + (rtl ? 'L' : 'R');
      if (!seen.has(key)) { seen.add(key); out.push({ kind: 'offscreen', element: name(el), detail: `${rtl ? 'left ' + Math.round(r.left) : 'right ' + Math.round(r.right) + ' > ' + vw}: "${(el.textContent ?? '').trim().slice(0, 40)}"` }); }
    }
    // clipped text: hides overflow, has text, no ellipsis
    if (/(hidden|clip)/.test(cs.overflowX) && el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1 && (el.textContent ?? '').trim() && cs.textOverflow !== 'ellipsis' && !/^(html|body)$/i.test(el.tagName) && el.children.length < 4) {
      const key = 'c' + name(el);
      if (!seen.has(key)) { seen.add(key); out.push({ kind: 'clipped', element: name(el), detail: `content ${el.scrollWidth} > box ${el.clientWidth}: "${(el.textContent ?? '').trim().slice(0, 40)}"` }); }
    }
  }
  for (const d of Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"], dialog[open]'))) {
    if (!visible(d)) continue;
    const r = d.getBoundingClientRect();
    if (r.left < -1 || r.right > vw + 1) out.push({ kind: 'dialog', element: name(d), detail: `x ${Math.round(r.left)}..${Math.round(r.right)} outside 0..${vw}` });
    if (r.top < -1 || r.bottom > vh + 1) {
      // taller than the window is fine when something inside scrolls
      const inner = [d, ...Array.from(d.querySelectorAll<HTMLElement>('*'))].some((e) => /(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1);
      if (!inner || r.top < -1) out.push({ kind: 'dialog', element: name(d), detail: `y ${Math.round(r.top)}..${Math.round(r.bottom)} outside 0..${vh}, ${inner ? 'scrolls inside' : 'no inner scroll'}` });
    }
  }
  return out;
};

/** The app's screens, found from the rail and the section menus of the live shell. */
async function discover(page: Page): Promise<string[]> {
  await open(page, '/apps', 'fr');
  const apps = await page.locator('.design-destinations a[href^="/a/"], .design-rail-foot a[href^="/a/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!));
  const urls = new Set<string>(apps);
  for (const app of apps) {
    await page.goto(app);
    await settleScreen(page);
    const bar = page.locator('.design-path');
    const buttons = bar.locator('button.o-navbar__item');
    const count = await buttons.count();
    for (let i = 0; i < count; i++) {
      if (!(await buttons.nth(i).isVisible())) continue;
      await buttons.nth(i).click({ timeout: 3000 });
      for (const h of await page.locator('[role="menuitem"][href^="/a/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!))) urls.add(h);
      await page.keyboard.press('Escape');
    }
    for (const h of await bar.locator('a.o-navbar__item[href^="/a/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!))) urls.add(h);
  }
  for (const extra of ['/apps', '/profil', '/abonnement', '/installer', '/premiers-pas']) urls.add(extra);
  return [...urls];
}

/** Loaded enough to measure: the shell is up and no loading state is left (never waits for network idle: some screens poll). */
async function settleScreen(page: Page) {
  await page.locator('.o-content, .design-header').first().waitFor({ timeout: 8000 }).catch(() => undefined);
  await page.getByText(/^(Chargement|جارٍ التحميل|جار التحميل)/).first().waitFor({ state: 'detached', timeout: 4000 }).catch(() => undefined);
  await page.locator('.o-state--loading').first().waitFor({ state: 'detached', timeout: 4000 }).catch(() => undefined);
  await page.waitForTimeout(200);
}

const OPENERS = /^(\+\s*)?(Nouveau|Nouvelle|Créer|Ajouter|Importer|Enregistrer un|Saisir|Planifier|جديد|إنشاء|إضافة|استيراد)/;

async function sweepScreen(page: Page, url: string, lang: 'fr' | 'ar'): Promise<Finding[]> {
  const found: Finding[] = [];
  if (process.env.SWEEP_LOG) console.log(lang, url);
  const add = (screen: string, rows: { kind: string; element: string; detail: string }[]) => {
    for (const r of rows) found.push({ screen, lang, kind: r.kind as Kind, element: r.element, detail: r.detail });
  };
  await page.goto(`${url}${url.includes('?') ? '&' : '?'}lang=${lang}`);
  await settleScreen(page);
  // the guide is measured with its six steps on screen, never its error or loading card
  if (url === '/premiers-pas' && (await page.locator('.mo-onboarding__step').count()) !== 6) {
    add(url, [{ kind: 'doc-overflow', element: 'section.mo-onboarding', detail: 'the six steps did not render: the guide was not measured' }]);
  }
  add(url, await page.evaluate(MEASURE));
  if (process.env.SWEEP_SHOTS) await page.screenshot({ path: `test-results/sweep/${lang}-${url.replace(/[^a-z0-9]+/gi, "_")}.png` });
  // /installer: every tab; each phone picture is drawn whole (its box keeps the 240 x 290 ratio, nothing clips it)
  if (url === '/installer') {
    const tabs = page.getByRole('tab');
    for (let i = 0; i < (await tabs.count()); i++) {
      await tabs.nth(i).click();
      await page.waitForTimeout(150);
      const name = ((await tabs.nth(i).textContent()) ?? '').trim();
      if (process.env.SWEEP_SHOTS) await page.screenshot({ path: `test-results/sweep/${lang}-installer-tab${i}.png`, fullPage: true });
      add(`/installer > tab "${name}"`, await page.evaluate(MEASURE));
      const arts = await page.locator('.mo-install__art').evaluateAll((els) =>
        els.map((e) => { const r = e.getBoundingClientRect(); return { w: r.width, h: r.height }; }),
      );
      for (const r of arts) if (r.w < 100 || r.h < r.w * (290 / 240) * 0.97) add(`/installer > tab "${name}"`, [{ kind: 'offscreen', element: 'svg.mo-install__art', detail: `picture drawn ${Math.round(r.w)} x ${Math.round(r.h)}, clipped` }]);
    }
  }
  // open the first few "new / create" buttons of the page, one by one, and measure the dialog
  const buttons = page.locator('main button, .o-content button, [data-testid] button').filter({ hasText: OPENERS });
  const n = Math.min(await buttons.count(), 3);
  for (let i = 0; i < n; i++) {
    const b = buttons.nth(i);
    if (!(await b.isVisible()) || !(await b.isEnabled())) continue;
    const label = ((await b.textContent()) ?? '').trim().slice(0, 30);
    await b.click({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(250);
    if (await page.locator('[role="dialog"]').count()) {
      if (process.env.SWEEP_SHOTS) await page.screenshot({ path: `test-results/sweep/${lang}-${url.replace(/[^a-z0-9]+/gi, "_")}-dialog${i}.png` });
      add(`${url} > dialog "${label}"`, (await page.evaluate(MEASURE)).filter((r) => r.kind === 'dialog' || r.kind === 'offscreen'));
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
    }
    if (!page.url().includes(url.split('?')[0]!)) { await page.goto(`${url}${url.includes('?') ? '&' : '?'}lang=${lang}`); await settleScreen(page); }
  }
  return found;
}

/** The screens the permanent test visits (one or two per app, the ones the owner's real window showed problems on). SWEEP_ALL=1 walks every screen. */
const KEY_SCREENS = [
  '/apps', '/profil', '/abonnement', '/installer', '/premiers-pas',
  '/a/accueil/accueil', '/a/ventes/devis', '/a/ventes/clients', '/a/crm/pipeline', '/a/comptabilite/tableau-de-bord',
  '/a/comptabilite/carnets', '/a/comptabilite/comptes-bancaires', '/a/comptabilite/factures', '/a/achats/demandes', '/a/inventaire/apercu',
  '/a/fabrication/ordres', '/a/documents/documents', '/a/projet/projets', '/a/marches/appels-offres', '/a/marches/echeances',
  '/a/verification/attente', '/a/chantiers/chantiers', '/a/contacts/contacts', '/a/employes/employes', '/a/pointage/appel',
  '/a/inbox/boite', '/a/poste/travail', '/a/paie/mois', '/a/parametres/general',
];

// Known, listed in the doc, not fixed yet (screen prefix -> kinds). Anything else must be clean.
const KNOWN: { prefix: string; kind: Kind }[] = [
  // Achats > Demandes de prix: the KPI block + list header push main 26 px past the window (FR) / 5 px (AR); not traced yet, see the doc.
  { prefix: '/a/achats/demandes', kind: 'doc-overflow' },
];

test.describe('desktop overflow sweep', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1000, 'desktop project only');
  test.setTimeout(1_500_000);

  test('every screen, FR and AR, stays inside 1280 x 631', async ({ page }) => {
    const screens = process.env.SWEEP_ONLY ? process.env.SWEEP_ONLY.split(",").map((s) => "/" + s.replace(/^\//, "")) : process.env.SWEEP_ALL ? await discover(page) : KEY_SCREENS;
    if (process.env.SWEEP_ALL) expect(screens.length).toBeGreaterThan(100);
    const all: Finding[] = [];
    for (const lang of ['fr', 'ar'] as const) {
      await open(page, '/apps', lang);
      for (const url of screens) all.push(...(await sweepScreen(page, url, lang)));
    }
    if (process.env.SWEEP_WRITE) {
      const dedup = new Map<string, Finding>();
      for (const f of all) dedup.set(`${f.screen}|${f.kind}|${f.element}|${f.lang}`, f);
      const rows = [...dedup.values()];
      const by = (k: Kind) => rows.filter((r) => r.kind === k).length;
      const md = [
        '# Desktop overflow sweep, 2026-12-10',
        '',
        `Window 1280 x 631 (Windows 150 %), Chrome. Company name "${LONG_COMPANY}", user "${LONG_USER}". ${screens.length} screens, French and Arabic, plus the dialogs opened from their "Nouveau / Créer / Ajouter" buttons.`,
        `Findings: ${by('doc-overflow')} page overflow, ${by('offscreen')} element past the window edge, ${by('dialog')} dialog outside the window, ${by('clipped')} clipped text (advice).`,
        '',
        '| Screen | Lang | Problem | Element | Detail |',
        '|---|---|---|---|---|',
        ...rows.map((r) => `| ${r.screen} | ${r.lang} | ${r.kind} | \`${r.element}\` | ${r.detail.replace(/\|/g, '/')} |`),
        '',
        '## Screens swept',
        '',
        ...screens.map((s) => `- ${s}`),
        '',
      ].join('\n');
      writeFileSync(path.resolve(process.cwd(), 'test-results/overflow-sweep.md'), md);
    }
    const hard = all.filter((f) => f.kind !== 'clipped' && !KNOWN.some((k) => f.screen.startsWith(k.prefix) && f.kind === k.kind));
    expect(hard.map((f) => `${f.lang} ${f.screen} ${f.kind} ${f.element} ${f.detail}`)).toEqual([]);
  });
});
