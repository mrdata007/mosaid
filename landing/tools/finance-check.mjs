// Run against node landing/tools/serve.mjs 4322, with an optional output directory for the sequence.
// node landing/tools/finance-check.mjs http://127.0.0.1:4322 landing/.ref/finance
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test');
const site = new URL(process.argv[2] || 'http://127.0.0.1:4322');
assert.ok(['127.0.0.1', 'localhost'].includes(site.hostname));
assert.ok(gzipSync(readFileSync(new URL('../finance.js', import.meta.url))).length < 8192);
const shots = process.argv[3];
if (shots) mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
const ids = ['week', 'invoice', 'cheque', 'curve'];
const waitFor = (page, key) => page.locator('#mf-' + key).waitFor({ state: 'visible' });
const open = async (file, width, js = true, motion = 'reduce') => {
  const page = await browser.newPage({ viewport: { width, height: 844 }, javaScriptEnabled: js, reducedMotion: motion });
  await page.route('**/*', route => new URL(route.request().url()).origin === site.origin ? route.continue() : route.abort());
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(new URL(file, site).href, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.evaluate(() => document.fonts.ready);
  const refuse = page.locator('.ck .btn--ghost').first();
  if (await refuse.isVisible()) await refuse.click();
  return page;
};

async function checkLayout(page, lang) {
  const home = lang === 'fr' ? 'mosaid-finance.html' : 'ar-mosaid-finance.html';
  assert.equal(await page.locator('.mf-actions .btn').getAttribute('href'), lang === 'fr' ? 'inscription/' : 'inscription/ar.html');
  assert.equal(await page.locator(`#mega-produit a[href="${home}"], #mpanel a[href="${home}"]`).count(), 2);
  await waitFor(page, 'curve');
  const widths = [360, 390, 480, 520, 768, 1024, 1280, 1440];
  if (lang === 'ar') widths.unshift(320);
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    const { overflow, running, hidden } = await page.locator('.mf-demo').evaluate(el => ({
      overflow: Math.max(document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth,
        ...[...el.querySelectorAll('.mf-scene, .mf-slips li, .mf-bills li, .mf-totals li, .mf-timeline li')].map(n => n.scrollWidth - n.clientWidth)),
      running: el.getAnimations({ subtree: true }).length,
      hidden: getComputedStyle(el.querySelector('.mf-toggle')).visibility,
    }));
    assert.ok(overflow <= 1, `${page.url()} ${width}px overflow ${overflow}px`);
    assert.equal(running, 0);
    assert.equal(hidden, 'hidden');
    if (lang === 'ar') {
      const geometry = await page.locator('#mosaid-finance').evaluate(section => {
        const get = selector => section.querySelector(selector);
        const stage = get('.mf-stage');
        const edge = stage.getBoundingClientRect().bottom - parseFloat(getComputedStyle(stage, '::before').bottom);
        const source = get('.mf-sources a span');
        return {
          clear: get('.mf-example').getBoundingClientRect().top - edge,
          source: source.offsetHeight <= parseFloat(getComputedStyle(source).lineHeight) * 1.5,
          tabs: get('.mf-tabs').scrollWidth - get('.mf-tabs').clientWidth,
          weeks: [...section.querySelectorAll('.mf-ticks span')].map(s => s.getBoundingClientRect().x),
        };
      });
      assert.ok(geometry.clear >= 4, `Arabic caption overlaps the mosaic at ${width}px`);
      assert.ok(geometry.source, `Arabic citation split at ${width}px`);
      assert.ok(geometry.tabs <= 1, `Arabic tab strip overflow at ${width}px`);
      assert.ok(geometry.weeks.every((x, i, xs) => !i || x < xs[i - 1]));
    }
  }
  assert.equal(await page.locator('.mf-example').count(), 1);
  assert.equal(await page.locator('.mf-demo .mf-example').count(), 0);
  assert.equal(await page.locator('#mf-curve .mf-slips li').count(), 3);
  assert.equal(await page.locator('.mf-brand small').textContent(), 'Beta');
  assert.equal(await page.locator('#mf-title').textContent(), lang === 'ar' ? 'مديرك المالي في جيبك.' : 'Votre directeur financier, dans votre poche.');
  assert.match(await page.locator('.mf-trough strong').innerText(), lang === 'ar' ? /−4\s600\sدرهم/ : /−4\s600\sDH/);
  if (lang === 'ar') {
    assert.equal(await page.locator('#mt-invoice').textContent(), 'مستحقات الزبناء');
    assert.equal(await page.locator('#mt-invoice').getAttribute('aria-label'), 'مستحقات الزبناء');
    assert.equal(await page.locator('.mf-actions .btn').textContent(), 'أنشئ حسابي');
    assert.deepEqual(await page.locator('a[href="ar-mosaid-finance.html"] small').allTextContents(), ['Beta', 'Beta']);
    assert.deepEqual(await page.locator('.mf-ticks span').allTextContents(), Array.from({ length: 13 }, (_, i) => String(i + 1)));
    assert.deepEqual((await page.locator('.mf-slips strong').allTextContents()).map(s => s.replace(/\s/g, ' ')),
      ['14 000 درهم', '+7 200 درهم', '−25 800 درهم']);
    assert.equal(await page.locator('.mf-demo .mf-amount').count(), 16);
    assert.doesNotMatch(await page.locator('.mf-demo').textContent(), /DH|[٠-٩۰-۹]/);
  }
}

async function sequence(page, lang) {
  const demo = page.locator('.mf-demo');
  const tabs = demo.getByRole('tab');
  const control = demo.locator('.mf-toggle');
  const timer = demo.locator('.mf-progress');
  const state = () => timer.evaluate(el => el.getAnimations()[0]?.playState);
  await waitFor(page, 'week');
  if (lang === 'ar') {
    assert.equal(await demo.locator('.mf-wheel').count(), 4);
    assert.doesNotMatch(await demo.textContent(), /DH|[٠-٩۰-۹]/);
    assert.equal((await demo.locator('.mf-totals').textContent()).match(/درهم/g)?.length, 4);
  }
  await page.waitForFunction(() => document.querySelector('.mf-progress').getAnimations()[0]?.playState === 'paused');
  await demo.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('.mf-progress').getAnimations()[0]?.playState === 'running');
  await control.click();
  assert.equal(await state(), 'paused');
  await control.click();
  assert.equal(await state(), 'running');
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForFunction(() => document.querySelector('.mf-progress').getAnimations()[0]?.playState === 'paused');
  await demo.scrollIntoViewIfNeeded();
  const height = () => demo.evaluate(el => el.offsetHeight);
  const initial = await height();
  // Finish each clock in turn instead of using fragile wall-clock sleeps on CI.
  for (const id of ids) {
    await waitFor(page, id);
    assert.equal(await height(), initial);
    await timer.evaluate(el => el.getAnimations()[0].finish());
  }
  await demo.locator('[data-mode="repeat"]').waitFor();
  await control.click();
  await waitFor(page, 'week');
  if (shots) {
    const frames = [[0, 1950], [1, 1100], [1, 2300], [2, 1280], [2, 3100], [3, 1800], [3, 4000]];
    for (const [n, [index, time]] of frames.entries()) {
      await tabs.nth(index).click();
      await demo.evaluate((el, t) => {
        for (const a of el.getAnimations({ subtree: true })) { a.pause(); a.currentTime = t; }
      }, time);
      await page.locator('.mf-stage').screenshot({ path: join(shots, `${lang}-${n + 1}-${ids[index]}.png`) });
    }
  }
  await tabs.first().click();
  await tabs.first().press(lang === 'ar' ? 'ArrowLeft' : 'ArrowRight');
  await waitFor(page, 'invoice');
  await tabs.nth(1).press('End');
  await waitFor(page, 'curve');
  await tabs.last().press('Home');
  await waitFor(page, 'week');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await waitFor(page, 'curve');
  await tabs.first().click();
  assert.equal(await demo.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
  await page.close();
}

try {
  for (const lang of ['fr', 'ar']) {
    const home = lang === 'fr' ? 'index.html' : 'ar.html';
    const detail = lang === 'fr' ? 'mosaid-finance.html' : 'ar-mosaid-finance.html';
    for (const file of [home, detail]) {
      const page = await open(file, 390);
      await checkLayout(page, lang);
      if (file === home) assert.equal(await page.locator('.mf-more').getAttribute('href'), detail);
      await page.close();
      const plain = await open(file, 390, false);
      await waitFor(plain, 'curve');
      for (const id of ids) {
        await plain.locator('#mt-' + id).click();
        await waitFor(plain, id);
      }
      await plain.close();
    }
    await sequence(await open(home, 1440, true, 'no-preference'), lang);
    console.log(lang, 'home and detail, widths, no JS, motion, pause, keyboard and links passed');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
