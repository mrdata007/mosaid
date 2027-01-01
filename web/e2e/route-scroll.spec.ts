// Customer routes from the same registry as the menu. Include the entry points
// exercised by the screenshot specs that aren't menu items (create, settings and shell).
import { scrollFixtures } from './route-scroll-fixtures';
import { sectionHref, SETTINGS_SECTION_IDS } from '../src/apps/parametres/sections';
import { APPS, type MenuNode } from '../src/apps/registry';
import { expect, test, type Page } from './settled';

function replicas(nodes: MenuNode[]): string[] {
  return nodes.flatMap(node => node.replicaOnly && node.action ? [node.action] : replicas(node.children ?? []));
}
const actions = APPS.flatMap(app => {
  const stubs = new Set(replicas(app.menu));
  return Object.entries(app.actions)
    .filter(([id, action]) => !action.replicaOnly && !stubs.has(id))
    .map(([id]) => `/a/${app.id}/${id}`);
});
const create = [
  'achats/demandes', 'achats/fournisseurs', 'comptabilite/factures-fournisseurs', 'comptabilite/factures',
  'comptabilite/fournisseurs', 'comptabilite/remises', 'fabrication/ordres', 'inventaire/ajustements',
  'inventaire/config-emplacements', 'inventaire/interne', 'inventaire/produits', 'inventaire/rebut',
  'inventaire/receptions', 'parametres/roles', 'projet/projets', 'projet/taches', 'ventes/categories-udm',
  'ventes/clients', 'ventes/devis', 'ventes/produits', 'contacts/contacts',
].map(path => `/a/${path}/new`);
const paths = [...new Set([
  ...actions, ...create,
  '/a/chantiers/chantiers?new=1', '/a/projet/projets?new=1',
  ...SETTINGS_SECTION_IDS.map(sectionHref),
  '/abonnement', '/apps', '/installer', '/premiers-pas', '/premiers-pas/activer', '/profil',
])];

async function open(page: Page, path: string) {
  if (page.url() === 'about:blank') {
    await page.goto(path, { waitUntil: 'domcontentloaded' });
  } else {
    // Use a new history entry so the real router, suspense and scroll keeper run on
    // each navigation. Keep the session and downloaded chunks for the whole group.
    await page.evaluate(to => {
      const old = document.querySelector('.mo-route-content');
      const changed = new URL(to, location.origin).pathname !== location.pathname;
      history.pushState({ idx: (history.state?.idx ?? 0) + 1, key: to }, '', to);
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
      if (!old || !changed) return;
      return new Promise<void>(resolve => {
        const observer = new MutationObserver(() => {
          if (!old.isConnected || old.hasAttribute('data-enter')) {
            observer.disconnect();
            resolve();
          }
        });
        observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-enter'] });
      });
    }, path);
  }
  await page.waitForFunction(() => document.querySelector<HTMLElement>('main')?.innerText.trim() &&
    !document.querySelector('main[aria-busy=true], main .o-state--loading, main [aria-busy=true]'), undefined, { timeout: 15_000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
}

// scrollIntoView also scrolls overflow:hidden ancestors. That would mask the
// original failure. Move only surfaces that the user can scroll, then hit test.
async function reachEnd() {
  const shown = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    // A stacked table keeps a clipped, one-pixel header for screen readers.
    const head = el.closest('thead');
    if (head && head.clientHeight <= 1 && getComputedStyle(head).clipPath !== 'none') return false;
    return rect.height > 1 && rect.width > 1 && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };
  const modal = [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"], dialog[open]')].filter(shown).at(-1);
  const root = modal ?? document.querySelector<HTMLElement>('main')!;
  const visible = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)].filter(shown);
  const controls = visible('button, a[href], input, select, textarea, summary, [role=button], [role=tab], [role=link], tr[tabindex="0"]')
    .filter(el => !el.matches(':disabled, [aria-disabled=true], [inert] *'));
  const targets = new Set<HTMLElement>();
  const last = controls.at(-1);
  if (last) targets.add(last);
  // In a two-column form the first column can end lower. Check that field too,
  // even if the last DOM control is in a pinned action bar.
  const body = controls.filter(el => !el.closest('.o-cp, .o-dialog__footer'));
  const bottom = (el: HTMLElement) => el.getBoundingClientRect().bottom;
  const lowest = body.sort((a, b) => bottom(a) - bottom(b)).at(-1);
  if (lowest) targets.add(lowest);
  if (!lowest || root.querySelector('.o-graph')) {
    const content = visible('h1, h2, p, li, td, .o-graph strong, .o-state, .o-pj-bars__count').at(-1);
    if (content) targets.add(content);
  }

  const failures: string[] = [];
  const scrollable = /^(auto|scroll|overlay)$/;
  for (const target of targets) {
    // Nested tables and lazy cards can change the scroll range after a frame.
    for (let pass = 0; pass < 2; pass++) {
      for (let parent = target.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        const doc = parent === document.scrollingElement;
        const box = parent.getBoundingClientRect();
        const rect = target.getBoundingClientRect();
        const left = doc || scrollable.test(style.overflowX) ? rect.left + rect.width / 2 - box.left - parent.clientWidth / 2 : 0;
        const top = doc || scrollable.test(style.overflowY) ? rect.bottom - box.top - parent.clientHeight + 4 : 0;
        if (left || top) parent.scrollBy({ left, top, behavior: 'instant' });
      }
      await new Promise(requestAnimationFrame);
    }
    const rect = target.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!target.contains(hit) && hit?.closest('label')?.control !== target) {
      const name = target.innerText.trim().slice(0, 32) || target.className;
      failures.push(`${name} at ${Math.round(rect.x)},${Math.round(rect.y)} covered by ${hit?.className || hit?.tagName || 'viewport'}`);
    }
  }
  return { count: targets.size, failures };
}

const redirects = new Map([
  ['/a/crm/clients', '/a/ventes/clients'],
  ['/a/crm/mes-devis', '/a/ventes/devis'],
]);

test.describe.configure({ mode: 'parallel', timeout: 150_000 });
test.use({ reducedMotion: 'reduce' });
test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 844, height: 390 } : { width: 1280, height: 600 });
  await scrollFixtures(page);
});

// Both Playwright projects run the same registered routes, ten per isolated TEST session.
for (let i = 0; i < paths.length; i += 10) {
  const group = paths.slice(i, i + 10);
  test('reach end · ' + group[0], async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (response.status() >= 400) errors.push(new URL(response.url()).pathname);
    });
    for (const path of group) {
      await test.step(path, async () => {
        await open(page, path);
        const actual = new URL(page.url());
        const expected = new URL(redirects.get(path) ?? path, actual.origin);
        expect(actual.pathname).toBe(expected.pathname);
        const section = expected.searchParams.get('section');
        if (section) {
          await expect(page.locator('main .mo-setnav__item[aria-current="page"]')).toHaveAttribute('href', path);
        }
        await expect(page.locator('main .o-state--error, [data-not-found], [data-no-access]')).toHaveCount(0);
        if (path === '/a/inventaire/stock') {
          // Device enumeration can finish after the rows. Wait for the actual toolbar
          // (scanner or install hint) so its height is included in the hit test.
          await expect(page.locator('.o-stock-scan :is(.o-scan__open, [data-phone-hint])')).toBeVisible();
        }
        const result = await page.evaluate(reachEnd);
        expect(result.count, path).toBeGreaterThan(0);
        expect(result.failures, path).toEqual([]);
        expect(errors, path).toEqual([]);
      });
    }
  });
}

test('Nouvel employé · wheel reaches the final field without moving Save', async ({ page }) => {
  // short enough that the form scrolls with 36 px controls too
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 480 });
  await open(page, '/a/employes/nouveau');
  const view = page.locator('.o-employee-new');
  const content = view.locator('.o-content');
  const save = view.locator('.o-cp .o-btn--primary');
  const top = await save.evaluate(button => button.getBoundingClientRect().top);
  await content.hover();
  await page.mouse.wheel(0, 900);
  await expect.poll(() => content.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(view.locator('select')).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  expect(await save.evaluate(button => button.getBoundingClientRect().top)).toBe(top);
  expect(await page.locator('main.o-action-manager').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
});

test('CRM · scroll a tall dialog while keeping its actions in reach', async ({ page }) => {
  await open(page, '/a/crm/etapes');
  await page.locator('.o-crm-page .o-cp .o-btn--primary').click();
  const dialog = page.getByRole('dialog');
  const content = dialog.locator('.o-dialog__body');
  await content.hover();
  await page.mouse.wheel(0, 900);
  await expect(content.locator('p').last()).toBeInViewport({ ratio: 1 });
  const cancel = dialog.locator('.o-dialog__footer button').last();
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await cancel.click();
  await expect(dialog).toHaveCount(0);
});

test('Calendar · the last action stays reachable on a short screen in Arabic', async ({ page }) => {
  await open(page, '/a/ventes/devis/new?lang=ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.locator('.o-date__btn:enabled').first().click();
  const dialog = page.locator('.o-date__pop');
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await dialog.hover();
  await page.mouse.wheel(0, 800);
  await expect(dialog.locator('.o-date__today')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
