// FW3 Phone and field screens, in the built app at 375 (one thumb) and 894 (tablet: desktop must not move), French and
// Arabic. Pointage: nothing covers Présent / ½ journée / Absent; a roll call saved with no network survives a reload and
// is sent once (same event id) when the network is back. Sur le chantier / Demander du matériel: no dead end for the
// owner in no team. Trial strip: one thin line, header + strip at most ~20 % of the height. Tap targets: 44 px on the
// list checkboxes; the assistant button never sits on the data. Baselines: ours only.
import { mePermissions, textChatStatus, voiceChatStatus } from '@erp/contract';
import { expect, test, type Page } from './settled';
import { fixture } from '../src/api/transport';
import { chantiersServer, ROLE_CODES } from '../src/apps/chantiers/fixtures';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, demoFixtures, demoPlan, planFixtures } from '../src/apps/fixtures';
import { pointageServer, POINTAGE_NOW, SITES } from '../src/apps/pointage/fixtures';
import { mockApi, signedIn } from './mock-api';

const LANGS = [
  { lang: 'fr', q: '' },
  { lang: 'ar', q: 'lang=ar' },
] as const;
/** The two widths of this group, set by the spec itself so it runs under the repo's normal config (desktop project only). */
const WIDTHS = [
  { name: 'w894', w: 894, h: 700, phone: false },
  { name: 'w375', w: 375, h: 812, phone: true },
] as const;

function useWidth(W: (typeof WIDTHS)[number]) {
  test.use({ viewport: { width: W.w, height: W.h }, deviceScaleFactor: 1, isMobile: W.phone, hasTouch: W.phone });
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'desktop', 'the widths are set here: one project is enough');
  });
}

const url = (path: string, q: string) => (q ? `${path}${path.includes('?') ? '&' : '?'}${q}` : path);

const CHIEF = ['attendance.draft', 'sites.view'];

/** The floating assistant button is drawn only when the assistant is on: the same two answers as the assistant spec. */
const ASSISTANT_ON = () => [
  fixture(voiceChatStatus, { available: true, on: true, isOwner: true, monthSecondsLeft: 3600, daySecondsLeft: 1200, busy: false, budgetBlocked: false }),
  fixture(textChatStatus, { available: true, on: true, allowed: true, budgetBlocked: false, inboxReaderAvailable: true }),
];

async function openPointage(page: Page, q: string, trial = false) {
  await page.clock.setFixedTime(new Date(POINTAGE_NOW));
  const ops = [...ASSISTANT_ON(), ...(trial ? planFixtures(demoPlan({ daysLeft: 12 })) : []), fixture(mePermissions, CHIEF), ...demoFixtures().filter((f) => f.op !== mePermissions), ...pointageServer().entries];
  const seen = await mockApi(page, { ops, routes: { ...signedIn } });
  await page.goto(url('/a/pointage/appel', q) + `${q ? '&' : '?'}site=${SITES.anfa.id}`);
  await expect(page.locator('li.o-pt-face').first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return seen;
}

/** Scroll each element into view, then say whether it is what sits on top at its centre. */
async function hits(page: Page, selector: string): Promise<boolean[]> {
  return page.evaluate((sel) => {
    const out: boolean[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      out.push(top !== null && el.contains(top));
    }
    return out;
  }, selector);
}

const box = async (page: Page, sel: string) => page.locator(sel).first().boundingBox();

for (const W of WIDTHS)
for (const { lang, q } of LANGS) {
  test.describe(`FW3 ${W.name} Pointage bar (${lang})`, () => {
    useWidth(W);
    test('nothing covers Présent / ½ journée / Absent; the bar and the assistant button keep apart', async ({ page }) => {
      await openPointage(page, q);
      // the first face needs no scrolling
      const first = await page.evaluate(() => {
        const out: boolean[] = [];
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('li.o-pt-face:first-child .o-pt-state'))) {
          const r = el.getBoundingClientRect();
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          out.push(top !== null && el.contains(top));
        }
        return out;
      });
      expect(first).toEqual([true, true, true]);
      // every status button of every face can be hit once it is scrolled to
      const all = await hits(page, '.o-pt-state');
      expect(all.length).toBeGreaterThanOrEqual(15);
      expect(all.every(Boolean)).toBe(true);
      // the last face at the end of the scroll sits above the bar, never under it
      const bar = (await box(page, '.o-pt-bar'))!;
      const lastBtn = (await page.locator('.o-pt-state').last().boundingBox())!;
      expect(lastBtn.y + lastBtn.height).toBeLessThanOrEqual(bar.y + 1);
      // the bar keeps the phone's home-bar room (the value is 12 px here: no inset in the test browser)
      expect(await page.locator('.o-pt-bar').evaluate((el) => parseFloat(getComputedStyle(el).paddingBlockEnd))).toBeGreaterThanOrEqual(12);
      if (W.phone) {
        // UX-04: floating Mosaid IA FAB is hidden on phone while Pointage's sticky footer bar is present.
        await expect(page.locator('.mo-asst-fab')).toBeHidden();
      }
      await expect(page).toHaveScreenshot(`pointage-bar-${W.name}-${lang}.png`);
    });
  });

  test.describe(`FW3 ${W.name} offline roll call (${lang})`, () => {
    useWidth(W);
    test('a tap made with no network survives a reload and is sent once, with the same event id', async ({ page }) => {
      await openPointage(page, q);
      const attempts: { clientEventId: string; aborted: boolean }[] = [];
      let down = true;
      await page.route(
        (u) => u.pathname === '/v1/op/attendance.sheet_save',
        async (route) => {
          const body = route.request().postDataJSON() as { clientEventId: string };
          attempts.push({ clientEventId: body.clientEventId, aborted: down });
          if (down) await route.abort('internetdisconnected');
          else await route.fallback();
        },
      );
      const ahmed = page.locator('li.o-pt-face').first();
      await ahmed.locator('.o-pt-state[data-s="absent"]').click();
      await page.locator('.o-pt-bar__buttons .o-btn--secondary').click();
      await expect(page.locator('.o-pt-bar .o-pt-refusal')).toBeVisible();
      await expect(page.locator('.o-pt-bar .o-pt-refusal')).not.toContainText(lang === 'fr' ? "Rien n'est perdu" : 'لم يضع');
      await expect(page.locator('.o-pt-outbox')).toBeVisible();
      // a dropped request carrying a clientEventId is sent once more, quietly, with the same id (api/client.ts
      // replaySafe); when that fails too the outbox keeps the tap
      expect(attempts).toHaveLength(2);
      expect(attempts[1]!.clientEventId).toBe(attempts[0]!.clientEventId);
      const firstId = attempts[0]!.clientEventId;
      // reload: the tap is still there (kept on the phone), still waiting
      await page.reload();
      await expect(page.locator('li.o-pt-face').first()).toBeVisible();
      await expect(page.locator('.o-pt-outbox')).toBeVisible();
      await expect(page.locator('li.o-pt-face').first()).toHaveAttribute('data-state', 'absent');
      // the send on opening failed again (still down): the entry is kept
      await expect.poll(() => attempts.length).toBeGreaterThanOrEqual(2);
      expect(attempts.every((a) => a.aborted)).toBe(true);
      expect(new Set(attempts.map((a) => a.clientEventId)).size).toBe(1);
      expect(await page.evaluate(() => localStorage.getItem('mosaid.v1.pointage.outbox'))).toContain(firstId);
      // the network is back: sent once, same id, chip gone
      down = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect(page.locator('.o-pt-outbox')).toHaveCount(0);
      const sent = attempts.filter((a) => !a.aborted);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.clientEventId).toBe(firstId);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mosaid.v1.pointage.outbox') ?? '[]'))).toEqual([]);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.waitForTimeout(300);
      expect(attempts.filter((a) => !a.aborted)).toHaveLength(1);
    });
  });

  test.describe(`FW3 ${W.name} header and trial strip (${lang})`, () => {
    useWidth(W);
    test('the strip is one thin line and header + strip stay under about 20 % of the height', async ({ page }) => {
      await openPointage(page, q, true);
      const strip = (await box(page, '.o-plan-strip'))!;
      const nav = (await box(page, '.design-path'))!; // the header is the title row + the path row
      const vh = page.viewportSize()!.height;
      if (W.phone) {
        expect(strip.height).toBeLessThanOrEqual(36);
        // its link and its cross keep a 44 px tap area even though the line is thin
        for (const b of await page.locator('.o-plan-strip a, .o-plan-strip button').all()) {
          const r = (await b.boundingBox())!;
          expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(44);
        }
        expect(nav.y + nav.height).toBeLessThanOrEqual(vh * 0.2);
        // the work starts in the top half: the first face is visible above the 45 % line
        const face = (await page.locator('li.o-pt-face').first().boundingBox())!;
        expect(face.y).toBeLessThan(vh * 0.45);
      } else {
        expect(strip.height).toBeLessThanOrEqual(64); // tablet: the strip keeps its desktop look
      }
      await expect(page).toHaveScreenshot(`header-strip-${W.name}-${lang}.png`, { clip: { x: 0, y: 0, width: page.viewportSize()!.width, height: 260 } });
    });
  });

  test.describe(`FW3 ${W.name} Sur le chantier, no dead end (${lang})`, () => {
    useWidth(W);
    for (const path of ['/a/chantiers/terrain', '/a/chantiers/demande']) {
      test(`${path}: the owner in no team picks a site`, async ({ page }) => {
        const codes = ROLE_CODES.owner;
        await mockApi(page, { ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...chantiersServer({ codes, noTeam: true }).entries, ...chatterServer({ items: [] }).entries] });
        await page.goto(url(path, q));
        await expect(page.locator('.o-cw-site').first()).toBeVisible();
        await expect(page.locator('.o-cw-site')).toHaveCount(2);
        await expect(page.locator('.o-cw-phone__body .o-state--empty')).toHaveCount(0);
        await page.locator('.o-cw-site').first().click();
        await expect(page).toHaveURL(/\?p=/);
        await expect(page.locator('.o-cw-home, .o-cw-request').first()).toBeVisible();
      });
    }

    test('a chief in no team reads the why and who to ask (nothing invented)', async ({ page }) => {
      const codes = ROLE_CODES.chef;
      await mockApi(page, { ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...chantiersServer({ codes, noTeam: true }).entries, ...chatterServer({ items: [] }).entries] });
      await page.goto(url('/a/chantiers/demande', q));
      await expect(page.locator('.o-cw-phone__body .o-state--empty')).toBeVisible();
      await expect(page.locator('.o-cw-site')).toHaveCount(0);
    });
  });
}

for (const W of WIDTHS)
test.describe(`FW3 ${W.name} tap targets and the assistant button`, () => {
  useWidth(W);
  test('list checkboxes have a 44 px tap area; the assistant button never sits on the last row', async ({ page }) => {
    await mockApi(page, { first: ASSISTANT_ON() });
    await page.goto('/a/comptabilite/factures');
    await expect(page.locator('input.o-check').first()).toBeVisible();
    const selects = await page.locator('.o-list__select').evaluateAll((els) => els.map((e) => ({ w: e.getBoundingClientRect().width, h: e.getBoundingClientRect().height })));
    expect(selects.length).toBeGreaterThan(2);
    if (W.phone) for (const s of selects) expect(Math.min(s.w, s.h)).toBeGreaterThanOrEqual(44);
    // the tap area is the whole 44 px label: a tap at its far corner ticks the 14 px box
    if (W.phone) {
      const label = page.locator('tbody .o-list__select').first();
      const r = (await label.boundingBox())!;
      await page.touchscreen.tap(r.x + 3, r.y + 3);
      await expect(label.locator('input')).toBeChecked();
    }
    // at the end of the list the last row is clear of the assistant button
    await page.locator('.o-content').first().evaluate((el) => (el.scrollTop = el.scrollHeight));
    if (W.phone) {
      // A-07: the header launcher only, nothing floats over the list
      await expect(page.locator('.mo-asst-fab')).toBeHidden();
      await expect(page.locator('.design-header .o-assistant-shortcut')).toBeVisible();
    } else {
      await expect(page.locator('.mo-asst-fab')).toBeVisible();
      const fab = (await box(page, '.mo-asst-fab'))!;
      const lastRow = (await page.locator('tbody tr').last().boundingBox())!;
      expect(lastRow.y + lastRow.height).toBeLessThanOrEqual(fab.y + 1);
    }
  });
});
