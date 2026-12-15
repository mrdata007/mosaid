import { moneyDirectorAccess, moneyFinanceWeekly, moneyFinanceWeeklyRows, moneyReceivables, moneySetWeeklyEmail, moneyWeeklyEmail, type WeeklyMoneyKey, type WeeklyMoneyRow } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { accueilServer, OWNER } from '../src/apps/accueil/fixtures';
import { mockApi } from './mock-api';
import { openFinancePage } from './finance-menu';
import { expect, test, type Locator } from './settled';

function row(n: number, source: WeeklyMoneyRow['source'], reference: string, status: string, centimes: string, dueDate: string): WeeklyMoneyRow {
  return {
    id: `00000000-0000-4000-8000-00000000000${n}`, source, reference, status, centimes, dueDate,
    party: source === 'invoice' ? 'Résidences Atlas et Aménagement du Littoral SARL' : 'شركة الأطلس',
  };
}

const proof: Record<WeeklyMoneyKey, WeeklyMoneyRow[]> = {
  late: [row(1, 'invoice', 'FA-21', 'posted', '19999', '2026-10-28'), row(2, 'invoice', 'FA-22', 'posted', '59996', '2026-10-29')],
  bills: [row(3, 'bill', 'FR-25', 'confirmed', '40004', '2026-12-14'), row(4, 'bill', 'FR-26', 'confirmed', '60006', '2026-12-20')],
  incoming: [row(5, 'payment', 'CH-35', 'recorded', '30003', '2026-12-16'), row(6, 'payment', 'LCN-36', 'deposited', '70008', '2026-12-17')],
  outgoing: [row(7, 'payment', 'LCN-47', 'recorded', '88009', '2026-12-16'), row(8, 'issued', 'LCN-48', 'given', '11992', '2026-12-19')],
};

async function fits(card: Locator) {
  const dimensions = await card.locator('button, label').evaluateAll(nodes => nodes.map(el => {
    const { width, height } = el.getBoundingClientRect();
    return Math.min(width, height);
  }));
  expect(Math.min(...dimensions)).toBeGreaterThanOrEqual(44);
  const overflow = await card.evaluate(el => Math.max(
    document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth,
    ...Array.from(document.querySelectorAll('.o-finance, .o-finance-page, .o-finance-support'), node => node.scrollWidth - node.clientWidth),
    ...Array.from(el.querySelectorAll('button, label, li, li > div'), node => node.scrollWidth - node.clientWidth),
  ));
  expect(overflow).toBeLessThanOrEqual(1);
}

// Parse rendered amounts independently of the application's formatter.
function cents(text: string) {
  expect(text).toMatch(/^[0-9]{1,3}(?:\s[0-9]{3})*,[0-9]{2}\sDH$/);
  return BigInt(text.replace(/\D/g, ''));
}

for (const lang of ['fr', 'ar'] as const) {
  test(`Weekly brief, proof totals and personal email consent · ${lang}`, async ({ page, isMobile }, testInfo) => {
    await page.clock.setFixedTime(new Date('2026-12-16T10:00:00Z'));
    let subscribed = false;
    const preference = () => ({ state: subscribed ? 'on' as const : 'off' as const });
    const facts = [
      { key: 'late', count: 1, centimes: '79995', revision: 'r1' },
      { key: 'bills', count: 2, centimes: '100010', revision: 'r2' },
      { key: 'incoming', count: 2, centimes: '100011', revision: 'r3' },
      { key: 'outgoing', count: 2, centimes: '100001', revision: 'r4' },
    ] as const;
    const seen = await mockApi(page, {
      permissions: OWNER,
      first: [
        ...accueilServer(OWNER).filter(({ op }) => op !== moneyDirectorAccess && op !== moneyFinanceWeekly && op !== moneyWeeklyEmail),
        fixture(moneyDirectorAccess, { enabled: true, weekly: true, receivables: true, exposure: true, cash: true, owner: true }),
        fixture(moneyFinanceWeekly, { state: 'ready', today: '2026-12-16', monday: '2026-12-14', facts: [...facts] }),
        fixture(moneyFinanceWeeklyRows, ({ key }) => ({ stale: false, nextCursor: null, rows: proof[key] })),
        fixture(moneyReceivables, { state: 'empty', today: '2026-12-16', totalCentimes: null, count: 0, rows: [], next: null }),
        fixture(moneyWeeklyEmail, preference),
        fixture(moneySetWeeklyEmail, ({ enabled }) => { subscribed = enabled; return preference(); }),
      ],
    });
    const activate = (el: Locator) => isMobile ? el.tap() : el.click();
    const beta = lang === 'ar' ? 'تجريبي' : 'Bêta';
    async function checkName(container: Locator) {
      await expect(container).toContainText('Mosaid Finance');
      const badge = container.locator('.o-finance-beta');
      await expect(badge).toBeVisible();
      await expect(badge).toHaveText(beta);
    }
    await page.goto(`/apps?lang=${lang}`);
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    const tile = page.locator('.o-app[href="/a/finance/resume"]');
    await checkName(tile.locator('.o-app__caption'));
    await activate(tile);
    await expect(page).toHaveURL(/\/a\/finance\/resume(?:\?|$)/);
    await checkName(page.locator('.design-heading'));
    const menu = page.locator('.o-navbar__burger');
    if (await menu.isVisible()) {
      const toggle = menu.locator('button[aria-expanded]');
      await activate(toggle);
      await checkName(menu.locator('.o-menu__header'));
      await page.keyboard.press('Escape');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    } else {
      const title = page.locator('.design-path .o-menu__header:visible');
      await checkName(title);
      await page.evaluate(() => document.fonts.ready);
      const textTop = (item: Locator) => item.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().top;
      });
      const link = page.locator('.design-path .o-navbar__sections a[aria-current="page"]:visible');
      expect(Math.abs(await textTop(title.locator('bdi')) - await textTop(link))).toBeLessThanOrEqual(1);
    }
    const support = page.locator('.o-finance-support a');
    await expect(support).toBeVisible();
    await expect(support).toHaveAttribute('href', /^(?:https:\/\/wa\.me\/\d{8,15}|mailto:contact@mosaid\.ma\?subject=Mosaid%20Finance)$/);
    const card = page.getByRole('region', { name: lang === 'ar' ? 'أموالك هذا الأسبوع' : 'Votre argent cette semaine' });
    await expect(card).toContainText('14/12/2026 – 20/12/2026');
    const consent = card.getByRole('checkbox', { name: lang === 'ar' ? /تلقي رابط/ : /Recevoir le lien/ });
    await expect(consent).toBeVisible();
    await expect(consent).not.toBeChecked();
    await page.evaluate(() => document.fonts.ready);
    const buttons = card.locator('button[aria-expanded]');
    await expect(buttons).toHaveCount(4);
    await fits(card);
    await page.screenshot({ path: testInfo.outputPath(`overview-${lang}.png`), scale: 'css', animations: 'disabled' });
    for (const [index, fact] of facts.entries()) {
      const button = buttons.nth(index);
      await activate(button);
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      const items = card.getByRole('listitem');
      await expect(items).toHaveCount(2);
      await expect(items.locator('strong')).toHaveText(proof[fact.key].map(r => r.reference));
      const amounts = (await items.locator(':scope > bdi[dir=ltr]').allTextContents()).map(cents);
      expect(amounts).toEqual(proof[fact.key].map(r => BigInt(r.centimes)));
      const total = cents(await button.locator('bdi[dir=ltr]').innerText());
      expect(total).toEqual(BigInt(fact.centimes));
      expect(amounts.reduce((a, b) => a + b, 0n)).toEqual(total);
      await expect(card).not.toContainText(/[٠-٩۰-۹]/);
      await fits(card);
      if (index === 0) await card.locator('div:has(> button[aria-expanded="true"])').screenshot({ path: testInfo.outputPath('proof.png'), scale: 'css' });
    }
    await activate(buttons.last());
    await expect(card.getByRole('list')).toHaveCount(0);
    for (const enabled of [true, false]) {
      await activate(card.locator('label'));
      await expect(consent).toBeChecked({ checked: enabled });
      await expect(consent).toBeEnabled();
      if (enabled) await card.screenshot({ path: testInfo.outputPath('consent.png'), scale: 'css' });
    }
    const calls = (op: string) => seen.filter(r => r.path === `/v1/op/${op}`).map(r => r.body);
    expect(calls(moneyFinanceWeeklyRows.name)).toEqual(facts.map(({ key, revision }) => ({ key, revision, cursor: null })));
    expect(calls(moneySetWeeklyEmail.name)).toEqual([{ enabled: true }, { enabled: false }]);
    expect(calls(moneyWeeklyEmail.name).length).toBeGreaterThanOrEqual(3);

    expect(calls(moneyReceivables.name)).toEqual([]);
    await openFinancePage(page, isMobile, 'creances');
    const balances = page.getByRole('region', { name: lang === 'ar' ? 'من يدين لي وكم؟' : 'Qui me doit quoi ?' });
    await expect(balances).toContainText(lang === 'ar' ? 'لا توجد مبالغ متبقية' : 'Aucun solde client ouvert');
    await expect(balances).not.toContainText('0,00 DH');
    expect(calls(moneyReceivables.name)).toEqual([{ after: null }]);
    await activate(page.locator('a.design-back'));
    await expect(page).toHaveURL(/\/a\/finance\/resume(?:\?|$)/);
    await expect(card).toBeVisible();
  });
}
