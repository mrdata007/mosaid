// Chaos test: gremlins.js clicks, types, fills and scrolls at random on each screen. A screen fails on an uncaught
// error, a console error (React logs there what an error card caught), an empty page or a frozen page. Made-up data only (session.ts).
//   npm run e2e:fuzz                      one or two screens per app, desktop and phone
//   FUZZ_ALL=1                            every screen of the menus
//   FUZZ_SCREENS=a/ventes/devis FUZZ_SEED=7   replay one screen with one seed (printed on failure)
//   FUZZ_LANG=ar, FUZZ_ACTIONS=1000, FUZZ_WORKERS=2
// The same seed gives the same choices; a screen that answers a little later can still change where a click lands.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { KEY_SCREENS, settleScreen } from '../screens';
import { SCREENS_FILE } from './list-screens';
import { ownerSession } from './session';

const GREMLINS = createRequire(import.meta.url).resolve('gremlins.js/dist/gremlins.min.js');
const SEED = Number(process.env.FUZZ_SEED ?? 1234);
const ACTIONS = Number(process.env.FUZZ_ACTIONS ?? 300);
const LANG = process.env.FUZZ_LANG ?? 'fr';
/** Each screen is attacked in rounds, back on the screen each time: a click on a link takes the gremlins elsewhere. */
const ROUNDS = 3;

const SCREENS = process.env.FUZZ_SCREENS
  ? process.env.FUZZ_SCREENS.split(',').map((s) => '/' + s.replace(/^\//, ''))
  : process.env.FUZZ_ALL && existsSync(SCREENS_FILE)
    ? (JSON.parse(readFileSync(SCREENS_FILE, 'utf8')) as string[])
    : KEY_SCREENS;

/** Runs in the page. `log` keeps the last actions, for the report of a failure. */
async function unleash({ seed, nb, touch }: { seed: number; nb: number; touch: boolean }) {
  // gremlins.js 2.2.0 has no types.
  const g = (window as unknown as { gremlins: any }).gremlins; // eslint-disable-line @typescript-eslint/no-explicit-any
  const random = new g.Chance(seed);
  const log: string[] = ((window as unknown as { __fuzz: string[] }).__fuzz = []);
  const note = (...parts: unknown[]) => {
    log.push(parts.map((p) => (p instanceof Element ? `<${p.tagName.toLowerCase()} ${(p.getAttribute('aria-label') ?? p.textContent ?? '').trim().slice(0, 40)}>` : String(p))).join(' '));
    if (log.length > 40) log.shift();
  };
  const logger = { log: note, info: note, warn: note, error: note };

  // Three clicks in four aim at something clickable; the rest land anywhere.
  const aim = () => {
    const anywhere = [random.natural({ max: innerWidth - 1 }), random.natural({ max: innerHeight - 1 })];
    if (random.bool({ likelihood: 25 })) return anywhere;
    const targets = [...document.querySelectorAll('button, a[href], [role], summary, label, input, select, td, th')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
    });
    if (!targets.length) return anywhere;
    const r = random.pickone(targets).getBoundingClientRect();
    return [Math.max(0, Math.min(innerWidth - 1, r.left + r.width / 2)), Math.max(0, Math.min(innerHeight - 1, r.top + r.height / 2))];
  };

  // The tool's own filler sends no event for a <select> and skips date, month, search and phone fields.
  const put = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string, event: string) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(event, { bubbles: true }));
    return value;
  };
  const day = () => `${random.pickone(['0001', '1999', '2026', '2027', '9999'])}-${random.pickone(['01', '02', '12'])}-${random.pickone(['01', '28', '31'])}`;
  const words = () => random.pickone(['0', '-1', '1,5', '1.5', '999999999999999', '1e9', "l'été", 'شركة', '😀', ' ', '%', "'\"<b>", 'x'.repeat(300), random.word()]);
  const extra = {
    'input[type="date"]': (el: HTMLInputElement) => put(el, day(), 'input'),
    'input[type="month"]': (el: HTMLInputElement) => put(el, day().slice(0, 7), 'input'),
    'input[type="search"], input[type="tel"], input[type="text"], input:not([type]), textarea': (el: HTMLInputElement) => put(el, words(), 'input'),
    select: (el: HTMLSelectElement) => (el.options.length ? put(el, random.pickone([...el.options]).value, 'change') : ''),
  };

  await g.createHorde({
    species: [
      g.species.clicker({ log: true, positionSelector: aim }),
      g.species.formFiller({ log: true, elementMapTypes: extra }),
      g.species.formFiller({ log: true }),
      g.species.typer({ log: true }),
      touch ? g.species.toucher({ log: true }) : g.species.scroller({ log: true }),
    ],
    mogwais: [g.mogwais.alert(), g.mogwais.gizmo({ maxErrors: 10 })],
    strategies: [g.strategies.distribution({ distribution: [0.5, 0.2, 0.1, 0.1, 0.1], delay: 15, nb })],
    logger,
    randomizer: random,
  }).unleash();
}

/** `null` when the page does not answer in time: it is frozen. */
const within = <T>(ms: number, work: Promise<T>) => Promise.race([work, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

for (const screen of SCREENS) {
  test(`gremlins ${screen}`, async ({ page, context, baseURL, isMobile }, info) => {
    test.setTimeout(90_000);
    const problems: string[] = [];
    let refused = 0;
    let round = 0;
    const report = (what: string) => problems.push(`[round ${round}, ${page.url().replace(baseURL!, '')}] ${what}`);
    page.on('pageerror', (e) => report(`Uncaught: ${e.message}\n${(e.stack ?? '').split('\n').slice(1, 5).join('\n')}`));
    page.on('crash', () => report('The browser page crashed'));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      // Random input is often refused by the server, and the made-up one lacks some answers. The browser logs both.
      if (m.text().startsWith('Failed to load resource') && m.location().url.includes('/v1/')) refused += 1;
      // A phone number or an e-mail pressed by a script: the browser refuses to open the other app.
      else if (!/^Not allowed to launch '(tel|mailto|sms):/.test(m.text())) report(`Console: ${m.text().slice(0, 600)}`);
    });
    await context.route((url) => /^https?:$/.test(url.protocol) && url.origin !== new URL(baseURL!).origin, (route) => route.abort());
    context.on('page', (popup) => void popup.close().catch(() => undefined));
    await page.addInitScript({ path: GREMLINS });
    await page.addInitScript(() => { window.print = () => undefined; });
    // Proof that a crash is seen (chaos.yml): the test must fail when this is on.
    if (process.env.FUZZ_PLANT) await page.addInitScript(() => { addEventListener('click', () => { throw new Error('planted crash'); }); });
    await ownerSession(page);

    for (round = 1; round <= ROUNDS; round++) {
      await page.goto(`${screen}${screen.includes('?') ? '&' : '?'}lang=${LANG}`);
      await settleScreen(page);
      // A click can load another page (sign out, language): the round ends there, the next one starts afresh.
      const attack = page.evaluate(unleash, { seed: SEED + round, nb: Math.ceil(ACTIONS / ROUNDS), touch: isMobile }).then(() => true, (e: Error) => {
        if (!/context was destroyed|navigation|Target (page|closed)/i.test(e.message)) report(`Gremlins stopped: ${e.message}`);
        return true;
      });
      if (!(await within(25_000, attack))) { report('The page is frozen'); break; }
      await page.waitForTimeout(300);
      const text = await within(5_000, page.evaluate(() => document.body.innerText.trim().length).catch(() => 1));
      if (text === null) { report('The page is frozen'); break; }
      if (!text) report('The page is empty');
      if (problems.length) break;
    }

    if (problems.length) {
      const last = await within(3_000, page.evaluate(() => (window as unknown as { __fuzz?: string[] }).__fuzz ?? []).catch(() => [] as string[]));
      await info.attach('last-actions', { body: (last ?? []).join('\n'), contentType: 'text/plain' });
    }
    expect(problems, `seed ${SEED}, ${refused} requests refused by the made-up server\n${problems.join('\n')}`).toEqual([]);
  });
}
