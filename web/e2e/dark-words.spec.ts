// Dark mode can be read (2026-12-22): eight screens kept a colour made for white paper (white words on a white card, black on
// black, the dark green of a pill on a dark row). Each one is opened in the built app, in light and in dark, and its words are
// measured on the colours painted behind them. Colours only: no baseline here. The planned activities are in
// activity-view-fit.spec.ts. With THEME_SHOTS=<folder> each screen is also saved there, to look at.
import { activitiesForRecord, bankAccountsList, cashForecastGet, planStatus, type CashForecast } from '@erp/contract';
import { expect, test, type Page } from './settled';
import { fullForm } from './full-form';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { CAP_IDS } from '../src/apps/capture/fixtures';
import { DEMO_ACTIVITY_TYPES } from '../src/apps/chatter-fixtures';
import { companyServer, DEMO_USER_ID, PLAN_ACTIVE } from '../src/apps/fixtures';
import { weekForecast } from '../src/apps/finance/fixtures';
import { faintWords } from './contrast';
import { defaultOps, FORM_QUOTES, mockApi, type MockOptions } from './mock-api';

const SHOTS = process.env.THEME_SHOTS;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const PERMISSIONS = [
  'sales.view', 'sales.manage', 'partners.view', 'partners.edit', 'purchases.view', 'payments.view', 'supplier_payments.view', 'cash.view', 'cash.manage',
  'bank.view', 'cash_forecast.manage', 'inbox.submit', 'inbox.view', 'inbox.process', 'expenses.view', 'expenses.draft', 'stock.view_movements',
];
const CAPTURE = { on: true, isOwner: true, canSubmit: true, canProcess: true };

const line = (n: number, direction: 'in' | 'out', label: string): CashForecast['lines'][number] => ({
  date: '2026-12-16', prudentDate: '2026-12-16', agreedDate: '2026-12-16', kind: direction === 'in' ? 'customer_invoice' : 'supplier_bill', direction,
  certainty: 'committed', estimate: false, amountCentimes: 450_000 * n, label, docRef: `FA-2026-004${n}`, category: null,
  refType: direction === 'in' ? 'invoice' : 'supplier_invoice', refId: uuid(8100 + n),
});
const forecast: CashForecast = { ...weekForecast('2026-12-15'), lines: [line(1, 'in', 'Résidences Atlas'), line(2, 'out', 'Bois du Nord')] };

const planned = (n: number, dueDate: string, dueState: 'overdue' | 'today' | 'planned') => {
  const type = DEMO_ACTIVITY_TYPES[n]!;
  return {
    id: uuid(8200 + n), activityTypeId: type.id, typeKey: type.key, typeName: type.name, typeIcon: null, summary: 'Relancer', note: '', dueDate, dueState,
    assignedUserId: DEMO_USER_ID, assignedName: 'Samir Démo', createdBy: DEMO_USER_ID, createdAt: '2026-12-10T09:00:00Z',
  };
};

interface Screen {
  name: string;
  path: string;
  /** What had to be made readable; at least one is on the screen. */
  words: string;
  own?: FixtureEntry[];
  capture?: MockOptions['capture'];
  /** Before the page is opened (a scan that has no picture). */
  prepare?: (page: Page) => Promise<void>;
  /** A saved document: its full form, behind the reading page. */
  full?: boolean;
  /** Once it is open (the card under the pointer). */
  act?: (page: Page) => Promise<void>;
}

const SCREENS: Screen[] = [
  {
    name: 'capture-chosen-card', path: '/a/capture/capturer', capture: CAPTURE, words: '.mo-cap-mode, .mo-cap-notice, .mo-cap-upload__eyebrow',
    act: async (page) => {
      await expect(page.locator('.mo-cap-mode[aria-pressed="true"]')).toHaveCount(1);
      await page.locator('.mo-cap-mode[aria-pressed="false"]').first().hover(); // the same pale wash under the pointer
    },
  },
  {
    name: 'capture-open-tab', path: `/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.receiptFuel}`, capture: CAPTURE,
    words: '.mo-cap-tab, .mo-cap-qitem, .mo-cap-pill, .mo-cap-viewer__stage',
    prepare: async (page) => {
      await page.route('**/v1/files/**', (r) => r.abort());
    },
    act: (page) => expect(page.locator('.mo-cap-viewer__stage .mo-cap-empty__body')).toBeVisible(),
  },
  {
    name: 'contacts-account-holder', path: '/a/contacts/comptes-bancaires', words: '.o-contact-accounts',
    own: [fixture(bankAccountsList, [{ id: uuid(8300), label: 'Compte principal', bankName: 'Banque Démo', ribLast4: '1234', isDefault: true, active: true }])],
  },
  { name: 'cash-forecast-amounts', path: '/a/comptabilite/tresorerie-previsionnelle', words: '.mo-cf-row', own: [fixture(cashForecastGet, forecast)] },
  { name: 'pivot-column-titles', path: '/a/ventes/devis?view=pivot', words: '.o-pivot__measure' },
  {
    name: 'record-activities', path: `/a/ventes/devis/${FORM_QUOTES.accepted}`, words: '.o-chatter__activity-main',
    // an accepted quote opens on its reading page; the activities are in the full form (desktop only, as this file)
    full: true,
    own: [fixture(activitiesForRecord, [planned(0, '2026-12-12', 'overdue'), planned(1, '2026-12-15', 'today'), planned(2, '2026-12-20', 'planned')])],
  },
];

for (const theme of ['light', 'dark'] as const) {
  test.describe(`words on their colours, ${theme}`, () => {
    test.use({ viewport: { width: 1280, height: 860 } });
    test.beforeEach(({}, info) => {
      test.skip(info.project.name !== 'desktop', 'a colour does not depend on the width: one project is enough');
    });

    for (const s of SCREENS) {
      test(`${s.name}: every word can be read`, async ({ page }) => {
        await page.clock.setFixedTime(new Date('2026-12-15T10:00:00Z'));
        await page.addInitScript((x) => localStorage.setItem('mosaid.v1.ui.theme', JSON.stringify(x)), theme);
        const own = [...companyServer({ cashForecast: true, permissions: PERMISSIONS }), fixture(planStatus, { ...PLAN_ACTIVE, tier: 'marches' }), ...(s.own ?? [])];
        // in place of the demo answers, not before them: two answers to one op are a queue
        const opts = { capture: s.capture };
        await mockApi(page, { ...opts, ops: [...own, ...defaultOps(opts).filter((e) => !own.some((o) => o.op.name === e.op.name))] });
        await s.prepare?.(page);
        await page.goto(s.path);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        if (s.full) {
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          await fullForm(page, false);
        }
        await expect(page.locator(s.words).first()).toBeVisible();
        await page.waitForLoadState('networkidle');
        await expect(page.locator('.o-state--loading')).toHaveCount(0);
        await page.locator(s.words).first().scrollIntoViewIfNeeded();
        await s.act?.(page);
        // the colour of a card under the pointer fades in (an animation that never ends is not waited for)
        await page.evaluate(() => Promise.all(document.getAnimations().map((a) => (a instanceof CSSTransition ? a.finished.catch(() => undefined) : undefined))));
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${s.name}-${theme}.png` });

        expect(await faintWords(page, s.words)).toEqual([]);
        expect(await faintWords(page, 'main', 3), 'anything else on the screen').toEqual([]);
      });
    }
  });
}
